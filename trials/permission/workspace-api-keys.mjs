import {createHash,randomBytes} from 'node:crypto';
import {transaction} from '../../dist/db/connection.js';
import {workspaceApiKeyDigest} from '../../dist/http/workspace-api-credential.js';
import {companyConsumer} from '../../dist/templates/baseline.js';
import {permissionAccounts} from './permission-identity.mjs';
import {ownerQuery,workspaceApiTags} from './scope-editor.mjs';

const path='/api/workspaces/:workspaceId/api-keys';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const capabilities=new Set(['list','read','versions','schema']);
const documentsQuery=String.raw`
  SELECT t.tpl_id AS id,t.tpl_name AS name,latest.tv_version AS "latestVersion",
         pin.db_version AS "pinnedVersion",
         COALESCE(pin.db_version,latest.tv_version) AS "apiVersion"
  FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id
  CROSS JOIN LATERAL (
    SELECT tv_version FROM template_versions WHERE tv_template_id=t.tpl_id ORDER BY tv_version DESC LIMIT 1
  ) latest
  LEFT JOIN document_baselines pin ON pin.db_template_id=t.tpl_id
    AND pin.db_owner_key=$3 AND pin.db_principal_id='document-api'
  WHERE t.tpl_workspace_id=$1 AND o.po_customer=$2 AND o.po_trashed_at IS NULL
  ORDER BY t.tpl_name,t.tpl_id`;
const keysQuery=String.raw`
  SELECT k.wak_id AS id,k.wak_name AS name,k.wak_key_prefix AS "keyPrefix",k.wak_mode AS mode,
         ARRAY(SELECT m.wakt_tag_id FROM workspace_api_key_tags m
           WHERE m.wakt_key_id=k.wak_id ORDER BY m.wakt_tag_id) AS "tagIds",
         k.wak_created_at AS "createdAt",k.wak_revoked_at AS "revokedAt",
         ARRAY(SELECT DISTINCT g.wakg_template_id FROM workspace_api_key_grants g
           WHERE g.wakg_key_id=k.wak_id AND g.wakg_action<>'render' ORDER BY g.wakg_template_id) AS "templateIds",
         ARRAY(SELECT DISTINCT g.wakg_action FROM workspace_api_key_grants g
           WHERE g.wakg_key_id=k.wak_id AND g.wakg_action<>'render' ORDER BY g.wakg_action) AS actions
  FROM workspace_api_keys k WHERE k.wak_workspace_id=$1`;

function readSelection(body){
  const {name,templateIds,actions,mode='direct',tagIds}=body??{};
  const displayName=typeof name==='string'?name.trim().normalize('NFC'):'';
  if(!displayName||displayName.length>60||/[\p{Cc}\p{Cf}]/u.test(displayName))return null;
  if(mode==='tag'){
    if(templateIds!==undefined||actions!==undefined||!Array.isArray(tagIds)
      ||tagIds.some(id=>typeof id!=='string'||!uuid.test(id)))return null;
    return {name:displayName,mode,tagIds:[...new Set(tagIds.map(id=>id.toLowerCase()))].sort()};
  }
  if(mode!=='direct'||tagIds!==undefined)return null;
  if(!Array.isArray(templateIds)||!templateIds.length||templateIds.some(id=>typeof id!=='string'||!id||id.length>160))return null;
  if(!Array.isArray(actions)||!actions.length||actions.some(action=>!capabilities.has(action)))return null;
  return {name:displayName,mode,templateIds:[...new Set(templateIds)],actions:[...new Set(actions)]};
}

function describeKey(item){
  // Preserve the pre-060 direct key response and outstanding edit revisions.
  const {mode,tagIds,...direct}=item;
  const tagged=mode==='tag';
  const fields=tagged?[item.name,mode,tagIds]:[item.name,item.templateIds,item.actions];
  const revision=createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  return {...(tagged?item:direct),revision};
}

async function readKey(client,workspaceId,keyId){
  const {rows:[item]}=await client.query(keysQuery+' AND k.wak_id=$2',[workspaceId,keyId]);
  return describeKey(item);
}

