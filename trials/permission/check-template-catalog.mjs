import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createAuthoring} from '../../dist/authoring/service.js';
import {publishCurrent} from '../../dist/templates/publish.js';
import {companyConsumer,setDocumentBaseline} from '../../dist/templates/baseline.js';
import {publicInputFields} from '../../dist/templates/public-input-fields.js';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import Fastify from 'fastify';
import {migrate} from '../../dist/db/migrate.js';
import {registerEzySuiteContext} from '../../dist/http/ezysuite-context.js';

const pool = new Pool({connectionString: process.env.FLOWDOC_CATALOG_DATABASE_URL});
const app = Fastify();
const digest = key => createHash('sha256').update(key).digest('hex');
const root = '/flowdoc/v1';
const summaryPath = root+'/template-catalog/summary';
const listPath = root+'/templates';
const searchPath = listPath+'/search';
const primaryCompany=process.env.FLOWDOC_TRIAL_PRIMARY_COMPANY??'A';
const secondaryCompany=process.env.FLOWDOC_TRIAL_SECONDARY_COMPANY??'B';

async function grant(workspace,name,ids,actions){
  const token='fwk_'+randomBytes(32).toString('base64url');
  const {rows:[key]}=await pool.query(
    `INSERT INTO workspace_api_keys(wak_workspace_id,wak_name,wak_digest,wak_key_prefix)
     VALUES ($1,$2,$3,$4) RETURNING wak_id AS id`,[workspace,name,digest(token),token.slice(0,12)]);
  await pool.query(
    `INSERT INTO workspace_api_key_grants(wakg_key_id,wakg_template_id,wakg_action)
     SELECT $1,doc.id,permission.action
     FROM unnest($2::text[]) AS doc(id) CROSS JOIN unnest($3::text[]) AS permission(action)`,[key.id,ids,actions]);
  return {id:key.id,headers:{authorization:'Bearer '+token}};
}

async function revoke(key){
  await pool.query('UPDATE workspace_api_keys SET wak_revoked_at=now() WHERE wak_id=$1',[key.id]);
}

