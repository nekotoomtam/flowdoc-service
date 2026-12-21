import {createHash} from 'node:crypto';
import {companyAccess,permissionAccounts} from './permission-identity.mjs';
import {beginPermissionAudit,registerPermissionAudit} from './permission-audit.mjs';
import {transaction} from '../../dist/db/connection.js';

const actions=['list','read','review','edit','versions','publish'];
const apiActions=new Set(['list','read','edit','versions','schema','render']);
export const ownerQuery=`SELECT o.pco_account_id AS account_id FROM perm_company_owners o JOIN ${permissionAccounts} w ON w.account_id=o.pco_account_id
  JOIN ${companyAccess} m ON (m.company,m.account_id)=(o.pco_company,o.pco_account_id) WHERE o.pco_company=$1 AND w.key_digest=$2 AND m.accepted_at IS NOT NULL`;
const stateQuery=`SELECT b.sb_tag AS tag,b.sb_action AS action,s.ss_id AS id,s.ss_all_docs AS "all",
  ARRAY(SELECT sd_template_id FROM scope_documents WHERE sd_scope_id=s.ss_id ORDER BY sd_template_id) AS docs
  FROM scope_bindings b JOIN scope_sets s ON s.ss_id=b.sb_scope_id
  WHERE b.sb_company=$1 AND b.sb_issuer=$1 AND ($2::text IS NULL OR b.sb_tag=$2) ORDER BY b.sb_tag,b.sb_action`;
export const createGrant=`SELECT member.account_id FROM ${companyAccess} member
  JOIN ${permissionAccounts} account USING(account_id)
  JOIN perm_company_member_tags assignment ON (assignment.pcmt_company,assignment.pcmt_account_id)=(member.company,member.account_id)
  JOIN scope_bindings binding ON binding.sb_company=member.company AND binding.sb_issuer=member.company
    AND binding.sb_tag=assignment.pcmt_tag AND binding.sb_action='create'
  WHERE member.company=$2 AND account.key_digest=$1 AND member.accepted_at IS NOT NULL`;
const tagIdentity='SELECT pt_public_id AS public_id FROM perm_tags WHERE pt_provider=$1 AND pt_tag=$2';
const revision=(tagId,rows)=>tagId?createHash('sha256').update(JSON.stringify([tagId,rows])).digest('hex'):'';
const documentIds=ids=>Array.isArray(ids)&&ids.every(id=>typeof id==='string')&&new Set(ids).size===ids.length;

export async function writeTagTransaction(pool,reply,work){
  try{
    const result=await transaction(pool,work);
    return typeof result==='string'?reply.code(409).send({code:result}):reply.code(result).send();
  }catch(error){
    if(error.code==='40001'||error.code==='40P01')return reply.code(409).send({code:'TAG_WRITE_RETRY'});
    throw error;
  }
}

async function isLegacyApiTag(db,company,tag){
  if(!tag||!(await db.query("SELECT to_regclass(format('%I.ezysuite_key_tags',current_schema())) AS relation")).rows[0].relation)return false;
  return (await db.query(`
    SELECT 1 FROM perm_tags t JOIN ezysuite_key_tags k
      ON (k.ekt_company,k.ekt_tag_id)=(t.pt_provider,t.pt_public_id)
    WHERE t.pt_provider=$1 AND t.pt_tag=$2 LIMIT 1`,[company,tag])).rowCount>0;
}

// Owner-only. Keep the UUID and action pairs even before a key is assigned.
// The revision also covers membership so a stale delete cannot silently affect a new key.
export async function workspaceApiTags(db,company){
  const {rows:tags}=await db.query(`
    SELECT t.pt_public_id AS id,t.pt_tag AS name,
      ARRAY(SELECT b.sb_action FROM scope_bindings b JOIN scope_sets s ON s.ss_id=b.sb_scope_id
        WHERE b.sb_company=$1 AND b.sb_issuer=$1 AND b.sb_tag=t.pt_tag AND s.ss_all_docs
          AND b.sb_action IN ('list','read','versions','schema') ORDER BY b.sb_action) AS "allActions",
      ARRAY(SELECT k.wak_id FROM workspace_api_key_tags m
        JOIN workspace_api_keys k ON k.wak_id=m.wakt_key_id AND k.wak_workspace_id=t.pt_workspace_id
        WHERE m.wakt_tag_id=t.pt_public_id AND k.wak_mode='tag' AND k.wak_revoked_at IS NULL
        ORDER BY k.wak_id) AS "keyIds",
      COALESCE(grants.by_doc,'{}'::jsonb) AS grants
    FROM perm_tags t JOIN workspaces w ON w.ws_id=t.pt_workspace_id AND w.ws_legacy_workspace_key=t.pt_provider
    LEFT JOIN (
      SELECT tag_id,jsonb_object_agg(template_id,actions) AS by_doc FROM (
        SELECT g.tag_id,g.template_id,array_agg(DISTINCT g.action ORDER BY g.action) AS actions
        FROM workspace_api_tag_grants g JOIN workspaces ws ON ws.ws_id=g.workspace_id
        WHERE ws.ws_legacy_workspace_key=$1 GROUP BY g.tag_id,g.template_id
      ) pairs GROUP BY tag_id
    ) grants ON grants.tag_id=t.pt_public_id
    WHERE t.pt_provider=$1 ORDER BY t.pt_tag,t.pt_public_id`,[company]);
  return {tags,tagRevision:revision(company,tags)};
}

