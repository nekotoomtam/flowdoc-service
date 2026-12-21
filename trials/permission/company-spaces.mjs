import {createHash} from 'node:crypto';
import {assignedTagManager,companyAccess,permissionAccounts,workspaceActions} from './permission-identity.mjs';
import {registerCompanyOffboarding} from './company-offboarding.mjs';
import {beginPermissionAudit} from './permission-audit.mjs';
import {registerDocumentAccessSummary,registerDirectImpact,verifyDirectRemoval} from './document-access-summary.mjs';
import {registerDocumentTrash} from './document-trash.mjs';
import {registerScopeEditor,writeTagTransaction} from './scope-editor.mjs';
import {transaction} from '../../dist/db/connection.js';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function registerCompanySpaces(app, pool) {
  function cleanName(value){
    if(typeof value!=='string')return '';
    const name=value.trim().normalize('NFC');
    return name.length<=80 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._&()'-]*$/u.test(name)?name:'';
  }
  const scoped=process.env.PERMISSION_DOCUMENT_SCOPES==='1';
  registerDirectImpact(app,pool,scoped);
  if(scoped){registerCompanyOffboarding(app,pool);registerDocumentAccessSummary(app,pool);registerScopeEditor(app,pool,cleanName);registerDocumentTrash(app,pool);}
  app.post('/api/companies',async(req,reply)=>{
    const displayName=cleanName(req.body?.name);
    const requestId=req.body?.requestId;
    if(!displayName||(requestId!==undefined&&(typeof requestId!=='string'||!uuid.test(requestId))))return reply.code(400).send();
    const result=await transaction(pool,async c=>{
      const {rows:[account]}=await c.query(`SELECT account_id FROM ${permissionAccounts} WHERE key_digest=$1`,[req.webDigest]);
      if(!account)return 401;
      // Allocate a compatibility key by creator and request so retrying a create
      // can return the original workspace even after its display name changes.
      const company=requestId
        ? 'workspace-'+createHash('sha256').update(account.account_id+':'+requestId.toLowerCase()).digest('hex').slice(0,32)
        : displayName;
      const args=[company,account.account_id];
      const created=await c.query(`INSERT INTO perm_company_spaces(pcs_company)
        SELECT $1 WHERE NOT EXISTS (SELECT pm_provider FROM perm_members WHERE pm_provider=$1
          UNION ALL SELECT pt_provider FROM perm_tags WHERE pt_provider=$1
          UNION ALL SELECT pd_customer FROM perm_delegations WHERE pd_customer=$1 OR pd_provider=$1
          UNION ALL SELECT po_customer FROM perm_owners WHERE po_customer=$1)
        ON CONFLICT DO NOTHING RETURNING pcs_company AS company`,[company]);
      if(!created.rowCount){
        if(!requestId)return 409;
        const {rows:[workspace]}=await c.query(`
          SELECT w.ws_legacy_workspace_key AS company,w.ws_id AS "workspaceId",w.ws_display_name AS "displayName"
          FROM workspaces w JOIN perm_company_owners o ON o.pco_company=w.ws_legacy_workspace_key
          WHERE w.ws_kind='company' AND o.pco_company=$1 AND o.pco_account_id=$2`,args);
        return workspace?{code:200,workspace}:409;
      }
      await c.query('INSERT INTO perm_company_access(pca_company,pca_account_id,pca_invited_by,pca_accepted_at,pca_can_invite) VALUES ($1,$2,$2,now(),true)',args);
      await c.query('INSERT INTO perm_company_owners(pco_company,pco_account_id) VALUES ($1,$2)',args);
      await c.query("INSERT INTO perm_tags(pt_provider,pt_tag) VALUES ($1,'viewer')",[company]);
      await c.query("INSERT INTO perm_tag_actions(pta_provider,pta_tag,pta_action) VALUES ($1,'viewer','view')",[company]);
      if(!scoped)await c.query("INSERT INTO perm_company_member_tags(pcmt_company,pcmt_account_id,pcmt_tag) VALUES ($1,$2,'viewer')",args);
      await c.query("INSERT INTO perm_company_tag_managers(pctm_company,pctm_account_id,pctm_tag) VALUES ($1,$2,'viewer')",args);
      const {rows:[workspace]}=await c.query(`
        UPDATE workspaces SET ws_display_name=$2 WHERE ws_legacy_workspace_key=$1 AND ws_kind='company'
        RETURNING ws_legacy_workspace_key AS company,ws_id AS "workspaceId",ws_display_name AS "displayName"`,[company,displayName]);
      if(!workspace)throw Error('Workspace creation invariant failed');
      return {code:201,workspace};
    });
    return typeof result==='number'?reply.code(result).send():reply.code(result.code).send(result.workspace);
  });

  app.patch('/api/workspaces/:workspaceId',async(req,reply)=>{
    const {workspaceId}=req.params;
    const displayName=cleanName(req.body?.displayName);
    if(!uuid.test(workspaceId)||!displayName)return reply.code(400).send();
    const {rows:[workspace]}=await pool.query(`
      UPDATE workspaces w SET ws_display_name=$2
      WHERE w.ws_id=$1 AND w.ws_kind='company' AND EXISTS (
        SELECT 1 FROM perm_company_owners o
        JOIN ${permissionAccounts} a ON a.account_id=o.pco_account_id
        JOIN ${companyAccess} m ON (m.company,m.account_id)=(o.pco_company,o.pco_account_id)
        WHERE o.pco_company=w.ws_legacy_workspace_key AND a.key_digest=$3 AND m.accepted_at IS NOT NULL
      )
      RETURNING w.ws_legacy_workspace_key AS company,w.ws_id AS "workspaceId",w.ws_display_name AS "displayName"`,
      [workspaceId,displayName,req.webDigest]);
    return workspace??reply.code(404).send();
  });
  app.post('/api/companies/:company/tags',async(req,reply)=>{
    const tag=cleanName(req.body?.name),actions=req.body?.actions;
    if(!tag||!Array.isArray(actions)||actions.some(a=>!['view','review','docs.read'].includes(a)))return reply.code(400).send();
    return writeTagTransaction(pool,reply,async c=>{
      const company=req.params.company;
      const {rows:[owner]}=await c.query(`SELECT o.pco_account_id AS account_id FROM perm_company_owners o JOIN ${permissionAccounts} w ON w.account_id=o.pco_account_id
        WHERE o.pco_company=$1 AND w.key_digest=$2 FOR SHARE`,[company,req.webDigest]);
      if(!owner)return 403;
      const audit=await beginPermissionAudit(c,{company,actorDigest:req.webDigest,action:'tag.create',tag,issuer:company});
      const created=await c.query('INSERT INTO perm_tags(pt_provider,pt_tag) VALUES ($1,$2) ON CONFLICT DO NOTHING',[company,tag]);
      if(!created.rowCount)return 'TAG_NAME_TAKEN';
      await c.query('INSERT INTO perm_tag_actions(pta_provider,pta_tag,pta_action) SELECT $1,$2,unnest($3::text[])',[company,tag,[...new Set(actions)]]);
      await c.query('INSERT INTO perm_company_tag_managers(pctm_company,pctm_account_id,pctm_tag) VALUES ($1,$2,$3)',[company,owner.account_id,tag]);
      await audit.record();return 201;
    });
  });
  app.get('/api/company-management',async(req)=>{
    const {rows}=await pool.query(`
      WITH managers AS (
        SELECT m.company,m.account_id,m.can_invite,o.pco_account_id IS NOT NULL AS is_owner
        FROM ${companyAccess} m JOIN ${permissionAccounts} w USING(account_id)
        LEFT JOIN perm_company_owners o ON (o.pco_company,o.pco_account_id)=(m.company,m.account_id)
        WHERE w.key_digest=$1 AND m.accepted_at IS NOT NULL
      ), manageable_tags AS (
        SELECT m.company,t.pt_tag AS tag FROM managers m JOIN perm_tags t ON t.pt_provider=m.company
        WHERE m.is_owner OR EXISTS (SELECT FROM perm_company_tag_managers g
          WHERE g.pctm_company=m.company AND g.pctm_account_id=m.account_id AND g.pctm_tag=t.pt_tag)
      )
      SELECT ${scoped} AS "documentScopes",${scoped} AS "companyReviewRules",m.company,m.is_owner AS "isOwner",
        (m.is_owner OR m.can_invite) AS "canInvite",m.is_owner AS "canCreateTag",
        (SELECT json_object_agg(g.tag, ARRAY(
          ${scoped ? 'SELECT b.sb_action FROM scope_bindings b WHERE b.sb_company=g.company AND b.sb_issuer=g.company AND b.sb_tag=g.tag ORDER BY b.sb_action' : 'SELECT t.pta_action FROM perm_tag_actions t WHERE t.pta_provider=g.company AND t.pta_tag=g.tag ORDER BY t.pta_action'}
        )) FROM manageable_tags g WHERE g.company=m.company) AS "tagActions",
        ARRAY(SELECT json_build_object('login',person.login,'accepted',member.accepted_at IS NOT NULL,'membershipId',CASE WHEN m.is_owner THEN member.invitation_id ELSE NULL END,
          'isOwner',owner.pco_account_id IS NOT NULL,
          'tags',ARRAY(SELECT a.pcmt_tag FROM perm_company_member_tags a
            WHERE a.pcmt_company=member.company AND a.pcmt_account_id=member.account_id ORDER BY a.pcmt_tag))
          FROM ${companyAccess} member JOIN ${permissionAccounts} person USING(account_id)
          LEFT JOIN perm_company_owners owner ON (owner.pco_company,owner.pco_account_id)=(member.company,member.account_id)
          WHERE member.company=m.company ORDER BY member.accepted_at IS NULL,person.login) AS members,
        ARRAY(SELECT g.tag FROM manageable_tags g WHERE g.company=m.company ORDER BY g.tag) AS tags
      FROM managers m WHERE m.is_owner OR m.can_invite OR EXISTS
        (SELECT FROM manageable_tags g WHERE g.company=m.company)
      ORDER BY m.company`,[req.webDigest]);
    return {items:rows};
  });
  app.get('/api/workspaces', req => listWorkspaces(pool,req.webDigest,scoped));

  app.route({method:['PUT','DELETE'],url:'/api/companies/:company/members/:login/tags/:tag',handler:async (req, reply) => {
    const {company,login,tag}=req.params;
    const change=req.method==='DELETE'
      ? 'DELETE FROM perm_company_member_tags a USING member,manager WHERE a.pcmt_company=$1 AND a.pcmt_account_id=member.account_id AND a.pcmt_tag=$2'
      : 'INSERT INTO perm_company_member_tags(pcmt_company,pcmt_account_id,pcmt_tag) SELECT $1,member.account_id,$2 FROM member CROSS JOIN manager ON CONFLICT DO NOTHING';
    const changeTag=async client=>{
      const {rows:[result]}=await client.query(`
      WITH manager AS (
        SELECT 1 FROM ${companyAccess} m JOIN ${permissionAccounts} w USING(account_id)
        JOIN perm_tags t ON t.pt_provider=m.company AND t.pt_tag=$2
        WHERE m.company=$1 AND w.key_digest=$3 AND m.accepted_at IS NOT NULL AND
          (EXISTS (SELECT FROM perm_company_owners o WHERE o.pco_company=m.company AND o.pco_account_id=m.account_id FOR SHARE)
           OR EXISTS (SELECT FROM perm_company_tag_managers g WHERE g.pctm_company=m.company AND g.pctm_account_id=m.account_id AND g.pctm_tag=t.pt_tag FOR SHARE))
        FOR SHARE OF m,t
      ), member AS (
        SELECT m.account_id FROM ${companyAccess} m JOIN ${permissionAccounts} w USING(account_id)
        WHERE m.company=$1 AND w.login=$4 AND m.accepted_at IS NOT NULL FOR SHARE OF m
      ), assigned AS (
        ${change}
      ) SELECT EXISTS(SELECT FROM manager) AS allowed, EXISTS(SELECT FROM member) AS found`,
      [company,tag,req.webDigest,login]);
      return !result.allowed?403:result.found?204:404;
    };
    try{
      const status=await transaction(pool,async client=>{
        const remove=req.method==='DELETE';
        if(remove){
          const valid=await verifyDirectRemoval(client,req,scoped);
          if(valid!==200)return valid;
        }
        const audit=await beginPermissionAudit(client,{company,actorDigest:req.webDigest,action:remove?'tag.remove':'tag.assign',login,tag,issuer:company});
        const result=await changeTag(client);
        if(result===204)await audit.record();
        return result;
      });
      return reply.code(status).send();
    }catch(error){
      if(error.code==='40001'||error.code==='40P01')return reply.code(409).send({code:'TAG_WRITE_RETRY'});
      throw error;
    }
  }});

  app.get('/api/invitations', async req => {
    const {rows} = await pool.query(`
      SELECT m.invitation_id AS id,m.company,space.ws_id AS "workspaceId",space.ws_display_name AS "displayName"
      FROM ${companyAccess} m
      JOIN ${permissionAccounts} w USING (account_id)
      JOIN workspaces space ON space.ws_legacy_workspace_key=m.company AND space.ws_kind='company'
      WHERE w.key_digest=$1 AND m.accepted_at IS NULL ORDER BY space.ws_display_name,m.company`, [req.webDigest]);
    return {items:rows};
  });

  app.post('/api/companies/:company/invitations', async (req, reply) => {
    const login = req.body?.login;
    if (typeof login !== 'string' || !login.trim()) return reply.code(400).send();
    const code=await transaction(pool,async client=>{
      const audit=await beginPermissionAudit(client,{company:req.params.company,actorDigest:req.webDigest,action:'invitation.create',login});
      const {rows:[result]} = await client.query(`
      WITH inviter AS (
        SELECT w.account_id FROM ${companyAccess} m JOIN ${permissionAccounts} w USING (account_id)
        WHERE m.company=$1 AND w.key_digest=$2 AND m.accepted_at IS NOT NULL
          AND (m.can_invite OR EXISTS (SELECT FROM perm_company_owners o WHERE o.pco_company=m.company AND o.pco_account_id=m.account_id FOR SHARE))
        FOR SHARE OF m
      ), invitee AS (
        SELECT account_id FROM ${permissionAccounts} WHERE login=$3
      ), added AS (
        INSERT INTO perm_company_access(pca_company,pca_account_id,pca_invited_by)
        SELECT $1, invitee.account_id, inviter.account_id FROM inviter CROSS JOIN invitee
        ON CONFLICT (pca_company,pca_account_id) DO NOTHING RETURNING pca_invitation_id AS invitation_id
      ) SELECT EXISTS(SELECT FROM inviter) AS allowed, EXISTS(SELECT FROM invitee) AS found,
               (SELECT invitation_id FROM added) AS invitation_id`, [req.params.company,req.webDigest,login]);
      if(result.invitation_id)await audit.record({invitationId:result.invitation_id});
      return !result.allowed?403:!result.found?404:result.invitation_id?201:204;
    });
    return reply.code(code).send();
  });

  app.post('/api/invitations/:id/accept', async (req,reply)=>{
    const code=await transaction(pool,async client=>{
      const {rows:[target]}=await client.query(`SELECT m.company,w.login FROM ${companyAccess} m
        JOIN ${permissionAccounts} w USING(account_id) WHERE w.key_digest=$1 AND m.invitation_id::text=$2`,[req.webDigest,req.params.id]);
      if(!target)return 404;
      const audit=await beginPermissionAudit(client,{company:target.company,actorDigest:req.webDigest,action:'invitation.accept',login:target.login});
      const {rows:[invitation]}=await client.query(`SELECT accepted_at FROM ${companyAccess}
        WHERE company=$1 AND invitation_id::text=$2 FOR UPDATE`,[target.company,req.params.id]);
      if(!invitation)return 404;
      if(invitation.accepted_at)return 204;
      await client.query('UPDATE perm_company_access SET pca_accepted_at=now() WHERE pca_invitation_id::text=$1',[req.params.id]);
      await audit.record({invitationId:req.params.id});
      return 204;
    });
    return reply.code(code).send();
  });
}

