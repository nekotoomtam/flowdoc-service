import {createHash,randomBytes} from 'node:crypto';
import {z} from 'zod/v4';
import {transaction} from '../../dist/db/connection.js';
import {editorOriginPolicy,editorParentOrigin} from '../../dist/http/editor-embed-config.js';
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
  SELECT k.wak_id AS id,k.wak_name AS name,k.wak_key_prefix AS "keyPrefix",k.wak_mode AS mode,k.wak_mode_epoch AS epoch,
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
  const {mode,tagIds,epoch,...direct}=item;
  const tagged=mode==='tag';
  const fields=tagged?[item.name,mode,tagIds]:[item.name,item.templateIds,item.actions];
  if(epoch)fields.push(epoch);
  const revision=createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  return tagged
    ? {...direct,mode,tagIds,templateIds:[],actions:[],revision,...(epoch?{canRestoreDirect:true}:{})}
    : {...direct,revision};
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

const switchRequest=z.strictObject({
  mode:z.enum(['tag','direct']),
  expectedRevision:z.string().length(64),
  tagIds:z.array(z.uuid()).max(500),
  confirmation:z.string().length(64).optional()
});

// Compare exact document/action pairs. Direct grants are retained, never
// reconstructed from the independent action and document lists used by cards.
async function migrationPlan(client,workspaceId,company,key,tagIds,integration){
  const {rows:tags}=await client.query(`
    SELECT pt_public_id AS id,pt_tag AS name FROM perm_tags
    WHERE pt_workspace_id=$1 AND pt_provider=$2 AND pt_public_id=ANY($3::uuid[])
    ORDER BY pt_public_id FOR SHARE`,[workspaceId,company,tagIds]);
  if(tags.length!==tagIds.length)return;
  const {rows:broad}=await client.query(`
    SELECT DISTINCT t.pt_public_id AS id,b.sb_action AS action
    FROM perm_tags t JOIN scope_bindings b ON b.sb_company=t.pt_provider AND b.sb_issuer=t.pt_provider AND b.sb_tag=t.pt_tag
    JOIN scope_sets s ON s.ss_id=b.sb_scope_id AND s.ss_all_docs
    WHERE t.pt_workspace_id=$1 AND t.pt_public_id=ANY($2::uuid[]) AND b.sb_action IN ('read','list','versions','schema','edit')
    ORDER BY id,action`,[workspaceId,tagIds]);
  const {rows:docs}=await client.query(`
    SELECT t.tpl_id AS id,t.tpl_name AS name,
      ARRAY(SELECT wakg_action FROM workspace_api_key_grants
        WHERE wakg_key_id=$3 AND wakg_template_id=t.tpl_id AND wakg_action<>'render' ORDER BY wakg_action) AS direct,
      ARRAY(SELECT DISTINCT action FROM workspace_tag_document_grants
        WHERE workspace_id=$1 AND template_id=t.tpl_id AND tag_id=ANY($4::uuid[]) ORDER BY action) AS tagged
    FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id
    WHERE t.tpl_workspace_id=$1 AND o.po_customer=$2 AND o.po_trashed_at IS NULL
      AND EXISTS (SELECT FROM template_versions WHERE tv_template_id=t.tpl_id)
    ORDER BY t.tpl_id FOR SHARE OF o`,[workspaceId,company,key.id,tagIds]);
  const mapped=new Map();
  if(integration?.users){
    const {documentAccess}=await import('./company-library.mjs');
    // Use the Editor's account check for each configured identity. Do not
    // return account IDs, user mappings or credentials in the owner preview.
    const edit=documentAccess('edit','candidate.tpl_id').replaceAll('$1','actor.pwa_key_digest');
    const {rows}=await client.query(`
      SELECT candidate.tpl_id AS id,actor.pwa_account_id AS actor
      FROM templates candidate JOIN perm_owners o ON o.po_template_id=candidate.tpl_id AND o.po_customer=$2
      CROSS JOIN perm_web_accounts actor
      WHERE candidate.tpl_workspace_id=$1 AND candidate.tpl_id=ANY($3::text[])
        AND actor.pwa_account_id=ANY($4::uuid[]) AND (${edit}) ORDER BY 1,2`,
      [workspaceId,company,integration.templateIds,Object.values(integration.users)]);
    for(const row of rows)mapped.set(row.id,(mapped.get(row.id)??0)+1);
  }
  const restoring=key.mode==='tag';
  const documents=[];
  for(const {id,name,direct,tagged} of docs){
    const allowed=integration?.templateIds.includes(id);
    const accounts=allowed&&direct.includes('versions')?(mapped.get(id)??0):0;
    const job=Boolean(allowed&&integration?.mode==='transition'&&['read','versions','edit'].every(action=>tagged.includes(action)));
    const viaTag=tagged.filter(action=>capabilities.has(action));
    if(!direct.length&&!viaTag.length&&!job)continue;
    const old={actions:direct,iframe:accounts?'account':null};
    const next={actions:viaTag,iframe:job?'job':null};
    documents.push({id,name,before:restoring?next:old,after:restoring?old:next});
  }
  const plan={tags,broad,documents,iframeConfigured:Boolean(integration)};
  const confirmation=createHash('sha256').update(JSON.stringify([workspaceId,key.id,key.revision,restoring,plan,integration])).digest('hex');
  return {...plan,confirmation};
}