async function hasWorkspaceApiKey(db,company,tag){
  const result=await db.query(`
    SELECT FROM perm_tags t
    JOIN workspace_api_key_tags m ON m.wakt_tag_id=t.pt_public_id
    JOIN workspace_api_keys k ON k.wak_id=m.wakt_key_id AND k.wak_workspace_id=t.pt_workspace_id
    WHERE t.pt_provider=$1 AND t.pt_tag=$2 AND k.wak_mode='tag' AND k.wak_revoked_at IS NULL
    LIMIT 1`,[company,tag]);
  return result.rowCount>0;
}

export function registerScopeEditor(app,pool,cleanName){
  registerPermissionAudit(app,pool);
  const path='/api/companies/:company/tag-scopes';
  app.get(path,async(req,reply)=>{
    const {company}=req.params, tag=req.query.tag??'';
    if(!(await pool.query(ownerQuery,[company,req.webDigest])).rowCount)return reply.code(403).send();
    const tagId=tag?(await pool.query(tagIdentity,[company,tag])).rows[0]?.public_id:undefined;
    const legacyApi=await isLegacyApiTag(pool,company,tag);
    const workspaceApi=Boolean(tagId)&&await hasWorkspaceApiKey(pool,company,tag);
    const {rows:docs}=await pool.query(`SELECT t.tpl_id AS id,t.tpl_name AS name,o.po_api_regrant_required AS "apiRegrantRequired"
      FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id
      WHERE o.po_customer=$1 AND o.po_trashed_at IS NULL ORDER BY t.tpl_name,t.tpl_id`,[company]);
    const {rows}=await pool.query(stateQuery,[company,tag]);
    const references=(await pool.query(stateQuery,[company,null])).rows;
    const createAvailable=(await pool.query("SELECT FROM scope_actions WHERE sa_action='create'")).rowCount>0;
    const schemaAvailable=(await pool.query("SELECT FROM scope_actions WHERE sa_action='schema'")).rowCount>0;
    const renderAvailable=(await pool.query("SELECT FROM scope_actions WHERE sa_action='render'")).rowCount>0;
    return {actions:[...actions,...(createAvailable?['create']:[]),...(schemaAvailable?['schema']:[]),...(renderAvailable?['render']:[])],docs,rules:rows,revision:revision(tagId,rows),references,legacyApi,workspaceApi};
  });
  app.delete(path+'/:tag',async(req,reply)=>{
    const {company,tag}=req.params;
    return writeTagTransaction(pool,reply,async c=>{
      if(!(await c.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest])).rowCount)return 403;
      const args=[company,tag];
      if(!(await c.query('SELECT FROM perm_tags WHERE pt_provider=$1 AND pt_tag=$2 FOR UPDATE',args)).rowCount)return 404;
      const expected=req.headers['if-match'];
      if(expected!==undefined&&expected!=='"'+(await workspaceApiTags(c,company)).tagRevision+'"')return 'TAG_RULES_CHANGED';
      const shared=await c.query(`SELECT FROM scope_bindings WHERE sb_issuer=$1 AND sb_tag=$2 AND sb_company<>$1
        UNION ALL SELECT FROM perm_assignments WHERE pas_provider=$1 AND pas_tag=$2 AND pas_customer<>$1`,args);
      if(shared.rowCount)return 'TAG_IN_USE';
      const audit=await beginPermissionAudit(c,{company,actorDigest:req.webDigest,action:'tag.delete',tag,issuer:company});
      const removed=await c.query('DELETE FROM scope_bindings WHERE sb_issuer=$1 AND sb_tag=$2 RETURNING sb_scope_id AS scope_id',args);
      for(const id of new Set(removed.rows.map(row=>row.scope_id))){
        const inUse=await c.query('SELECT FROM scope_bindings WHERE sb_scope_id=$1 UNION ALL SELECT FROM scope_ceilings WHERE sc_scope_id=$1',[id]);
        if(!inUse.rowCount){
          await c.query('DELETE FROM scope_documents WHERE sd_scope_id=$1',[id]);
          await c.query('DELETE FROM scope_sets WHERE ss_id=$1',[id]);
        }
      }
      await c.query('DELETE FROM perm_tags WHERE pt_provider=$1 AND pt_tag=$2',args);
      await audit.record();
      return 204;
    });
  });
  app.put(path,async(req,reply)=>{
    const {company}=req.params,{name,create,revision:expected,rules}=req.body??{};
    // Edits identify an existing tag by its stored name. Only creation names a new tag.
    const tag=create ? cleanName(name) : (typeof name==='string' ? name : '');
    if(!tag||typeof create!=='boolean'||typeof expected!=='string'||!Array.isArray(rules)||(new Set(rules.map(r=>r?.action)).size!==rules.length||rules.some(r=>![...actions,'create','schema','render'].includes(r?.action)))||
       rules.some(r=>r?.action==='create'&&r.docs?.length)||
       !actions.every(a=>rules.some(r=>r?.action===a))||rules.some(r=>typeof r.all!=='boolean'||!documentIds(r.docs)||(r.all&&r.docs.length)||
       (r.apiRestoredDocs!==undefined&&(!r.all||!apiActions.has(r.action)||!documentIds(r.apiRestoredDocs)))))return reply.code(400).send();
    return writeTagTransaction(pool,reply,async c=>{
      const owner=await c.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest]);
      if(!owner.rowCount)return 403;
      const args=[company,tag];
      // Edit and delete lock the existing tag before the company audit lock.
      const {rows:[existing]}=await c.query(tagIdentity+(create?'':' FOR UPDATE'),args);
      if(create&&existing)return 'TAG_NAME_TAKEN';
      if(!create&&!existing)return 404;
      const restoredIds=new Set(rules.flatMap(r=>r.apiRestoredDocs??[]));
      const ids=[...new Set([...rules.flatMap(r=>r.docs),...restoredIds])];
      const docs=await c.query(`SELECT po_template_id AS id,po_api_regrant_required AS restored FROM perm_owners
        WHERE po_customer=$1 AND po_trashed_at IS NULL AND po_template_id=ANY($2::text[])
        ORDER BY po_template_id FOR SHARE`,[company,ids]);
      if(docs.rowCount!==ids.length||docs.rows.some(doc=>restoredIds.has(doc.id)&&!doc.restored))return 400;
      const audit=await beginPermissionAudit(c,{company,actorDigest:req.webDigest,action:create?'tag.create':'tag.edit',tag,issuer:company});
      if(create&&(await c.query(tagIdentity,args)).rowCount)return 'TAG_NAME_TAKEN';
      const rows=create?[]:(await c.query(stateQuery,args)).rows;
      if(revision(existing?.public_id,rows)!==expected)return 'TAG_RULES_CHANGED';
      if(restoredIds.size&&(create||
        !(await isLegacyApiTag(c,company,tag))&&!await hasWorkspaceApiKey(c,company,tag)))return 400;
      // Keep the legacy action definition intact for tags shared across customer workspaces.
      if(rows.some(row=>!rules.some(rule=>rule.action===row.action)))return 'TAG_RULES_CHANGED';
      if(rules.some(rule=>rule.action==='schema') && !(await c.query("SELECT FROM scope_actions WHERE sa_action='schema'")).rowCount)return 400;
      if(rules.some(rule=>rule.action==='render') && !(await c.query("SELECT FROM scope_actions WHERE sa_action='render'")).rowCount)return 400;
      const active=rules.filter(r=>r.all||r.docs.length);
      const legacy=[...new Set(active.filter(r=>r.action!=='create').map(r=>['review','edit','publish','schema','render'].includes(r.action)?r.action:'view'))];
      if((await c.query(`SELECT FROM perm_delegations WHERE pd_provider=$1 AND pd_customer<>$1 AND pd_action=ANY($3::text[])
        AND pd_action NOT IN(SELECT pta_action FROM perm_tag_actions WHERE pta_provider=$1 AND pta_tag=$2)`,[...args,legacy])).rowCount)return 'TAG_SHARED_RESTRICTION';
      if(create){
        if(!(await c.query('INSERT INTO perm_tags(pt_provider,pt_tag) VALUES ($1,$2) ON CONFLICT DO NOTHING',args)).rowCount)return 'TAG_NAME_TAKEN';
        await c.query('INSERT INTO perm_company_tag_managers(pctm_company,pctm_account_id,pctm_tag) VALUES ($1,$3,$2)',[...args,owner.rows[0].account_id]);
      }
      await c.query('INSERT INTO perm_tag_actions(pta_provider,pta_tag,pta_action) SELECT $1,$2,unnest($3::text[]) ON CONFLICT DO NOTHING',[...args,legacy]);
      await c.query('DELETE FROM scope_bindings WHERE sb_company=$1 AND sb_issuer=$1 AND sb_tag=$2',args);
      for(const rule of active){
        const {rows:[scope]}=await c.query('INSERT INTO scope_sets(ss_company,ss_all_docs) VALUES ($1,$2) RETURNING ss_id AS id',[company,rule.all]);
        // Explicit rows on a broad rule reauthorize restored documents for API access.
        // Retain them when a client edits other actions without sending this field.
        const prior=rows.find(row=>row.action===rule.action&&row.all);
        const selected=rule.all?(rule.apiRestoredDocs??prior?.docs??[]):rule.docs;
        await c.query('INSERT INTO scope_documents(sd_scope_id,sd_company,sd_template_id) SELECT $1,$2,unnest($3::text[])',[scope.id,company,selected]);
        await c.query('INSERT INTO scope_bindings(sb_company,sb_issuer,sb_tag,sb_action,sb_scope_id) VALUES ($1,$1,$2,$3,$4)',[...args,rule.action,scope.id]);
      }
      await audit.record();
      return 204;
    });
  });
}
