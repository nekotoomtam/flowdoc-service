import {generationJobsRead} from '../jobs/column-projection.js';
import type {Pool,PoolClient} from 'pg';
import {randomUUID,createHash} from 'node:crypto';
import {transaction} from '../db/connection.js';
import {OperationError} from '../errors.js';
import {validJobId} from '../jobs/repository.js';
import type {ResourceFiles} from '../storage/resource-files.js';
import type {UploadConfig} from './config.js';
import {validateManifest} from './validation.js';
import {assertTaskPoolCapacity} from '../tasks/quota.js';
const error=(code:string,message:string)=>new OperationError(code,'upload',message);
export function createUploads(deps:{pool:Pool;files:ResourceFiles;config:UploadConfig;clock?:()=>number}){
 const {pool,files,config}=deps,now=deps.clock??Date.now;
 const active=new Map<string,AbortController>();let closing=false;
 const completions=new Map<string,Promise<void>>();
 const lock=async(c:PoolClient)=>{await c.query('SELECT pg_advisory_xact_lock(60430405)');};
 const session=async(c:PoolClient,id:string)=>{
  if(!validJobId(id))throw error('INVALID_UPLOAD','Invalid upload ID');
  const r=await c.query('SELECT us_status AS status,us_expires_at AS expires_at FROM upload_sessions WHERE us_id=$1 FOR UPDATE',[id]);
  if(!r.rowCount)throw error('UPLOAD_NOT_FOUND','Upload not found');return r.rows[0];
 };
 const usable=(s:any)=>{if(s.status==='expired'||+new Date(s.expires_at)<=now())throw error('UPLOAD_GONE','Upload expired');};
 async function get(id:string){
  if(!validJobId(id))throw error('INVALID_UPLOAD','Invalid upload ID');
  const r=await pool.query('SELECT us_status AS status,us_expires_at AS expires_at FROM upload_sessions WHERE us_id=$1',[id]);if(!r.rowCount)throw error('UPLOAD_NOT_FOUND','Upload not found');
  const s=r.rows[0],items=(await pool.query('SELECT ui_id AS id,ui_key AS key,ui_source_kind AS source_kind,ui_status AS status,ui_expected_bytes AS expected_bytes,ui_received_bytes AS received_bytes,ui_error_code AS error_code FROM upload_items WHERE ui_upload_id=$1 ORDER BY ui_created_at,ui_id',[id])).rows;
  const claim=(await pool.query(`SELECT j.status,j.finished_at FROM upload_job_claims c JOIN ${generationJobsRead} j ON j.id=c.ujc_job_id WHERE c.ujc_upload_id=$1`,[id])).rows[0];
  const expiry=claim?claim.finished_at?new Date(+new Date(claim.finished_at)+3600000):null:s.expires_at;
  return {uploadId:id,status:s.status==='expired'||(expiry&&+new Date(expiry)<=now())?'expired':claim?'claimed':s.status,expiresAt:expiry,
   items:items.map(i=>({resourceId:i.id,key:i.key,source:i.source_kind,status:i.status,expectedBytes:i.expected_bytes===null?null:Number(i.expected_bytes),receivedBytes:Number(i.received_bytes),errorCode:i.error_code})),
   received:items.filter(i=>i.status==='received').length,declared:items.filter(i=>i.status==='declared').length,total:items.length};
 }
 async function create(input:unknown,principal?:string){
  const m=validateManifest(input,config),digest=createHash('sha256').update(JSON.stringify(m)).digest('hex');
  const requestKey=principal?'authoring:'+createHash('sha256').update(JSON.stringify([principal,m.requestKey])).digest('hex'):m.requestKey;
  const id=await transaction(pool,async c=>{
   await lock(c);const old=(await c.query('SELECT us_authoring_principal AS authoring_principal,us_manifest_digest AS manifest_digest,us_id AS id,us_status AS status,us_expires_at AS expires_at FROM upload_sessions WHERE us_request_key=$1',[requestKey])).rows[0];
   if(old){if((old.authoring_principal??null)!==(principal??null))throw error('UPLOAD_CONFLICT','Request key already used');usable(old);if(old.manifest_digest!==digest)throw error('UPLOAD_CONFLICT','Request key already used');return old.id;}
   const quota=(await c.query('SELECT count(*) AS count,coalesce(sum(us_reserved_bytes),0) AS bytes FROM upload_sessions WHERE us_deleted_at IS NULL')).rows[0];
   const size=m.items.reduce((n,i)=>n+(i.source==='upload'?i.byteSize:0),0);
   if(Number(quota.count)>=config.maxSessions||Number(quota.bytes)+size>config.stagingBytes)throw error('UPLOAD_CAPACITY','Staging capacity reached');
   await assertTaskPoolCapacity(c,size,files.freeBytes);
   const t=now(),id=(await c.query('INSERT INTO upload_sessions(us_request_key,us_manifest_digest,us_reserved_bytes,us_last_progress_at,us_expires_at,us_absolute_expires_at,us_authoring_principal) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING us_id AS id',[requestKey,digest,size,new Date(t),new Date(t+Math.min(config.idleMs,config.absoluteMs)),new Date(t+config.absoluteMs),principal??null])).rows[0].id;
   for(const i of m.items)await c.query('INSERT INTO upload_items(ui_upload_id,ui_key,ui_source_kind,ui_media_type,ui_expected_bytes,ui_source_url,ui_status) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,i.key,i.source,i.source==='upload'?i.mediaType:null,i.source==='upload'?i.byteSize:null,i.source==='url'?i.url:null,i.source==='url'?'declared':'pending']);
   return id;
  });return {...await get(id),limits:{fileBytes:config.fileBytes,setBytes:config.setBytes,base64Bytes:config.base64Bytes}};
 }
 async function receive(id:string,itemId:string,input:AsyncIterable<Uint8Array>,external?:AbortSignal){
  if(closing)throw error('UNAVAILABLE','Uploads unavailable');
  if(active.size>=config.streams)throw error('UPLOAD_BUSY','Upload streams busy');
  if(!validJobId(itemId))throw error('INVALID_UPLOAD','Invalid resource ID');
  const attempt=randomUUID(),abort=new AbortController();active.set(attempt,abort);
  let complete!:()=>void;completions.set(attempt,new Promise(resolve=>{complete=resolve;}));
  const onAbort=()=>abort.abort();external?.addEventListener('abort',onAbort,{once:true});if(external?.aborted)abort.abort();
  const name=attempt+'.bin';let published=false,claimed=false,old:any,pending:Promise<unknown>|undefined;
  let idle:NodeJS.Timeout|undefined;const reset=()=>{if(idle)clearTimeout(idle);idle=setTimeout(()=>abort.abort(),config.requestIdleMs);};
  const deadline=setTimeout(()=>abort.abort(),config.requestMs);reset();
  try{
   old=await transaction(pool,async c=>{
    const s=await session(c,id);usable(s);if(s.status!=='open')throw error('UPLOAD_CONFLICT','Upload is immutable');
    const i=(await c.query('SELECT ui_source_kind AS source_kind,ui_attempt_id AS attempt_id,ui_status AS status,ui_expected_bytes AS expected_bytes,ui_checksum AS checksum FROM upload_items WHERE ui_id=$1 AND ui_upload_id=$2 FOR UPDATE',[itemId,id])).rows[0];
    if(!i)throw error('UPLOAD_NOT_FOUND','Resource not found');if(i.source_kind!=='upload'||i.attempt_id)throw error('UPLOAD_CONFLICT','Resource cannot receive');
    await c.query("UPDATE upload_items SET ui_attempt_id=$2,ui_status=CASE WHEN ui_status='received' THEN ui_status ELSE 'receiving' END,ui_error_code=NULL WHERE ui_id=$1",[itemId,attempt]);return i;
   });claimed=true;
   if(old.status==='received'){
    const hash=await files.digest(input,Number(old.expected_bytes),abort.signal,reset);
    if(hash!==old.checksum)throw error('UPLOAD_CONFLICT','Resource differs from completed upload');
    return await get(id);
   }
   let last=0;
   const result=await files.receive(name,input,Number(old.expected_bytes),abort.signal,bytes=>{
    reset();if(now()-last>=1000&&!pending){last=now();pending=pool.query("UPDATE upload_items SET ui_received_bytes=$3,ui_updated_at=$4 WHERE ui_id=$1 AND ui_attempt_id=$2",[itemId,attempt,bytes,new Date(now())]).then(()=>pool.query("UPDATE upload_sessions SET us_last_progress_at=$2,us_expires_at=LEAST(us_absolute_expires_at,$3),us_updated_at=$2 WHERE us_id=$1 AND us_status='open' AND us_expires_at>$2 RETURNING us_id AS id",[id,new Date(now()),new Date(now()+config.idleMs)])).then(r=>{if(r.rowCount!==1)abort.abort();}).catch(()=>abort.abort()).finally(()=>{pending=undefined;});}
   });await pending;
   await transaction(pool,async c=>{
    const s=await session(c,id);usable(s);
    const update=await c.query("UPDATE upload_items SET ui_status='received',ui_storage_key=$3,ui_checksum=$4,ui_received_bytes=$5,ui_attempt_id=NULL,ui_updated_at=$6 WHERE ui_id=$1 AND ui_attempt_id=$2",[itemId,attempt,name,result.sha256,result.byteSize,new Date(now())]);
    if(update.rowCount!==1)throw error('UPLOAD_CONFLICT','Attempt no longer active');
    await c.query('UPDATE upload_sessions SET us_last_progress_at=$2,us_expires_at=LEAST(us_absolute_expires_at,$3) WHERE us_id=$1',[id,new Date(now()),new Date(now()+config.idleMs)]);
   });published=true;return await get(id);
  }finally{
   await pending;
   clearTimeout(deadline);if(idle)clearTimeout(idle);external?.removeEventListener('abort',onAbort);
   try{
    if(claimed&&!published){
     const row=(await pool.query('SELECT ui_storage_key AS storage_key FROM upload_items WHERE ui_id=$1',[itemId])).rows[0];
     if(row?.storage_key!==name)await files.remove(name);
     await files.remove(name+'.part');
     await pool.query("UPDATE upload_items SET ui_attempt_id=NULL,ui_status=CASE WHEN ui_storage_key IS NOT NULL THEN 'received' ELSE 'incomplete' END,ui_received_bytes=CASE WHEN ui_storage_key IS NOT NULL THEN ui_received_bytes ELSE 0 END,ui_error_code=CASE WHEN ui_storage_key IS NOT NULL THEN NULL ELSE 'UPLOAD_INTERRUPTED' END WHERE ui_id=$1 AND ui_attempt_id=$2",[itemId,attempt]);
    }
   }finally{active.delete(attempt);completions.delete(attempt);complete();}
  }
 }
 async function finalize(id:string){
  await transaction(pool,async c=>{
   const s=await session(c,id);usable(s);if(s.status==='ready')return;
   const items=(await c.query('SELECT ui_attempt_id AS attempt_id,ui_status AS status,ui_source_kind AS source_kind,ui_storage_key AS storage_key,ui_expected_bytes AS expected_bytes FROM upload_items WHERE ui_upload_id=$1',[id])).rows;
   if(items.some(i=>i.attempt_id||!['received','declared'].includes(i.status)))throw error('UPLOAD_INCOMPLETE','Upload set incomplete');
   for(const i of items)if(i.source_kind==='upload'&&!await files.exists(i.storage_key,Number(i.expected_bytes)))throw error('UPLOAD_INCOMPLETE','Resource unavailable');
   await c.query("UPDATE upload_sessions SET us_status='ready',us_ready_at=$2,us_expires_at=$3,us_updated_at=$2 WHERE us_id=$1",[id,new Date(now()),new Date(now()+config.readyMs)]);
  });return get(id);
 }
 async function cleanup(){
  const expired=await transaction(pool,async c=>{
   // Lock the session before looking up claims: admission uses the same lock.
   // A concurrent claim committed while this query waits must be visible below.
   const rows=(await c.query(`SELECT us_id AS id FROM upload_sessions WHERE us_deleted_at IS NULL AND
    (us_expires_at<=$1 OR EXISTS(SELECT 1 FROM upload_job_claims u WHERE u.ujc_upload_id=upload_sessions.us_id)) FOR UPDATE`,[new Date(now())])).rows;
   const eligible=[];for(const s of rows){
    const job=(await c.query(`SELECT j.status,j.finished_at FROM upload_job_claims u JOIN ${generationJobsRead} j ON j.id=u.ujc_job_id WHERE u.ujc_upload_id=$1`,[s.id])).rows[0];
    if(job&&(['queued','running'].includes(job.status)||!job.finished_at||+new Date(job.finished_at)+3600000>now()))continue;
    eligible.push(s);
   }
   const ids=[];for(const s of eligible){const busy=(await c.query('SELECT ui_attempt_id AS attempt_id FROM upload_items WHERE ui_upload_id=$1 AND ui_attempt_id IS NOT NULL',[s.id])).rows.some(i=>active.has(i.attempt_id));if(busy)continue;await c.query("UPDATE upload_sessions SET us_status='expired',us_retired_at=coalesce(us_retired_at,$2) WHERE us_id=$1",[s.id,new Date(now())]);ids.push(s.id);}return ids;
  });
  for(const id of expired){const items=(await pool.query('SELECT ui_storage_key AS storage_key,ui_attempt_id AS attempt_id FROM upload_items WHERE ui_upload_id=$1',[id])).rows;for(const i of items){if(i.storage_key)await files.remove(i.storage_key);if(i.attempt_id){await files.remove(i.attempt_id+'.bin');await files.remove(i.attempt_id+'.bin.part');}}
   const claim=(await pool.query('SELECT ujc_job_id AS job_id FROM upload_job_claims WHERE ujc_upload_id=$1',[id])).rows[0];if(claim)await files.removeJob(claim.job_id);
   await transaction(pool,async c=>{await c.query("UPDATE upload_items SET ui_storage_key=NULL,ui_source_url=NULL,ui_attempt_id=NULL,ui_status='expired' WHERE ui_upload_id=$1",[id]);await c.query('UPDATE upload_sessions SET us_deleted_at=$2,us_reserved_bytes=0 WHERE us_id=$1',[id,new Date(now())]);});
  }
  await pool.query('DELETE FROM upload_sessions WHERE us_deleted_at IS NOT NULL AND us_deleted_at<=$1',[new Date(now()-config.metadataMs)]);
 }
 async function recover(){
  if(active.size)throw Error('Recovery requires inactive receiver');
  await pool.query("UPDATE upload_items SET ui_attempt_id=NULL,ui_status=CASE WHEN ui_storage_key IS NOT NULL THEN 'received' ELSE 'incomplete' END WHERE ui_attempt_id IS NOT NULL");
  const rows=(await pool.query('SELECT ui_id AS id,ui_storage_key AS storage_key,ui_expected_bytes AS expected_bytes FROM upload_items WHERE ui_storage_key IS NOT NULL')).rows;
  const referenced=new Set(rows.map(i=>i.storage_key));for(const name of await files.names())if(!referenced.has(name))await files.remove(name);
  for(const i of rows)if(!await files.exists(i.storage_key,Number(i.expected_bytes)))await transaction(pool,async c=>{
   await c.query("UPDATE upload_items SET ui_status='incomplete',ui_storage_key=NULL,ui_checksum=NULL,ui_received_bytes=0,ui_error_code='RESOURCE_MISSING' WHERE ui_id=$1",[i.id]);
   await c.query("UPDATE upload_sessions SET us_status='expired',us_expires_at=$2 WHERE us_id=(SELECT ui_upload_id FROM upload_items WHERE ui_id=$1) AND us_status='ready' AND NOT EXISTS(SELECT 1 FROM upload_job_claims u WHERE u.ujc_upload_id=upload_sessions.us_id)",[i.id,new Date(now())]);
  });
  await cleanup();
 }
 return {create,get,receive,finalize,cleanup,recover,config,async stop(){closing=true;for(const a of active.values())a.abort();await Promise.all([...completions.values()]);},get activeCount(){return active.size;}};
}
export type Uploads=ReturnType<typeof createUploads>;
