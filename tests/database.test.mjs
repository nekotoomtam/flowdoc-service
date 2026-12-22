import {generationJobsRead} from '../dist/jobs/column-projection.js';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {isolatedDatabase} from './isolatedDatabase.mjs';
import {readFileSync,mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {prepareGeneration} from '@flowdoc/core';
import {migrate} from '../dist/db/migrate.js';
import {registerTemplate,loadTemplate} from '../dist/templates/registry.js';
import {createAuthoring} from '../dist/authoring/service.js';
import {createWorkspaceAccount} from '../dist/db/workspace-account.js';
if(!process.env.DATABASE_URL)throw Error('DATABASE_URL must name an isolated test database');
const db=isolatedDatabase(),pool=db.pool;
const original=JSON.parse(readFileSync('examples/srs-template.json','utf8'));
const make=(key,version=1)=>({...structuredClone(original),templateId:'tpl-'+key,docKey:key,version});
const register=t=>registerTemplate(pool,JSON.stringify(t));
const unwrap=r=>{expect(r.ok,JSON.stringify(r)).toBe(true);return r.value;};
beforeAll(async()=>{await db.setup();unwrap(await migrate(pool));});
afterAll(()=>db.close());
it('replays checksummed migrations without duplicate domain tables',async()=>{expect(unwrap(await migrate(pool)).applied).toEqual([]);const r=await pool.query("SELECT tablename FROM pg_tables WHERE schemaname=current_schema()");expect(r.rows.map(r=>r.tablename).sort()).toEqual(['task_findings','tasks','task_files','task_resource_reservations','task_events','task_usage','section_instance_history','font_height_profiles','font_height_profile_reviews','font_height_profile_assignments','font_height_adjustment_proposals','font_reviews','font_reference_sets','font_reference_bindings','job_font_snapshots','job_font_assets','font_families','font_assets','font_imports','font_import_files','font_source_evidence','font_releases','font_faces','font_receipts','font_audit_events','authoring_audit','authoring_receipts','authoring_templates','document_baselines','document_outputs','draft_import_layouts','editor_embed_drafts','editor_embed_key_drafts','editor_embed_review_submissions','formats','format_versions','generation_jobs','job_processing','publication_receipts','schema_migrations','sections','section_versions','template_catalog_categories','template_current','template_snapshots','template_versions','templates','upload_sessions','upload_items','upload_job_claims','variable_schema_versions','variable_schemas','variable_types','variable_versions','variables','workspaces',
 'ezysuite_key_tags','ezysuite_keys','perm_actions','perm_assignable_actions','perm_assignments','perm_company_member_tags',
 'perm_company_owners','perm_company_spaces','perm_company_tag_managers','perm_delegations','perm_draft_contributors','perm_draft_reviews',
 'perm_keys','perm_management_keys','perm_members','perm_owners','perm_provider_tag_editor_actions','perm_publication_boundaries',
 'perm_tag_actions','perm_tags','perm_web_accounts','permission_audit_events','scope_actions','scope_bindings',
 'scope_ceilings','scope_documents','scope_sets','workspace_api_key_grants','workspace_api_key_tags','workspace_api_keys','workspace_members'].sort());});
it('registers raw JSON, loads exact/latest and preserves previous definitions',async()=>{
 const t=make('versions');const v1=unwrap(await register(t));expect(v1.created).toBe(true);expect(unwrap(await register(t))).toMatchObject({created:false,versionId:v1.versionId});
 const second={...t,version:2,name:'New revision'};unwrap(await register(second));
 const latest=unwrap(await loadTemplate(pool,t.docKey));expect(latest.template.definition.version).toBe(2);const old=unwrap(await loadTemplate(pool,t.docKey,1));expect(old.versionId).toBe(v1.versionId);expect(old.template.definition.name).toBe(t.name);
 expect(await register({...t,name:'overwrite'})).toMatchObject({ok:false,issues:[{code:'TEMPLATE_VERSION_CONFLICT'}]});
 expect(await loadTemplate(pool,'missing')).toMatchObject({ok:false,issues:[{code:'TEMPLATE_NOT_FOUND'}]});expect(await loadTemplate(pool,t.docKey,99)).toMatchObject({ok:false,issues:[{code:'VERSION_NOT_FOUND'}]});
});
it('binds browser drafts to their company or personal Workspace UUID on a standard database',async()=>{
 const company='fresh-draft-company';
 const directory=mkdtempSync(join(tmpdir(),'workspace-account-'));
 const passwordFile=join(directory,'password');
 writeFileSync(passwordFile,'fixture-operator-password',{mode:0o600});
 let accountId;
 try{
  ({accountId}=await createWorkspaceAccount(pool,'fixture.operator',passwordFile));
  await expect(createWorkspaceAccount(pool,'fixture.operator',passwordFile)).rejects.toMatchObject({code:'CONFLICT',path:'login'});
 }finally{
  unlinkSync(passwordFile);
  rmdirSync(directory);
 }
 const personal='personal:'+accountId;
 await pool.query('INSERT INTO perm_company_spaces(pcs_company) VALUES ($1)',[company]);
 const definition=JSON.parse(readFileSync('examples/area-document-template.json','utf8'));
 for(const [workspaceKey,principal] of [[company,'company:'+company+':'+accountId],[personal,personal]]){
  const authoring=createAuthoring(pool,principal,{imagesEnabled:false,maxOutstanding:1});
  const draft=unwrap(await authoring.createInitial({definition:{...definition,docKey:'editor-draft-workspace',examples:[]},expectedRevision:0,idempotencyKey:randomUUID()}));
  const {rows:[workspace]}=await pool.query('SELECT ws_id AS id FROM workspaces WHERE ws_legacy_workspace_key=$1',[workspaceKey]);
  const {rows:[template]}=await pool.query('SELECT tpl_workspace_id AS id FROM templates WHERE tpl_id=$1',[draft.templateId]);
  expect(template.id).toBe(workspace.id);
  if(workspaceKey===company)await pool.query('INSERT INTO perm_owners(po_template_id,po_customer) VALUES($1,$2)',[draft.templateId,company]);
 }
});
it('rejects raw duplicate keys, invalid definitions and invalid examples before writes',async()=>{
 const t=make('invalid');const raw=JSON.stringify(t);expect(await registerTemplate(pool,raw.slice(0,-1)+',"docKey":"overwritten"}')).toMatchObject({ok:false,issues:[{code:'INVALID_TEMPLATE'}]});
 t.examples=[{name:'bad',request:{docKey:t.docKey,version:1,data:{},sections:{main:{data:{content:[]}}}}}];expect((await register(t)).ok).toBe(false);expect((await pool.query('SELECT tpl_id AS id FROM templates WHERE tpl_doc_key=$1',[t.docKey])).rowCount).toBe(0);
});
it('rejects identity collisions without creating orphan templates',async()=>{
 const t=make('identity');unwrap(await register(t));expect(await register({...t,templateId:'other-id'})).toMatchObject({ok:false,issues:[{code:'TEMPLATE_IDENTITY_CONFLICT'}]});expect(await register({...t,docKey:'different-key'})).toMatchObject({ok:false,issues:[{code:'TEMPLATE_IDENTITY_CONFLICT'}]});expect((await pool.query('SELECT tpl_id AS id FROM templates WHERE tpl_id=$1',['other-id'])).rowCount).toBe(0);
});
it('serializes concurrent same-version registrations and detects different content',async()=>{
 const t=make('concurrent');const results=await Promise.all(Array.from({length:8},()=>register(t)));expect(results.every(r=>r.ok)).toBe(true);expect(results.filter(r=>r.ok&&r.value.created)).toHaveLength(1);
 const u=make('collision');const pair=await Promise.all([register({...u,name:'A'}),register({...u,name:'B'})]);expect(pair.filter(r=>r.ok)).toHaveLength(1);expect(pair.find(r=>!r.ok)).toMatchObject({issues:[{code:'TEMPLATE_VERSION_CONFLICT'}]});
 const v=make('parallel-versions');expect((await Promise.all([register(v),register({...v,version:2})])).every(r=>r.ok)).toBe(true);expect(unwrap(await loadTemplate(pool,v.docKey)).template.definition.version).toBe(2);
});
it('rolls back the parent insertion when version storage fails',async()=>{
 await pool.query("ALTER TABLE template_versions ADD CONSTRAINT fixture_reject CHECK (tv_definition_json->>'docKey' <> 'rollback')");
 try{expect(await register(make('rollback'))).toMatchObject({ok:false,issues:[{code:'STORAGE_FAILED'}]});expect((await pool.query("SELECT tpl_id AS id FROM templates WHERE tpl_doc_key='rollback'")).rowCount).toBe(0);}finally{await pool.query('ALTER TABLE template_versions DROP CONSTRAINT fixture_reject');}
});
it('DB enforces immutable versions, stable identity, FK, output uniqueness and job pin',async()=>{
 const t=make('pinned');const reg=unwrap(await register(t)),selected=unwrap(await loadTemplate(pool,t.docKey));
 const input=JSON.parse(readFileSync('examples/srs-request.json','utf8'));input.docKey=t.docKey;delete input.version;
 const p=unwrap(prepareGeneration(selected.template,input)),job=randomUUID();
 await pool.query("INSERT INTO generation_jobs(gj_id,gj_template_version_id,gj_original_input,gj_prepared_input,gj_warnings_json,gj_skipped_indices) VALUES($1,$2,$3,$4,$5,$6)",[job,reg.versionId,JSON.stringify(input),JSON.stringify(p),JSON.stringify(p.warnings),JSON.stringify(p.skippedContentIndices)]);
 unwrap(await register({...t,version:2}));expect((await pool.query(`SELECT template_version_id FROM ${generationJobsRead} AS generation_jobs WHERE id=$1`,[job])).rows[0].template_version_id).toBe(reg.versionId);
 await expect(pool.query('UPDATE template_versions SET tv_definition_json=tv_definition_json WHERE tv_id=$1',[reg.versionId])).rejects.toMatchObject({code:'55000'});
 await expect(pool.query('DELETE FROM template_versions WHERE tv_id=$1',[reg.versionId])).rejects.toMatchObject({code:'55000'});
 await expect(pool.query("UPDATE templates SET tpl_doc_key='changed' WHERE tpl_id=$1",[t.templateId])).rejects.toMatchObject({code:'55000'});
 const newVersion=unwrap(await loadTemplate(pool,t.docKey)).versionId;
 await expect(pool.query("UPDATE generation_jobs SET gj_template_version_id=$1 WHERE gj_id=$2",[newVersion,job])).rejects.toMatchObject({code:'55000'});
 await expect(pool.query("UPDATE generation_jobs SET gj_original_input='{}' WHERE gj_id=$1",[job])).rejects.toMatchObject({code:'55000'});
 await expect(pool.query('INSERT INTO document_outputs(do_id,do_job_id,do_path,do_media_type,do_byte_size) VALUES($1,$2,$3,$4,$5)',[randomUUID(),randomUUID(),'x.pdf','application/pdf',1])).rejects.toMatchObject({code:'23503'});
 await pool.query('INSERT INTO document_outputs(do_id,do_job_id,do_path,do_media_type,do_byte_size) VALUES($1,$2,$3,$4,$5)',[randomUUID(),job,'sample.pdf','application/pdf',10]);
 await expect(pool.query('INSERT INTO document_outputs(do_id,do_job_id,do_path,do_media_type,do_byte_size) VALUES($1,$2,$3,$4,$5)',[randomUUID(),job,'duplicate.pdf','application/pdf',10])).rejects.toMatchObject({code:'23505'});
 const bad=structuredClone(p);bad.template.version=2;
 await expect(pool.query("INSERT INTO generation_jobs(gj_id,gj_template_version_id,gj_original_input,gj_prepared_input) VALUES($1,$2,$3,$4)",[randomUUID(),reg.versionId,JSON.stringify(input),JSON.stringify(bad)])).rejects.toMatchObject({code:'23514'});
});
it('rejects changed migration checksums without changing the schema',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'flowdoc-migration-test-'));writeFileSync(join(dir,'001_initial.sql'),readFileSync('migrations/001_initial.sql','utf8')+'\n-- changed');
 expect(await migrate(pool,dir)).toMatchObject({ok:false,issues:[{code:'MIGRATION_MISMATCH'}]});expect(unwrap(await migrate(pool)).applied).toEqual([]);
});
