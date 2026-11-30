import type {DocumentConsumer} from './baseline.js';
import type {Pool} from 'pg';
import {validateTemplate} from '@flowdoc/core';
import type {Result,ValidatedTemplate} from '@flowdoc/core';
import {transaction} from '../db/connection.js';
import {OperationError,failure} from '../errors.js';
import {freshRecord,writeCurrent,writeSnapshot,verifySnapshot} from './storage.js';
export interface Registration {templateId:string;docKey:string;version:number;versionId:string;fingerprint:string;created:boolean}
export interface SelectedTemplate {versionId:string;template:ValidatedTemplate}
export async function registerTemplate(pool:Pool,rawJson:string):Promise<Result<Registration>>{
 if(typeof rawJson!=='string')return failure(new OperationError('INVALID_TEMPLATE','template','Registration requires raw JSON text'));
 const valid=validateTemplate(rawJson);if(!valid.ok)return valid;
 const {definition:t,fingerprint}=valid.value;
 if(!Number.isSafeInteger(t.version)||t.version>2147483647)return failure(new OperationError('INVALID_TEMPLATE','version','Version must be an integer from 1 to 2147483647'));
 try{
  const value=await transaction(pool,async client=>{
   await client.query('INSERT INTO templates(tpl_id,tpl_doc_key,tpl_name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[t.templateId,t.docKey,t.name]);
   const identity=await client.query<{id:string;doc_key:string}>('SELECT tpl_id AS id,tpl_doc_key AS doc_key FROM templates WHERE tpl_id=$1 OR tpl_doc_key=$2 ORDER BY tpl_id FOR UPDATE',[t.templateId,t.docKey]);
   if(identity.rows.length!==1||identity.rows[0]!.id!==t.templateId||identity.rows[0]!.doc_key!==t.docKey)throw new OperationError('TEMPLATE_IDENTITY_CONFLICT','template','Template ID and key belong to different identities');
   const inserted=await client.query<{id:string;source_draft_revision:number|null}>(`INSERT INTO template_versions
     (tv_id,tv_template_id,tv_version,tv_definition_json,tv_fingerprint,tv_source_draft_revision)
     VALUES(uuidv7(),$1,$2,$3,$4,CASE WHEN NOT EXISTS(SELECT 1 FROM template_current WHERE tc_template_id=$1) THEN 1 END)
     ON CONFLICT(tv_template_id,tv_version) DO NOTHING RETURNING tv_id AS id,tv_source_draft_revision AS source_draft_revision`,
     [t.templateId,t.version,JSON.stringify(t),fingerprint]);
   const insertedRow=inserted.rows[0];
   let versionId=insertedRow?.id;
   if(!versionId){const existing=await client.query<{id:string;fingerprint:string}>('SELECT tv_id AS id,tv_fingerprint AS fingerprint FROM template_versions WHERE tv_template_id=$1 AND tv_version=$2',[t.templateId,t.version]);if(existing.rows[0]?.fingerprint!==fingerprint)throw new OperationError('TEMPLATE_VERSION_CONFLICT','version','Registered version has different content');versionId=existing.rows[0]!.id;}
   if(insertedRow){
    const record=await freshRecord(client,t);
    await writeSnapshot(client,record,versionId,true);
    if(insertedRow.source_draft_revision!==null)await writeCurrent(client,record);
   }
   return {templateId:t.templateId,docKey:t.docKey,version:t.version,versionId,fingerprint,created:inserted.rowCount===1};
  });return {ok:true,value,warnings:[]};
 }catch(error){return failure(error);}
}
export async function loadTemplate(pool:Pool,docKey:string,version?:number,consumer?:DocumentConsumer):Promise<Result<SelectedTemplate>>{
 if(typeof docKey!=='string'||!docKey.trim()||(version!==undefined&&(!Number.isSafeInteger(version)||version<1||version>2147483647)))return failure(new OperationError('INVALID_DATA','template','Invalid template key or version'));
 try{
  const found=await pool.query<{id:string|null;definition_json:unknown;fingerprint:string}>(`SELECT v.id,v.definition_json,v.fingerprint FROM templates t LEFT JOIN LATERAL
   (SELECT v0.tv_id AS id,v0.tv_definition_json AS definition_json,v0.tv_fingerprint AS fingerprint FROM template_versions v0
    WHERE v0.tv_template_id=t.tpl_id AND v0.tv_version=COALESCE($2::integer,
      (SELECT b.db_version FROM document_baselines b WHERE b.db_template_id=t.tpl_id AND b.db_owner_key=$3 AND b.db_principal_id=$4),v0.tv_version)
    ORDER BY v0.tv_version DESC LIMIT 1) v ON true WHERE t.tpl_doc_key=$1`,[docKey,version??null,consumer?.ownerKey??null,consumer?.principalId??null]);
  if(!found.rows.length)throw new OperationError('TEMPLATE_NOT_FOUND','docKey','Template not found');
  const row=found.rows[0]!;if(!row.id)throw new OperationError('VERSION_NOT_FOUND','version','Template version not found');
  const valid=validateTemplate(row.definition_json);if(!valid.ok||valid.value.fingerprint!==row.fingerprint)throw new OperationError('STORAGE_FAILED','template','Stored template failed validation');
  const template=await transaction(pool,c=>verifySnapshot(c,row.id!,valid.value.definition.version,row.fingerprint));
  return {ok:true,value:{versionId:row.id,template},warnings:[]};
 }catch(error){return failure(error);}
}
