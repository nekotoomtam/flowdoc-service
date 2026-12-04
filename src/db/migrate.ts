import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import type {Pool} from 'pg';
import type {Result} from '@flowdoc/core';
import {transaction} from './connection.js';
import {OperationError,failure} from '../errors.js';
import {backfill,backfillLegacyFontReferences} from '../templates/storage.js';
const directory=fileURLToPath(new URL('../../migrations/',import.meta.url));
const ledgerRename='032_prefixed_columns.sql';
export async function migrate(pool:Pool,location=directory):Promise<Result<{applied:string[]}>>{
 try{
  const names=(await readdir(location)).filter(n=>/^\d{3}_[a-zA-Z0-9_-]+\.sql$/.test(n)).sort();
  if(!names.length)throw new OperationError('MIGRATION_MISMATCH','migrations','No migration files found');
  const files=await Promise.all(names.map(async name=>{const sql=await readFile(join(location,name),'utf8');return {name,sql,checksum:createHash('sha256').update(sql).digest('hex')};}));
  const applied=await transaction(pool,async client=>{
   await client.query('SELECT pg_advisory_xact_lock(60430403)');
   await client.query('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
   const hasPrefixedLedger=await client.query<{prefixed:boolean}>(`SELECT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid='schema_migrations'::regclass AND attname='sm_name' AND NOT attisdropped
   ) AS prefixed`);
   let prefixed=hasPrefixedLedger.rows[0]!.prefixed;
   const previous=await client.query<{name:string;checksum:string}>(prefixed
    ?'SELECT sm_name AS name,sm_checksum AS checksum FROM schema_migrations ORDER BY sm_name'
    :'SELECT name,checksum FROM schema_migrations ORDER BY name');
   for(const [i,row] of previous.rows.entries())if(files[i]?.name!==row.name||files[i]?.checksum!==row.checksum)throw new OperationError('MIGRATION_MISMATCH','migrations','Applied migration history differs from this release');
   const done:string[]=[];
   for(const file of files.slice(previous.rows.length)){
    await client.query(file.sql);
    if(file.name===ledgerRename)prefixed=true;
    await client.query(prefixed
     ?'INSERT INTO schema_migrations(sm_name,sm_checksum) VALUES($1,$2)'
     :'INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[file.name,file.checksum]);
    done.push(file.name);
   }
   const legacyTemplateColumns=!files.some(file=>file.name==='050_template_identity_columns.sql');
   if(done.includes('002_current_version.sql')||done.includes('009_area_ownership.sql'))await backfill(client,legacyTemplateColumns);
   if(done.includes('017_font_references_jobs.sql'))await backfillLegacyFontReferences(client,!files.some(file=>file.name==='046_font_reference_columns.sql'),legacyTemplateColumns);
   return done;
  });return {ok:true,value:{applied},warnings:[]};
 }catch(error){
  const code=(error as {code?:string})?.code;
  if(code==='FD020')return failure(new OperationError('LEGACY_MODEL_DATA','migration','Legacy data requires explicit conversion into a new model20 namespace'));
  if(code==='FW001')return failure(new OperationError('LEGACY_WORKSPACE_OWNER_UNRESOLVED','migration','A legacy owner has no matching workspace'));
  if(code==='FW002')return failure(new OperationError('LEGACY_WORKSPACE_A_UNAVAILABLE','migration','Company A workspace is unavailable for legacy adoption'));
  return failure(error);
 }
}
