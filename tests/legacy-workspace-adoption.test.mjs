import {cp,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {prepareGeneration,validateTemplate} from '@flowdoc/core';
import {legacyModule} from './helpers/historical-service.mjs';
import {migrate} from '../dist/db/migrate.js';
import {isolatedDatabase} from './isolatedDatabase.mjs';

const migration='033_adopt_legacy_workspaces.sql';
const upgrades=(await readdir('migrations')).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&name>=migration).sort();

async function withPreviousSchema(check){
 const db=isolatedDatabase();
 const directory=await mkdtemp(join(tmpdir(),'flowdoc-workspaces-032-'));
 await db.setup();
 try{
  await cp('migrations',directory,{recursive:true,filter:file=>!upgrades.includes(basename(file))});
  expect((await migrate(db.pool,directory)).ok).toBe(true);
  await check(db.pool);
 }finally{
  await db.close();
  await rm(directory,{recursive:true,force:true});
 }
}

function insertTemplate(db,id){
 return db.query('INSERT INTO templates(id,doc_key,name) VALUES ($1,$1,$1)',[id]);
}
function insertUpload(db,key,principal=null){
 return db.query(`INSERT INTO upload_sessions(request_key,manifest_digest,reserved_bytes,last_progress_at,expires_at,absolute_expires_at,authoring_principal)
  VALUES ($1,'fixture',0,now(),now()+interval '1 hour',now()+interval '2 hours',$2)`,[key,principal]);
}

it('assigns legacy unowned templates and uploads to A only during migration',()=>withPreviousSchema(async db=>{
 await insertTemplate(db,'historic-template');
 await insertUpload(db,'historic-upload');
 expect(await migrate(db)).toMatchObject({ok:true,value:{applied:upgrades}});
 const {workspace_id:a}= (await db.query("SELECT ws_id AS workspace_id FROM workspaces WHERE ws_legacy_workspace_key='A' AND ws_kind='company'")).rows[0];
 expect((await db.query("SELECT tpl_workspace_id AS workspace_id FROM templates WHERE tpl_id='historic-template'")).rows).toEqual([{workspace_id:a}]);
 expect((await db.query("SELECT us_workspace_id AS workspace_id FROM upload_sessions WHERE us_request_key='historic-upload'")).rows).toEqual([{workspace_id:a}]);

 await db.query("INSERT INTO templates(tpl_id,tpl_doc_key,tpl_name) VALUES ('post-migration-template','post-migration-template','Post migration')");
 await db.query(`INSERT INTO upload_sessions(us_request_key,us_manifest_digest,us_reserved_bytes,us_last_progress_at,us_expires_at,us_absolute_expires_at)
  VALUES ('post-migration-upload','fixture',0,now(),now()+interval '1 hour',now()+interval '2 hours')`);
 expect(await migrate(db)).toMatchObject({ok:true,value:{applied:[]}});
 expect((await db.query("SELECT tpl_workspace_id AS workspace_id FROM templates WHERE tpl_id='post-migration-template'")).rows).toEqual([{workspace_id:null}]);
 expect((await db.query("SELECT us_workspace_id AS workspace_id FROM upload_sessions WHERE us_request_key='post-migration-upload'")).rows).toEqual([{workspace_id:null}]);
}));

