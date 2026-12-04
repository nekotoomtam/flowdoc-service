import {companyAccess,permissionAccounts,workspaceActions} from './permission-identity.mjs';
import {transaction} from '../../dist/db/connection.js';
import {ownerQuery} from './scope-editor.mjs';
import {beginPermissionAudit} from './permission-audit.mjs';

const memberQuery=`SELECT m.account_id,m.invitation_id,m.accepted_at,m.can_invite,w.key_digest,
  EXISTS(SELECT FROM perm_company_owners o WHERE o.pco_company=m.company AND o.pco_account_id=m.account_id) AS owner
  FROM ${companyAccess} m JOIN ${permissionAccounts} w USING(account_id)
  WHERE m.company=$1 AND w.login=$2`;

async function memberImpact(client,company,login){
  const {rows:[person]}=await client.query(memberQuery,[company,login]);
  if(!person)return [404];
  const {rows:[direct]}=await client.query(`SELECT
    ARRAY(SELECT pcmt_tag FROM perm_company_member_tags
      WHERE pcmt_company=$1 AND pcmt_account_id=$2 ORDER BY pcmt_tag) AS tags,
    ARRAY(SELECT pctm_tag FROM perm_company_tag_managers
      WHERE pctm_company=$1 AND pctm_account_id=$2 ORDER BY pctm_tag) AS managed_tags`,[company,person.account_id]);
  // Team sources use delegation ceilings and live documents. Review still needs a team route to read the same draft.
  const {rows:remainingTeams}=await client.query(`WITH team_paths AS (
      SELECT sp_issuer AS provider,sp_action AS action,sp_template_id AS document_id FROM scope_paths
      WHERE sp_company=$1 AND sp_key_digest=$2 AND sp_kind='team'
    ), remaining AS (
      SELECT p.provider,p.action,p.document_id FROM team_paths p
      WHERE p.action<>'review' OR EXISTS (SELECT FROM team_paths r WHERE r.document_id=p.document_id AND r.action IN ('read','edit'))
      UNION ALL SELECT provider,'read',document_id FROM team_paths WHERE action='edit'
      UNION ALL SELECT issuer,'docs.read',NULL FROM ${workspaceActions} AS source
        WHERE company=$1 AND key_digest=$2 AND kind='team' AND action='docs.read'
    )
    SELECT r.provider,COALESCE(w.ws_display_name,r.provider) AS "displayName",
      array_agg(DISTINCT r.action ORDER BY r.action) AS actions,count(DISTINCT r.document_id)::int AS "documentCount"
    FROM remaining r LEFT JOIN workspaces w ON w.ws_legacy_workspace_key=r.provider AND w.ws_kind='company'
    GROUP BY r.provider,w.ws_display_name ORDER BY "displayName",r.provider`,[company,person.key_digest]);
  const accepted=Boolean(person.accepted_at);
  return [200,{member:{login,membershipId:person.invitation_id,accepted,isOwner:person.owner},
    direct:{tags:direct.tags,managedTags:direct.managed_tags,canInvite:accepted&&person.can_invite},remainingTeams}];
}

export function registerCompanyOffboarding(app,pool){
  const base='/api/companies/:company/offboarding';
  app.get(base+'/teams',async(req,reply)=>{
    const company=req.params.company;
    if(!(await pool.query(ownerQuery,[company,req.webDigest])).rowCount)return reply.code(403).send();
    const {rows}=await pool.query('SELECT pd_provider AS provider, count(*)::int AS actions FROM perm_delegations WHERE pd_customer=$1 GROUP BY pd_provider ORDER BY pd_provider',[company]);
    return {teams:rows};
  });
  app.get(base+'/members/:login/impact',async(req,reply)=>{
    const {company,login}=req.params;
    const [status,body]=await transaction(pool,async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      if(!(await client.query(ownerQuery,[company,req.webDigest])).rowCount)return [403];
      return memberImpact(client,company,login);
    });
    return reply.code(status).send(body);
  });

  function terminate(path,remove){
    app.delete(base+path,async(req,reply)=>{
      try{
        const code=await transaction(pool,async client=>{
          await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          if(!(await client.query(ownerQuery+' FOR SHARE OF m,o',[req.params.company,req.webDigest])).rowCount)return 403;
          return remove(client,req);
        });
        return reply.code(code).send();
      }catch(error){
        if(['40001','40P01'].includes(error.code))return reply.code(409).send();
        throw error;
      }
    });
  }
  terminate('/members/:login',async(client,req)=>{
    const {company,login}=req.params;
    const {rows:[person]}=await client.query(memberQuery+' FOR UPDATE OF m',[company,login]);
    if(!person)return 404;
    if(person.owner)return 403;
    // A replacement invitation or newly accepted membership requires a new confirmation.
    if(req.body?.membershipId!==person.invitation_id||req.body?.accepted!==Boolean(person.accepted_at))return 409;
    const audit=await beginPermissionAudit(client,{company,actorDigest:req.webDigest,action:person.accepted_at?'member.offboard':'invitation.cancel',login});
    await client.query('DELETE FROM perm_company_access WHERE pca_company=$1 AND pca_account_id=$2',[company,person.account_id]);
    await audit.record({invitationId:person.invitation_id});
    return 204;
  });
  terminate('/teams/:issuer',async(client,req)=>{
    const {company,issuer}=req.params;
    if(issuer===company||req.body?.confirm!==issuer)return 400;
    const args=[company,issuer];
    const rows=await client.query('SELECT pd_action FROM perm_delegations WHERE pd_customer=$1 AND pd_provider=$2 FOR UPDATE',args);
    if(!rows.rowCount)return 404;
    const audit=await beginPermissionAudit(client,{company,actorDigest:req.webDigest,action:'team.end',issuer});
    await client.query('DELETE FROM perm_assignments WHERE pas_customer=$1 AND pas_provider=$2',args);
    await client.query('DELETE FROM scope_bindings WHERE sb_company=$1 AND sb_issuer=$2',args);
    await client.query('DELETE FROM scope_ceilings WHERE sc_company=$1 AND sc_issuer=$2',args);
    await client.query('DELETE FROM perm_delegations WHERE pd_customer=$1 AND pd_provider=$2',args);
    await audit.record();
    return 204;
  });
}