function registerMigrations(route,embed){
  for(const preview of [true,false]){
    route('POST','/:keyId/migration'+(preview?'/preview':''),async(client,workspaceId,company,req)=>{
      const input=switchRequest.safeParse(req.body);
      if(!input.success)return [400,{code:'INVALID_API_KEY_SCOPE'}];
      const {mode,expectedRevision,tagIds,confirmation}=input.data;
      const {keyId}=req.params;
      const {rows:[current]}=await client.query(`SELECT wak_mode AS mode,wak_mode_epoch AS epoch,wak_revoked_at AS revoked
        FROM workspace_api_keys WHERE wak_workspace_id=$1 AND wak_id=$2 FOR UPDATE`,[workspaceId,keyId]);
      if(!current)return [404];
      if(current.revoked)return [409,{code:'API_KEY_REVOKED'}];
      if(current.mode===mode||(mode==='direct'&&!current.epoch))return [409,{code:'API_KEY_MODE_MISMATCH'}];
      if((mode==='tag')!==Boolean(tagIds.length))return [400,{code:'INVALID_API_KEY_SCOPE'}];
      const before=await readKey(client,workspaceId,keyId);
      if(before.revision!==expectedRevision)return [409,{code:'API_KEY_SCOPE_CHANGED'}];
      const integration=embed.find(row=>row.keyId===before.id);
      if(integration&&(integration.workspaceId!==workspaceId.toLowerCase()||integration.mode!=='transition')){
        return [409,{code:'EDITOR_TRANSITION_REQUIRED'}];
      }
      const ids=mode==='tag'?[...new Set(tagIds.map(id=>id.toLowerCase()))].sort():before.tagIds;
      const plan=await migrationPlan(client,workspaceId,company,before,ids,integration);
      if(!plan)return [400,{code:'INVALID_API_KEY_SCOPE'}];
      if(preview)return [200,plan];
      if(!confirmation||confirmation!==plan.confirmation)return [409,{code:'MIGRATION_PREVIEW_CHANGED'}];
      await client.query('DELETE FROM workspace_api_key_tags WHERE wakt_key_id=$1',[keyId]);
      if(mode==='tag')await client.query(`
        INSERT INTO workspace_api_key_tags(wakt_workspace_id,wakt_key_id,wakt_tag_id)
        SELECT $1,$2,unnest($3::uuid[])`,[workspaceId,keyId,ids]);
      await client.query('UPDATE workspace_api_keys SET wak_mode=$2,wak_mode_epoch=wak_mode_epoch+1 WHERE wak_id=$1',[keyId,mode]);
      const item=await readKey(client,workspaceId,keyId);
      await auditKey(client,company,req.webDigest,'api-key.update',before,item);
      return [200,{item}];
    });
  }
}

