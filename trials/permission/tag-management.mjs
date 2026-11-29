import {permissionAccounts} from './permission-identity.mjs';
import {createHash} from 'node:crypto';
import {beginPermissionAudit} from './permission-audit.mjs';
import {memberRemovalImpact} from './document-access-summary.mjs';
import {transaction} from '../../dist/db/connection.js';

export function bearerDigest(req) {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '');
  return match && createHash('sha256').update(match[1]).digest('hex');
}

export function registerTagManagement(app, pool, identify = bearerDigest) {
  const scoped=process.env.PERMISSION_DOCUMENT_SCOPES==='1';
  if(scoped)app.get('/management/assigned-tags',async(req,reply)=>{
    const digest=identify(req);
    const {rows:[roster]}=await pool.query(`SELECT k.pk_provider AS provider,k.pk_customer AS customer,
      ARRAY(SELECT json_build_object('actor',a.pas_actor,'tag',a.pas_tag) FROM perm_assignments a
      WHERE (a.pas_provider,a.pas_customer)=(k.pk_provider,k.pk_customer)
      AND EXISTS(SELECT FROM perm_tag_actions t WHERE (t.pta_provider,t.pta_tag)=(a.pas_provider,a.pas_tag))
      AND NOT EXISTS(SELECT FROM perm_tag_actions t WHERE (t.pta_provider,t.pta_tag)=(a.pas_provider,a.pas_tag)
        AND NOT EXISTS(SELECT FROM perm_assignable_actions c
          WHERE (c.paa_provider,c.paa_customer,c.paa_actor,c.paa_action)=(k.pk_provider,k.pk_customer,k.pk_actor,t.pta_action)))
      ORDER BY a.pas_actor,a.pas_tag) AS items
      FROM perm_keys k JOIN perm_management_keys m ON m.pmk_digest=k.pk_digest
      WHERE k.pk_digest=$1 AND m.pmk_assign_tags
      AND EXISTS(SELECT FROM perm_assignable_actions c WHERE (c.paa_provider,c.paa_customer,c.paa_actor)=(k.pk_provider,k.pk_customer,k.pk_actor))`,[digest]);
    if(!roster)return reply.code(403).send();
    return roster;
  });
  function route(url, capability, change, method='PUT') {
    app.route({method,url,handler:async (req, reply) => {
      const digest = identify(req);
      if (!digest) return reply.code(401).send();
      try{
        const status = await transaction(pool, async client => {
          if(scoped&&req.method==='DELETE')await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          if(scoped&&req.method==='GET')await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
          const {rows:[key]} = await client.query(
            'SELECT pk_provider AS provider, pk_actor AS actor, pk_customer AS customer FROM perm_keys WHERE pk_digest=$1 FOR SHARE',[digest]);
          if (!key) return 401;
          const {rows:[management]} = await client.query(
            'SELECT pmk_assign_tags AS assign_tags, pmk_edit_provider_tags AS edit_provider_tags FROM perm_management_keys WHERE pmk_digest=$1 FOR SHARE',[digest]);
          if (!management?.[capability]) return 403;
          // Both operations serialize on the same tag before inspecting its actions.
          const tag = await client.query(
            'SELECT 1 FROM perm_tags WHERE pt_provider=$1 AND pt_tag=$2 FOR UPDATE',[key.provider,req.params.tag]);
          if (!tag.rowCount) return 404;
          return change(client,key,req.params,req.method,req,digest);
        });
        if(Array.isArray(status))return reply.code(status[0]).send(status[1]);
        return reply.code(status).send();
      }catch(error){
        if(error.code==='40001'||error.code==='40P01')return reply.code(409).send();
        throw error;
      }
    }});
  }

  route('/management/members/:member/tags/:tag','assign_tags',async (client,key,{member,tag},method,req,digest) => {
    const target = await client.query(
      'SELECT 1 FROM perm_members WHERE pm_provider=$1 AND pm_actor=$2 FOR SHARE',[key.provider,member]);
    if (!target.rowCount) return 404;
    const actions = await client.query(
      'SELECT pta_action AS action FROM perm_tag_actions WHERE pta_provider=$1 AND pta_tag=$2',[key.provider,tag]);
    const allowed = await client.query(
      'SELECT paa_action AS action FROM perm_assignable_actions WHERE paa_provider=$1 AND paa_actor=$2 AND paa_customer=$3 FOR SHARE',
      [key.provider,key.actor,key.customer]);
    const ceiling = new Set(allowed.rows.map(row=>row.action));
    if (!actions.rowCount || actions.rows.some(row=>!ceiling.has(row.action))) return 403;
    let login=member;
    if(scoped){
      const {rows:accounts}=await client.query(`SELECT w.login FROM perm_keys k JOIN ${permissionAccounts} w ON w.key_digest=k.pk_digest
        WHERE (k.pk_provider,k.pk_customer,k.pk_actor)=($1,$2,$3)`,[key.provider,key.customer,member]);
      if(accounts.length>1 || (method!=='PUT'&&!accounts.length))return 409;
      login=accounts[0]?.login??member;
    }
    if(scoped && method!=='PUT'){
      if(method==='DELETE' && typeof req.body?.impactToken!=='string')return 428;
      const result=await memberRemovalImpact(client,{company:key.customer,login,tag,issuer:key.provider,
        kind:'team',viewerDigest:digest,owner:false});
      if(result[0]!==200 || method==='GET')return result;
      if(result[1].impactToken!==req.body.impactToken)return 409;
    }
    const statement=method==='DELETE'
      ? 'DELETE FROM perm_assignments WHERE pas_provider=$1 AND pas_actor=$2 AND pas_customer=$3 AND pas_tag=$4'
      : 'INSERT INTO perm_assignments(pas_provider,pas_actor,pas_customer,pas_tag) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING';
    const audit=await beginPermissionAudit(client,{company:key.customer,actorDigest:digest,
      action:method==='PUT'?'team.assign':'team.remove',login,tag,issuer:key.provider});
    const changed=await client.query(statement,
      [key.provider,member,key.customer,tag]);
    if(changed.rowCount)await audit.record();
    return 204;
  },scoped?['GET','PUT','DELETE']:['PUT','DELETE']);

  route('/management/tags/:tag/actions/:action','edit_provider_tags',async (client,key,{tag,action},_method,_req,digest) => {
    const grant = await client.query(
      'SELECT 1 FROM perm_provider_tag_editor_actions WHERE pptea_provider=$1 AND pptea_actor=$2 AND pptea_action=$3 FOR SHARE',
      [key.provider,key.actor,action]);
    if (!grant.rowCount) return 403;
    const audits=[];
    if(scoped){
      const companies=await client.query(`SELECT pd_customer AS customer FROM perm_delegations WHERE pd_provider=$1
        UNION SELECT $2::text UNION SELECT pcs_company AS company FROM perm_company_spaces WHERE pcs_company=$1 ORDER BY 1`,[key.provider,key.customer]);
      for(const {customer} of companies.rows)audits.push(await beginPermissionAudit(client,{company:customer,actorDigest:digest,action:'team-tag.edit',tag,issuer:key.provider}));
    }
    const changed=await client.query('INSERT INTO perm_tag_actions(pta_provider,pta_tag,pta_action) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [key.provider,tag,action]);
    if(changed.rowCount)for(const audit of audits)await audit.record();
    return 204;
  });
}
