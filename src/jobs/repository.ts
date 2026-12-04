import {generationJobsRead} from './column-projection.js';
import type {Pool,PoolClient} from 'pg';
import type {Result,Issue,PreparedInput} from '@flowdoc/core';
import {failure,OperationError} from '../errors.js';
import type {Job,JobView} from './types.js';
type Queryable=Pool|PoolClient;
export const validJobId=(id:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
export async function getJob(pool:Queryable,id:string,includePreview=false):Promise<Result<JobView>>{
 if(!validJobId(id))return failure(new OperationError('INVALID_JOB_ID','jobId','Invalid job ID'));
 try{
  const r=await pool.query(`SELECT j.id,j.status,j.warnings_json,j.skipped_indices,j.errors_json,COALESCE(v.tv_version,0) AS version FROM ${generationJobsRead} j LEFT JOIN template_versions v ON v.tv_id=j.template_version_id WHERE j.id=$1 AND j.task_id IS NULL AND (j.template_version_id IS NOT NULL OR $2)`,[id,includePreview]);
  const row=r.rows[0];if(!row)return failure(new OperationError('JOB_NOT_FOUND','jobId','Job not found'));
  const progress=(await pool.query('SELECT jp_stage AS stage,jp_completed AS completed,jp_total AS total,jp_warnings_json AS warnings_json FROM job_processing WHERE jp_job_id=$1',[id])).rows[0];
  const warnings=[...row.warnings_json,...(progress?.warnings_json??[])];
  return {ok:true,value:{jobId:row.id,version:row.version,status:row.status,hasWarnings:warnings.length>0,warnings,skippedContentIndices:row.skipped_indices,errors:row.errors_json,...(progress?{processing:{stage:progress.stage,completed:progress.completed,total:progress.total,warningCount:progress.warnings_json.length}}:{})},warnings};
 }catch(error){return failure(error);}
}
export async function claimNextJob(pool:Queryable):Promise<Job|null>{
 const r=await pool.query("UPDATE generation_jobs SET gj_status='running',gj_started_at=now() WHERE gj_id=(SELECT gj_id FROM generation_jobs WHERE gj_status='queued' ORDER BY gj_created_at,gj_id FOR UPDATE SKIP LOCKED LIMIT 1) AND gj_status='queued' AND gj_task_id IS NULL RETURNING gj_id AS id,gj_template_version_id AS template_version_id,gj_prepared_input AS prepared_input,gj_original_input AS original_input,gj_preview_definition AS preview_definition,gj_preview_fingerprint AS preview_fingerprint");
 const row=r.rows[0];
 const fonts=row?(await pool.query('SELECT jfs_snapshot AS snapshot FROM job_font_snapshots WHERE jfs_job_id=$1',[row.id])).rows[0]?.snapshot:undefined;
 return row?{...(fonts?{fontSnapshot:fonts}:{}),id:row.id,versionId:row.template_version_id,preparedInput:row.prepared_input,originalInput:row.original_input,...(row.preview_definition?{previewDefinition:row.preview_definition,previewFingerprint:row.preview_fingerprint}:{})}:null;
}
export async function failJob(pool:Queryable,id:string,issues:Issue[],warnings:Issue[]=[]):Promise<boolean>{
 const r=await pool.query("WITH failed AS (UPDATE generation_jobs SET gj_status='failed',gj_finished_at=now(),gj_errors_json=$2 WHERE gj_id=$1 AND gj_status='running' RETURNING gj_id AS id), progress AS (UPDATE job_processing p SET jp_stage='failed',jp_warnings_json=p.jp_warnings_json||$3::jsonb,jp_updated_at=now() FROM failed f WHERE p.jp_job_id=f.id RETURNING p.jp_job_id) SELECT id FROM failed",[id,JSON.stringify(issues),JSON.stringify(warnings)]);return r.rowCount===1;
}
export async function failInterruptedJobs(pool:Queryable):Promise<void>{
 await pool.query("UPDATE generation_jobs SET gj_status='failed',gj_finished_at=now(),gj_errors_json=$1 WHERE gj_status='running' AND gj_task_id IS NULL",[JSON.stringify([{code:'PROCESS_INTERRUPTED',path:'job',message:'Processing interrupted; submit a new job'}])]);
 await pool.query(`UPDATE job_processing SET jp_stage='failed',jp_updated_at=now() WHERE jp_job_id IN (SELECT id FROM ${generationJobsRead} AS generation_jobs WHERE status='failed') AND jp_stage<>'failed'`);
}