async function auditKey(client,company,actorDigest,action,before,after){
  const key=after??before;
  const grantIds=[...new Set([...(before?.templateIds??[]),...(after?.templateIds??[])])];
  const {rows:documents}=await client.query(
    'SELECT tpl_id AS id,tpl_name AS name FROM templates WHERE tpl_id=ANY($1::text[]) ORDER BY tpl_name,tpl_id',[grantIds]);
  const state=item=>JSON.stringify(item?[{kind:'workspaceApiKey',value:item.name,
    templateIds:item.templateIds,actions:item.actions,tagIds:item.tagIds,mode:item.mode,revoked:Boolean(item.revokedAt)}]:[]);
  await client.query(String.raw`
    INSERT INTO permission_audit_events(pae_company,pae_actor_id,pae_actor_name,pae_action,
      pae_subject,pae_before_rows,pae_after_rows,pae_member_names,pae_document_ids)
    SELECT $1,account_id::text,login,$3,$4,$5,$6,'{}',$7 FROM ${permissionAccounts} WHERE key_digest=$2`,
    [company,actorDigest,action,JSON.stringify({keyId:key.id,keyName:key.name,documents}),state(before),state(after),grantIds]);
}

export function registerWorkspaceApiKeys(app,pool){
  function route(method,suffix,handler){
    app.route({method,url:path+suffix,async handler(req,reply){
      const {workspaceId,keyId}=req.params;
      if(!uuid.test(workspaceId)||(keyId!==undefined&&!uuid.test(keyId)))return reply.code(400).send();
      const [status,body]=await transaction(pool,async client=>{
        if(method==='GET')await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        const {rows:[workspace]}=await client.query(String.raw`
          SELECT ws_legacy_workspace_key AS company FROM workspaces
          WHERE ws_id=$1 AND ws_kind='company' FOR SHARE`,[workspaceId]);
        if(!workspace||!(await client.query(ownerQuery+' FOR SHARE OF o,m',[workspace.company,req.webDigest])).rowCount)return [403];
        return handler(client,workspaceId,workspace.company,req);
      });
      return reply.code(status).send(body);
    }});
  }

  route('GET','',async(client,workspaceId,company)=>{
    const {rows:items}=await client.query(keysQuery+' ORDER BY k.wak_revoked_at NULLS FIRST,k.wak_created_at DESC,k.wak_id',[workspaceId]);
    const {rows:documents}=await client.query(documentsQuery,[workspaceId,company,companyConsumer(company).ownerKey]);
    return [200,{items:items.map(describeKey),documents,...await workspaceApiTags(client,company)}];
  });

  route('POST','/:keyId/verify',async(client,workspaceId,_company,req)=>{
    const digest=workspaceApiKeyDigest(req.raw.headersDistinct?.authorization);
    const rejected=[401,{code:'API_KEY_VERIFICATION_FAILED'}];
    if(!digest)return rejected;
    const result=await client.query(`
      SELECT 1 FROM workspace_api_keys
      WHERE wak_workspace_id=$1 AND wak_id=$2 AND wak_digest=$3 AND wak_revoked_at IS NULL
    `,[workspaceId,req.params.keyId,digest]);
    return result.rowCount?[204]:rejected;
  });

  for(const method of ['POST','PATCH']){
    route(method,method==='POST'?'':'/:keyId',async(client,workspaceId,company,req)=>{
      const selection=readSelection(req.body);
      if(!selection)return [400,{code:'INVALID_API_KEY_SCOPE'}];
      let {keyId}=req.params;
      let before=null;
      if(method==='PATCH'){
        const locked=await client.query('SELECT wak_revoked_at AS revoked,wak_mode AS mode FROM workspace_api_keys WHERE wak_workspace_id=$1 AND wak_id=$2 FOR UPDATE',[workspaceId,keyId]);
        if(!locked.rowCount)return [404];
        if(locked.rows[0].revoked)return [409,{code:'API_KEY_REVOKED'}];
        if(locked.rows[0].mode!==selection.mode)return [409,{code:'API_KEY_MODE_MISMATCH'}];
      }
      if(selection.mode==='tag'){
        const tags=await client.query(`
          SELECT pt_public_id FROM perm_tags
          WHERE pt_workspace_id=$1 AND pt_provider=$2 AND pt_public_id=ANY($3::uuid[])
          ORDER BY pt_public_id FOR SHARE`,[workspaceId,company,selection.tagIds]);
        if(tags.rowCount!==selection.tagIds.length)return [400,{code:'INVALID_API_KEY_SCOPE'}];
        if(req.body.expectedTagRevision!==undefined&&req.body.expectedTagRevision!==(await workspaceApiTags(client,company)).tagRevision){
          return [409,{code:'TAG_RULES_CHANGED'}];
        }
      }else{
        const docs=await client.query(String.raw`
          SELECT t.tpl_id FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id
          WHERE t.tpl_workspace_id=$1 AND o.po_customer=$2 AND o.po_trashed_at IS NULL AND t.tpl_id=ANY($3::text[])
            AND EXISTS (SELECT FROM template_versions v WHERE v.tv_template_id=t.tpl_id)
          FOR SHARE OF t,o`,[workspaceId,company,selection.templateIds]);
        if(docs.rowCount!==selection.templateIds.length)return [400,{code:'INVALID_API_KEY_SCOPE'}];
      }
      // Trash or tag deletion can change the scope while a patch waits.
      if(method==='PATCH'){
        before=await readKey(client,workspaceId,keyId);
        if(req.body?.expectedRevision!==before.revision)return [409,{code:'API_KEY_SCOPE_CHANGED'}];
      }

      let key;
      if(method==='POST'){
        key='fwk_'+randomBytes(32).toString('base64url');
        const digest=createHash('sha256').update(key).digest('hex');
        const {rows:[row]}=await client.query(String.raw`
          INSERT INTO workspace_api_keys(wak_workspace_id,wak_name,wak_digest,wak_key_prefix,wak_mode)
          VALUES($1,$2,$3,$4,$5) RETURNING wak_id AS id`,[workspaceId,selection.name,digest,key.slice(0,12),selection.mode]);
        keyId=row.id;
      }else{
        await client.query('UPDATE workspace_api_keys SET wak_name=$2 WHERE wak_id=$1',[keyId,selection.name]);
      }
      if(selection.mode==='tag'){
        await client.query('DELETE FROM workspace_api_key_tags WHERE wakt_key_id=$1 AND NOT (wakt_tag_id=ANY($2::uuid[]))',[keyId,selection.tagIds]);
        await client.query(`
          INSERT INTO workspace_api_key_tags(wakt_workspace_id,wakt_key_id,wakt_tag_id)
          SELECT $1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING`,[workspaceId,keyId,selection.tagIds]);
      }else{
        if(before)await client.query('DELETE FROM workspace_api_key_grants WHERE wakg_key_id=$1',[keyId]);
        await client.query(String.raw`
          INSERT INTO workspace_api_key_grants(wakg_key_id,wakg_template_id,wakg_action)
          SELECT $1,doc.id,permission.action FROM unnest($2::text[]) AS doc(id) CROSS JOIN unnest($3::text[]) AS permission(action)`,
          [keyId,selection.templateIds,selection.actions]);
      }
      const item=await readKey(client,workspaceId,keyId);
      await auditKey(client,company,req.webDigest,method==='POST'?'api-key.create':'api-key.update',before,item);
      return method==='POST'?[201,{item,key}]:[200,{item}];
    });
  }

  route('DELETE','/:keyId',async(client,workspaceId,company,req)=>{
    const {keyId}=req.params;
    const locked=await client.query('SELECT wak_revoked_at AS revoked FROM workspace_api_keys WHERE wak_workspace_id=$1 AND wak_id=$2 FOR UPDATE',[workspaceId,keyId]);
    if(!locked.rowCount)return [404];
    if(!locked.rows[0].revoked){
      const before=await readKey(client,workspaceId,keyId);
      await client.query('UPDATE workspace_api_keys SET wak_revoked_at=now() WHERE wak_id=$1',[keyId]);
      await auditKey(client,company,req.webDigest,'api-key.revoke',before,await readKey(client,workspaceId,keyId));
    }
    return [204];
  });
}
