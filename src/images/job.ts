import {imageNodes as collectImageNodes} from '../images/nodes.js';
import {mkdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import type {ResolvedDocument,Issue,Length} from '@flowdoc/core';
import type {ResourceFiles} from '../storage/resource-files.js';
import type {UploadConfig} from '../uploads/config.js';
import {transaction} from '../db/connection.js';
import {workerError} from '../workers/contracts.js';
import {prepareImage,type ImagePreparer} from './prepare.js';
import {downloadImage} from './download.js';
import {assertTaskPoolCapacity} from '../tasks/quota.js';
export interface RenderImage {path:string;width:number;height:number;mediaType:'image/jpeg'|'image/png'}
export interface JobImageInput {fontSnapshot?:import('../fonts/snapshot.js').FontSnapshot;fontStorageRoot?:string;document:ResolvedDocument;images:Record<string,RenderImage>}
export interface ImageJobDependencies {files:ResourceFiles;config:UploadConfig;prepare?:ImagePreparer}
export async function processing(pool:Pool,id:string,stage:string,completed:number,total:number,warnings:Issue[]){
 await pool.query(`INSERT INTO job_processing(jp_job_id,jp_stage,jp_completed,jp_total,jp_warnings_json) VALUES($1,$2,$3,$4,$5)
 ON CONFLICT(jp_job_id) DO UPDATE SET jp_stage=$2,jp_completed=$3,jp_total=$4,jp_warnings_json=$5,jp_updated_at=now()`,[id,stage,completed,total,JSON.stringify(warnings)]);
}
// Internal ownership transfer: only pass a freshly composed, exclusively owned graph.
// Resource IDs are rewritten in place; callers must not reuse the original graph.
export async function prepareOwnedJobImages(pool:Pool,jobId:string,document:ResolvedDocument,deps:ImageJobDependencies,signal:AbortSignal):Promise<JobImageInput>{
 if(process.env.FLOWDOC_WORKER_ISOLATION==='required'&&!deps.prepare)throw workerError('WORKER_IMAGE_PREPARER_REQUIRED');
 const nodes=collectImageNodes(document);
 const images:Record<string,RenderImage>={},warnings:Issue[]=[],sources=new Map<string,string|null>(),derivatives=new Map<string,string|null>();
 let completed=0,aggregate=0;await processing(pool,jobId,'preparing-resources',0,nodes.length,warnings);
 const abort=AbortSignal.any([signal,AbortSignal.timeout(300000)]),directory=deps.files.jobDirectory(jobId);if(nodes.some(n=>n.props.resourceId))await mkdir(directory,{recursive:true});
 const upload=(await pool.query('SELECT ujc_upload_id AS upload_id FROM upload_job_claims WHERE ujc_job_id=$1',[jobId])).rows[0]?.upload_id;
 const reserve=async(delta:number)=>transaction(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(60430405)');
  const row=(await c.query('SELECT us_reserved_bytes AS reserved_bytes,us_deleted_at AS deleted_at FROM upload_sessions WHERE us_id=$1 FOR UPDATE',[upload])).rows[0];if(!row||row.deleted_at)throw Error('Resource ownership unavailable');
  if(delta>0){const total=Number((await c.query('SELECT coalesce(sum(us_reserved_bytes),0) AS bytes FROM upload_sessions WHERE us_deleted_at IS NULL')).rows[0].bytes);if(total+delta>deps.config.stagingBytes||Number(row.reserved_bytes)+delta>deps.config.setBytes+64*1048576)throw Error('Resource staging budget');}
  if(delta>0)await assertTaskPoolCapacity(c,delta,deps.files.freeBytes);
  await c.query('UPDATE upload_sessions SET us_reserved_bytes=us_reserved_bytes+$2 WHERE us_id=$1',[upload,delta]);
 });
 const pt=(n:Length)=>n.unit==='mm'?n.value*72/25.4:n.value;
 for(const node of nodes){
  abort.throwIfAborted();const resourceId=node.props.resourceId,path='nodes.'+node.id;
  let unsafeWorker=false;
  try{
   if(!resourceId){node.props.resourceId='';continue;}
   const item=(await pool.query('SELECT ui_source_kind AS source_kind,ui_status AS status,ui_storage_key AS storage_key,ui_source_url AS source_url,ui_checksum AS checksum FROM upload_items WHERE ui_upload_id=$1 AND ui_id=$2',[upload,resourceId])).rows[0];
   if(!item)throw Error('Missing resource');
   if(!sources.has(resourceId)){
    sources.set(resourceId,null);
    if(item.source_kind==='upload'){if(item.status!=='received'||!item.storage_key)throw Error('Missing original');sources.set(resourceId,deps.files.path(item.storage_key));}
    else{
     const budget=Math.min(deps.config.fileBytes,50*1048576),file=join(directory,randomUUID()+'.bin');await reserve(budget);
     let bytes=0;try{bytes=await downloadImage(item.source_url,file,abort,budget);sources.set(resourceId,file);}finally{await reserve(bytes-budget);}
    }
   }
   const source=sources.get(resourceId);if(!source)throw Error('Source unavailable');
   const w=pt(node.props.width),h=pt(node.props.height),key=(item.checksum??resourceId)+':'+Math.ceil(w*200/72)+':'+Math.ceil(h*200/72);
   if(!derivatives.has(key)){
    derivatives.set(key,null);if(Object.keys(images).length>=20)throw Error('Image count budget');
    const budget=32*1048576;await reserve(budget);let retained=0;
    try{
     const prepared=await(deps.prepare??prepareImage)({sourcePath:source,outputDirectory:directory,widthPt:w,heightPt:h,signal:abort});
     warnings.push(...prepared.warnings.map(i=>({...i,path})));
     if(prepared.status==='prepared'){
      const i=prepared.image,size=i.mediaType==='image/png'?i.width*i.height*4:i.byteSize;
      if(aggregate+size>64*1048576){await unlink(i.path);throw Error('Image memory budget');}
      aggregate+=size;retained=i.byteSize;const id=randomUUID();images[id]=i;derivatives.set(key,id);
     }
    }catch(error){if((error as {code?:string})?.code==='WORKER_STOP_UNCONFIRMED')unsafeWorker=true;throw error;}finally{if(!unsafeWorker)await reserve(retained-budget);}
   }
   node.props.resourceId=derivatives.get(key)??'';
  }catch(error){
   if(['STORAGE_CAPACITY','WORKER_STOP_UNCONFIRMED','WORKER_IMAGE_PREPARER_REQUIRED'].includes((error as {code?:string})?.code??''))throw error;
   abort.throwIfAborted();node.props.resourceId='';warnings.push({code:'IMAGE_UNUSABLE',path,message:'Image unavailable or exceeded preparation limits'});
  }finally{completed++;if(!unsafeWorker)await processing(pool,jobId,'preparing-resources',completed,nodes.length,warnings);}
 }
 await processing(pool,jobId,'rendering',completed,nodes.length,warnings);return {document,images};
}