it('keeps an already assigned workspace and resolves an explicit legacy company owner',()=>withPreviousSchema(async db=>{
 await db.query(`CREATE TABLE workspaces (
   workspace_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), legacy_workspace_key text UNIQUE NOT NULL,
   kind text NOT NULL, display_name text NOT NULL, personal_account_id uuid UNIQUE
  );
  INSERT INTO workspaces(legacy_workspace_key,kind,display_name) VALUES ('B','company','A'),('A','company','Renamed A');
  ALTER TABLE templates ADD COLUMN workspace_id uuid REFERENCES workspaces(workspace_id);
  ALTER TABLE upload_sessions ADD COLUMN workspace_id uuid REFERENCES workspaces(workspace_id);`);
 const {rows:[b,a]}=await db.query('SELECT workspace_id FROM workspaces ORDER BY legacy_workspace_key DESC');
 await insertTemplate(db,'assigned');
 await db.query("UPDATE templates SET workspace_id=$1 WHERE id='assigned'",[b.workspace_id]);
 await insertTemplate(db,'legacy-owner');
 await db.query("INSERT INTO authoring_templates(template_id,principal) VALUES ('legacy-owner','company:B:operator')");
 await db.query('CREATE TABLE perm_owners (template_id text PRIMARY KEY REFERENCES templates, customer text NOT NULL)');
 await insertTemplate(db,'permission-owner');
 await db.query("INSERT INTO perm_owners(template_id,customer) VALUES ('permission-owner','B')");
 await insertTemplate(db,'legacy-unowned');
 await insertUpload(db,'legacy-owner','company:B:operator');
 await insertUpload(db,'legacy-unowned');
 await insertUpload(db,'assigned');
 await db.query("UPDATE upload_sessions SET workspace_id=$1 WHERE request_key='assigned'",[b.workspace_id]);
 await insertUpload(db,'linked');
 const template=JSON.parse(await readFile('examples/srs-template.json','utf8'));
 const registered=await (await legacyModule('templates/registry')).registerTemplate(db,JSON.stringify(template));
 expect(registered.ok).toBe(true);
 await db.query('UPDATE templates SET workspace_id=$2 WHERE id=$1',[template.templateId,b.workspace_id]);
 const valid=validateTemplate(template);
 expect(valid.ok).toBe(true);
 const request=JSON.parse(await readFile('examples/srs-request.json','utf8'));
 const prepared=prepareGeneration(valid.value,request);
 expect(prepared.ok).toBe(true);
 const jobId=randomUUID();
 await db.query('INSERT INTO generation_jobs(id,template_version_id,original_input,prepared_input,warnings_json,skipped_indices) VALUES($1,$2,$3,$4,$5,$6)',
  [jobId,registered.value.versionId,request,prepared.value,JSON.stringify(prepared.value.warnings),JSON.stringify(prepared.value.skippedContentIndices)]);
 await db.query("INSERT INTO upload_job_claims(upload_id,job_id,resource_ids) SELECT id,$1,'[]' FROM upload_sessions WHERE request_key='linked'",[jobId]);
 expect((await migrate(db)).ok).toBe(true);
 expect((await db.query("SELECT po_customer,po_workspace_id FROM perm_owners WHERE po_template_id='permission-owner'")).rows)
  .toEqual([{po_customer:'B',po_workspace_id:b.workspace_id}]);
 expect((await db.query('SELECT tpl_id AS id,tpl_workspace_id AS workspace_id FROM templates WHERE tpl_id<>$1 ORDER BY tpl_id',[template.templateId])).rows).toEqual([
  {id:'assigned',workspace_id:b.workspace_id},{id:'legacy-owner',workspace_id:b.workspace_id},{id:'legacy-unowned',workspace_id:a.workspace_id},{id:'permission-owner',workspace_id:b.workspace_id},
 ]);
 expect((await db.query('SELECT us_request_key AS request_key,us_workspace_id AS workspace_id FROM upload_sessions ORDER BY us_request_key')).rows).toEqual([
  {request_key:'assigned',workspace_id:b.workspace_id},{request_key:'legacy-owner',workspace_id:b.workspace_id},{request_key:'legacy-unowned',workspace_id:a.workspace_id},{request_key:'linked',workspace_id:b.workspace_id},
 ]);
}));

it('rolls back when a declared owner cannot be resolved instead of transferring it to A',()=>withPreviousSchema(async db=>{
 await insertTemplate(db,'legacy-owner');
 await db.query("INSERT INTO authoring_templates(template_id,principal) VALUES ('legacy-owner','company:missing:operator')");
 expect(await migrate(db)).toMatchObject({ok:false,issues:[{code:'LEGACY_WORKSPACE_OWNER_UNRESOLVED'}]});
 expect((await db.query("SELECT to_regclass('workspaces') AS target")).rows).toEqual([{target:null}]);
 expect((await db.query('SELECT count(*)::int AS total FROM templates')).rows).toEqual([{total:1}]);
}));