export async function listWorkspaces(pool,digest,scoped) {
    const {rows} = await pool.query(`
      WITH sources AS (
        SELECT company,kind,issuer,tag,action FROM ${workspaceActions} WHERE key_digest=$1
      ), companies AS (
        SELECT m.company FROM ${companyAccess} m JOIN ${permissionAccounts} w USING(account_id)
        WHERE w.key_digest=$1 AND m.accepted_at IS NOT NULL
        UNION SELECT company FROM sources
      )
      SELECT c.company,w.ws_id AS "workspaceId",w.ws_display_name AS "displayName", (EXISTS (SELECT FROM sources WHERE company=c.company AND action='docs.read')
        OR EXISTS (SELECT FROM perm_company_owners o JOIN ${companyAccess} m ON (m.company,m.account_id)=(o.pco_company,o.pco_account_id)
          JOIN ${permissionAccounts} w USING(account_id) WHERE o.pco_company=c.company AND w.key_digest=$1
          AND m.accepted_at IS NOT NULL)) AS "canReadGuide",
        ${scoped ? `EXISTS (SELECT FROM perm_company_owners o JOIN ${companyAccess} m ON (m.company,m.account_id)=(o.pco_company,o.pco_account_id)
          JOIN ${permissionAccounts} w USING(account_id) WHERE o.pco_company=c.company AND w.key_digest=$1
          AND m.accepted_at IS NOT NULL) AS "isOwner",` : ''}
        ARRAY(SELECT DISTINCT action FROM sources WHERE company=c.company ORDER BY action) AS actions,
        ARRAY(SELECT json_build_object('action',action,'kind',kind,'issuer',issuer,'tag',tag)
              FROM sources WHERE company=c.company ORDER BY action,kind,issuer,tag) AS sources
      FROM companies c JOIN workspaces w ON w.ws_legacy_workspace_key=c.company ORDER BY w.ws_display_name,c.company`, [digest]);
    const {rows:[person]}=await pool.query(`
      SELECT w.ws_id AS workspace_id,
        ${scoped ? `(SELECT pk_customer FROM (${assignedTagManager}) manager)` : 'NULL'} AS assigned_tags_customer
      FROM ${permissionAccounts} a LEFT JOIN workspaces w ON w.ws_personal_account_id=a.account_id
      WHERE a.key_digest=$1`,[digest]);
    return {...(person?.assigned_tags_customer ? {assignedTagsCustomer:person.assigned_tags_customer} : {}),
      items:[...(person?.workspace_id?[{kind:'personal',workspaceId:person.workspace_id}]:[]),
      ...rows.map(row => ({kind:'company',...row}))]};
  }
