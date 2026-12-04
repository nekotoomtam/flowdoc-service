import {cp,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {expect,it} from 'vitest';
import {migrate} from '../dist/db/migrate.js';
import {loadTemplate} from '../dist/templates/registry.js';
import {legacyModule} from './helpers/historical-service.mjs';
import {assertRuntimeSchema} from '../dist/db/runtime-schema.js';
import {isolatedDatabase} from './isolatedDatabase.mjs';

const migration='032_prefixed_columns.sql';
const migrations=(await readdir('migrations')).filter(name=>/^\d{3}_.*\.sql$/.test(name)).sort();
const upgrades=migrations.filter(name=>name>=migration);

it.each([false,true])('replays a prefixed migration ledger (existing=%s)',async existing=>{
 const db=isolatedDatabase();
 const oldMigrations=await mkdtemp(join(tmpdir(),'flowdoc-ledger-031-'));
 await db.setup();
 try{
  let previous=[],docKey;
  const consumer={ownerKey:'legacy-company',principalId:'test-pin'};
  if(existing){
   await cp('migrations',oldMigrations,{recursive:true,filter:path=>!upgrades.includes(basename(path))});
   const old=await migrate(db.pool,oldMigrations);
   expect(old.ok).toBe(true);
   previous=(await db.pool.query('SELECT name,checksum,applied_at FROM schema_migrations ORDER BY name')).rows;
   expect(previous).toHaveLength(31);
   const template=JSON.parse(await readFile('examples/srs-template.json','utf8'));
   const {registerTemplate}=await legacyModule('templates/registry');
   expect((await registerTemplate(db.pool,JSON.stringify({...template,version:1}))).ok).toBe(true);
   expect((await registerTemplate(db.pool,JSON.stringify({...template,version:2}))).ok).toBe(true);
   await db.pool.query('INSERT INTO document_baselines(owner_key,principal_id,template_id,version) VALUES ($1,$2,$3,1)',
    [consumer.ownerKey,consumer.principalId,template.templateId]);
   docKey=template.docKey;
   await expect(assertRuntimeSchema(db.pool)).rejects.toMatchObject({code:'RUNTIME_SCHEMA_REQUIRED'});
  }
  const upgraded=await migrate(db.pool);
  expect(upgraded.ok).toBe(true);
  expect(upgraded.value.applied.slice(-upgrades.length)).toEqual(upgrades);
  if(existing)expect(upgraded.value.applied).toEqual(upgrades);
  const after=(await db.pool.query('SELECT sm_name AS name,sm_checksum AS checksum,sm_applied_at AS applied_at FROM schema_migrations ORDER BY sm_name')).rows;
  expect(after).toHaveLength(migrations.length);
  if(existing){
   expect(after.slice(0,31)).toEqual(previous);
   const pinned=await loadTemplate(db.pool,docKey,undefined,consumer);
   expect(pinned.ok).toBe(true);
   expect(pinned.value.template.definition.version).toBe(1);
  }
  await expect(assertRuntimeSchema(db.pool)).resolves.toBeUndefined();
  expect(await migrate(db.pool)).toMatchObject({ok:true,value:{applied:[]}});
 }finally{
  await db.close();
  await rm(oldMigrations,{recursive:true,force:true});
 }
});