const policyVersion=z.number().int().nonnegative();
const policyChange=z.discriminatedUnion('mode',[
  z.strictObject({mode:z.literal('closed'),expectedRevision:policyVersion,
    origins:z.array(z.string().max(256).refine(editorParentOrigin)).max(100)}),
  z.strictObject({mode:z.literal('open'),expectedRevision:policyVersion})
]);

// Registration, Workspace, user mapping and template restrictions stay server-owned.
function registerOriginPolicies(route,embed){
  for(const method of ['GET','PUT']){
    route(method,'/:keyId/iframe',async(client,workspaceId,company,req)=>{
      const {keyId}=req.params;
      const writing=method==='PUT';
      const {rows:[key]}=await client.query(
        'SELECT wak_id AS id,wak_name AS name,wak_revoked_at AS revoked,wak_embed_mode AS "originMode",'+
        ' wak_embed_revision AS "originRevision",wak_embed_origins AS origins FROM workspace_api_keys'+
        ' WHERE wak_workspace_id=$1 AND wak_id=$2'+(writing?' FOR UPDATE':''),
        [workspaceId,keyId]);
      if(!key)return [404];
      if(key.revoked)return [409,{code:'API_KEY_REVOKED'}];
      const integration=embed.find(row=>row.keyId===key.id && row.workspaceId===workspaceId.toLowerCase());
      if(!integration)return writing?[403,{code:'EDITOR_EMBED_DISABLED'}]:[200,{registered:false}];
      const before=editorOriginPolicy(integration,key);
      if(!writing)return [200,{registered:true,...before}];
      if(!before.editable)return [403,{code:'EDITOR_ORIGINS_MANAGED_BY_SERVER'}];
      const input=policyChange.safeParse(req.body);
      if(!input.success)return [400,{code:'INVALID_EDITOR_ORIGINS'}];
      const change=input.data;
      if(change.expectedRevision!==before.revision)return [409,{code:'EDITOR_ORIGINS_CHANGED'}];
      // Preserve the last closed list when opening. Never grant any document actions here.
      const origins=change.mode==='closed'?[...new Set(change.origins)].sort():key.origins;
      if(change.mode===before.mode && (change.mode==='open'||
          JSON.stringify(origins)===JSON.stringify([...new Set(before.origins)].sort()))){
        return [200,{registered:true,...before}];
      }
      const {rows:[saved]}=await client.query(
        'UPDATE workspace_api_keys SET wak_embed_mode=$3,wak_embed_origins=$4,wak_embed_revision=wak_embed_revision+1 '+
        'WHERE wak_workspace_id=$1 AND wak_id=$2 RETURNING wak_embed_mode AS "originMode",'+
        'wak_embed_origins AS origins,wak_embed_revision AS "originRevision"',
        [workspaceId,keyId,change.mode,origins]);
      const after=editorOriginPolicy(integration,saved);
      const state=policy=>JSON.stringify([{kind:'iframeOrigins',value:policy.mode,origins:policy.mode==='open'?[]:policy.origins}]);
      await client.query(
        'INSERT INTO permission_audit_events(pae_company,pae_actor_id,pae_actor_name,pae_action,pae_subject,'+
        'pae_before_rows,pae_after_rows,pae_member_names,pae_document_ids) '+
        "SELECT $1,account_id::text,login,'api-key.iframe',$3,$4,$5,'{}','{}' FROM "+permissionAccounts+' WHERE key_digest=$2',
        [company,req.webDigest,JSON.stringify({keyId:key.id,keyName:key.name,documents:[]}),state(before),state(after)]);
      return [200,{registered:true,...after}];
    });
  }
}


export function registerWorkspaceApiKeys(app,pool,embed=[]){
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

  registerMigrations(route,embed);
  registerOriginPolicies(route,embed);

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