try {
  const {rows:[database]} = await pool.query('SELECT current_database() AS name');
  assert.match(database.name,/^permission_catalog_api_[0-9]+$/);
  assert.equal((await migrate(pool)).ok,true);
  const {rows:[fixture]} = await pool.query(`
    SELECT p.pt_workspace_id AS workspace, t.tpl_id AS id, t.tpl_doc_key AS "docKey", t.tpl_name AS name
    FROM perm_tags p
    JOIN scope_bindings s ON (s.sb_company,s.sb_issuer,s.sb_tag)=(p.pt_provider,p.pt_provider,p.pt_tag)
    JOIN scope_allowed_docs d ON (d.sad_company,d.sad_id)=(s.sb_company,s.sb_scope_id)
    JOIN templates t ON t.tpl_id=d.sad_template_id
    WHERE p.pt_provider=$1 AND s.sb_action='render' AND p.pt_tag LIKE 'API%'
    LIMIT 1`,[primaryCompany]);
  assert(fixture,'Expected a copy of the primary company permission trial');
  const initialKey=await grant(fixture.workspace,'Catalog initial fixture',[fixture.id],['list','versions','schema']);
  registerEzySuiteContext(app,pool);
  const origin=await app.listen({host:'127.0.0.1',port:0});
  async function get(url,status=200,head=initialKey.headers){
    const result=await fetch(origin+url,{headers:head});
    assert.equal(result.status,status,url+' → '+result.status);
    return result.json();
  }
  async function search(body={},status=200,head=initialKey.headers,query=''){
    const result=await fetch(origin+searchPath+query,{
      method:'POST',headers:{...head,'content-type':'application/json'},body:JSON.stringify(body)
    });
    assert.equal(result.status,status,'POST '+searchPath+query+' → '+result.status);
    return result.json();
  }
  assert.deepEqual(await get(summaryPath),{total:1,published:1,unpublished:0});
  assert.equal((await get(summaryPath+'?include=statusCounts',400)).code,'INVALID_QUERY');
  assert.equal((await get(summaryPath+'?q=anything',400)).code,'INVALID_QUERY');
  await get(root+'/context',404);
  await get(listPath,404);
  await get(listPath+'?limit=1',404);
  const {id:templateId,docKey,name}=fixture;
  const retired=await fetch(origin+listPath+'/'+templateId+'/render',{
    method:'POST',headers:{...initialKey.headers,'content-type':'application/json'},body:'{}'
  });
  assert.equal(retired.status,404);
  assert.deepEqual(await search(),{items:[{templateId,docKey,name,isPublished:true}],nextCursor:null});
  assert.equal((await search({},401,{})).code,'INVALID_CREDENTIAL');
  for(const invalid of [[],null,{q:3},{isPublished:'false'},{limit:0},{limit:101},{limit:'25'},{categoryId:'billing'}]){
    await search(invalid,400);
  }
  await search({},400,initialKey.headers,'?q=ignored');
  assert.deepEqual(await search({limit:1,q:'nonexistent-'+randomUUID()}),{items:[],nextCursor:null});
  assert.equal((await get(summaryPath+'?workspaceId='+randomUUID(),403)).code,'WORKSPACE_MISMATCH');
  await revoke(initialKey);
  assert.equal((await get(summaryPath,401)).code,'INVALID_CREDENTIAL');
  assert.equal((await search({},401)).code,'INVALID_CREDENTIAL');
  console.log('Catalog Summary, filters, pagination contract and revoked key passed.');

  const runId=randomUUID().slice(0,8);
  const source=JSON.parse(await readFile('examples/area-template.json','utf8'));
  const {rows:[actor]}=await pool.query("SELECT pwa_account_id AS id FROM perm_web_accounts WHERE pwa_login='A'");
  const authoring=createAuthoring(pool,'company:'+primaryCompany+':'+actor.id,{maxOutstanding:1,imagesEnabled:false});
  async function makeDraft(label){
    const definition={...structuredClone(source),docKey:'editor-draft-catalog-'+runId+'-'+label,name:'Catalog QA '+label,examples:[]};
    const created=await authoring.createInitial({definition,expectedRevision:0,idempotencyKey:'catalog-'+runId+'-'+label});
    assert(created.ok,JSON.stringify(created.issues));
    const row=created.value;
    await pool.query('INSERT INTO perm_owners(po_customer,po_template_id) VALUES ($1,$2)',[primaryCompany,row.templateId]);
    return row;
  }
  const draft=await makeDraft('draft');
  const published=await makeDraft('published');
  const changed=await makeDraft('changed');
  const blocked=await makeDraft('blocked');
  for(const row of [published,changed,blocked]){
    const result=await publishCurrent(pool,{templateId:row.templateId,requestId:'catalog-'+runId});
    assert(result.ok,JSON.stringify(result.issues));
    assert.equal((await pool.query('SELECT tv_source_draft_revision FROM template_versions WHERE tv_id=$1',[result.value.versionId])).rows[0].tv_source_draft_revision,row.revision);
  }
  const updatedDefinition={...changed.definition,name:'Catalog QA changed v2',globalSchema:{
    ...changed.definition.globalSchema,fields:{...changed.definition.globalSchema.fields,draftOnlyInput:{type:'string'}}
  }};
  const edited=await authoring.save(changed.templateId,{definition:updatedDefinition,expectedRevision:changed.revision,idempotencyKey:'update-'+runId});
  assert(edited.ok,JSON.stringify(edited.issues));
  const revisionCheck=(await pool.query('SELECT tc_catalog_check AS status,tc_catalog_checked_revision AS revision FROM template_current WHERE tc_template_id=$1',[changed.templateId])).rows[0];
  if(edited.value.fontReadiness.status==='incomplete'){
    assert.notEqual(revisionCheck.revision,edited.value.revision);
  }else{
    assert.deepEqual(revisionCheck,{status:edited.value.fontReadiness.status,revision:edited.value.revision});
  }
  // Model a persisted explicit blocking finding on this same saved revision.
  await pool.query("UPDATE template_current SET tc_catalog_check='blocked',tc_catalog_checked_revision=tc_revision WHERE tc_template_id=$1",[blocked.templateId]);

  const syntheticIds=[draft,published,changed,blocked].map(r=>r.templateId);
  await pool.query("UPDATE templates SET tpl_updated_at='2026-11-29T00:00:00.123456Z' WHERE tpl_id=ANY($1::text[])",[syntheticIds]);
  // Seed grants directly in the trial for the unpublished-template count regression.
  const full=await grant(fixture.workspace,'Catalog full fixture',syntheticIds,['list','read','versions','schema']);
  const listOnly=await grant(fixture.workspace,'Catalog list fixture',syntheticIds,['list']);
  const legacyRenderOnly=await grant(fixture.workspace,'Catalog legacy fixture',[published.templateId],['render']);
  await pool.query('INSERT INTO perm_company_spaces(pcs_company) VALUES ($1) ON CONFLICT DO NOTHING',[secondaryCompany]);
  const {rows:[{id:foreign}]}=await pool.query('SELECT ws_id AS id FROM workspaces WHERE ws_legacy_workspace_key=$1',[secondaryCompany]);
  const other=await grant(foreign,'Catalog empty fixture',[],['list']);
  assert.notEqual(foreign,fixture.workspace);
  const empty={total:0,published:0,unpublished:0};
  assert.deepEqual(await get(summaryPath,200,other.headers),empty);
  assert.deepEqual(await get(summaryPath,200,legacyRenderOnly.headers),empty);
  assert.deepEqual(await search({},200,other.headers,'?workspaceId='+foreign),{items:[],nextCursor:null});
  assert.deepEqual(await search({},200,legacyRenderOnly.headers),{items:[],nextCursor:null});
  assert.equal((await get(summaryPath+'?workspaceId='+foreign,403,full.headers)).code,'WORKSPACE_MISMATCH');
  assert.equal((await search({},403,full.headers,'?workspaceId='+foreign)).code,'WORKSPACE_MISMATCH');
  const schemaPath=id=>listPath+'/'+id+'/schema';
  const publishedSchema={templateId:changed.templateId,apiVersion:1,...publicInputFields(changed.definition)};
  assert.deepEqual(await get(schemaPath(changed.templateId),200,full.headers),publishedSchema);
  assert.deepEqual(await get(schemaPath(draft.templateId),409,full.headers),{code:'NO_PUBLISHED_VERSION'});
  assert.deepEqual(await get(schemaPath(changed.templateId),403,listOnly.headers),{code:'TEMPLATE_SCHEMA_DENIED'});
  assert.deepEqual(await get(schemaPath(changed.templateId),404,other.headers),{code:'TEMPLATE_NOT_FOUND'});
  assert.deepEqual(await get(schemaPath(changed.templateId)+'?workspaceId='+foreign,403,full.headers),{code:'WORKSPACE_MISMATCH'});

  const publishedSearch=await search({q:'  CATALOG qa  ',isPublished:true,limit:100},200,listOnly.headers,
    '?workspaceId='+fixture.workspace);
  assert.equal(publishedSearch.nextCursor,null);
  assert.deepEqual(publishedSearch.items.map(row=>row.templateId).sort(),
    [published,changed,blocked].map(row=>row.templateId).sort());
  assert(publishedSearch.items.every(row=>row.isPublished));
  assert.deepEqual((await search({q:runId+'-draft',isPublished:false},200,full.headers)).items.map(
    ({templateId,isPublished})=>[templateId,isPublished]),[[draft.templateId,false]]);
  assert.deepEqual(await search({q:runId+'-draft',isPublished:true},200,full.headers),{items:[],nextCursor:null});

  const searchFilters={q:'Catalog QA',limit:2};
  const firstSearchPage=await search(searchFilters,200,full.headers);
  assert.equal(firstSearchPage.items.length,2);
  assert(firstSearchPage.nextCursor);
  const nextSearchRequest={...searchFilters,cursor:firstSearchPage.nextCursor};
  const secondSearchPage=await search(nextSearchRequest,200,full.headers);
  assert.equal(secondSearchPage.nextCursor,null);
  assert.deepEqual([...firstSearchPage.items,...secondSearchPage.items].map(row=>row.templateId).sort(),[...syntheticIds].sort());
  for(const key of [listOnly,other]){
    assert.equal((await search(nextSearchRequest,400,key.headers)).code,'INVALID_CURSOR');
  }
  assert.equal((await search({...nextSearchRequest,isPublished:true},400,full.headers)).code,'INVALID_CURSOR');
  assert.equal((await search({...nextSearchRequest,q:'changed'},400,full.headers)).code,'INVALID_CURSOR');
  assert.equal((await search({...nextSearchRequest,limit:1},400,full.headers)).code,'INVALID_CURSOR');

  const fullSummary=async()=>get(summaryPath,200,full.headers);
  const initial=await fullSummary();
  assert.deepEqual(initial,{total:4,published:3,unpublished:1});
  assert.deepEqual(await get(summaryPath,200,listOnly.headers),initial);
  assert.equal((await get(summaryPath+'?workspaceId='+fixture.workspace+'&workspaceId='+fixture.workspace,403,full.headers)).code,'WORKSPACE_MISMATCH');

  const listOnlyPage=await search({q:runId+'-changed',isPublished:true},200,listOnly.headers);
  assert.equal(listOnlyPage.items.length,1);
  assert.equal(listOnlyPage.items[0].templateId,changed.templateId);
  assert.deepEqual(Object.keys(listOnlyPage.items[0]).sort(),['docKey','isPublished','name','templateId']);
  assert.deepEqual(await fullSummary(),initial);

  const beforeRevoke=await search({limit:1},200,full.headers);
  const all=await search({},200,full.headers);
  await pool.query('DELETE FROM workspace_api_key_grants WHERE wakg_key_id=$1 AND wakg_template_id=$2',[full.id,all.items[1].templateId]);
  const remaining=await search({limit:1,cursor:beforeRevoke.nextCursor},200,full.headers);
  assert.equal(remaining.items[0].templateId,all.items[2].templateId);
  const removedDraft=all.items[1].templateId===draft.templateId;
  const publishedRemaining=removedDraft?3:2;
  assert.deepEqual(await fullSummary(),{total:3,published:publishedRemaining,unpublished:3-publishedRemaining});
  const newer=await publishCurrent(pool,{templateId:changed.templateId,requestId:'publish-v2-'+runId});
  assert(newer.ok,JSON.stringify(newer.issues));
  assert.equal(newer.value.version,2);
  const schemaAccess=await grant(fixture.workspace,'Schema release fixture',[changed.templateId],['versions','schema']);
  const latestSchema=await get(schemaPath(changed.templateId),200,schemaAccess.headers);
  assert.equal(latestSchema.apiVersion,2);
  assert.deepEqual(latestSchema.data.find(field=>field.key==='draftOnlyInput'),{key:'draftOnlyInput',type:'string',required:false});
  const pin=await setDocumentBaseline(pool,changed.templateId,companyConsumer(primaryCompany),{pinned:null,latest:2},1);
  assert.equal(pin,'updated');
  assert.deepEqual(await get(schemaPath(changed.templateId),200,schemaAccess.headers),publishedSchema);
  await revoke(schemaAccess);
  assert.deepEqual(await get(schemaPath(changed.templateId),401,schemaAccess.headers),{code:'INVALID_CREDENTIAL'});
  await revoke(full);
  assert.equal((await search(nextSearchRequest,401,full.headers)).code,'INVALID_CREDENTIAL');
  console.log('Two Workspaces, three Overview counts, POST search/pagination, published-only Schema, version changes/pin, scope, revocation and retired render passed.');
} finally {
  await app.close();
  await pool.end();
}
