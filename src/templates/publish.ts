import type {Pool,PoolClient} from 'pg';
import {validateTemplate} from '@flowdoc/core';
import type {Result} from '@flowdoc/core';
import {transaction} from '../db/connection.js';
import {OperationError,failure} from '../errors.js';
import {lockTemplate} from './current.js';
import {assemble} from './assembly.js';
import {readRecord,writeSnapshot} from './storage.js';
import type {Registration} from './registry.js';
export async function publishCurrent(pool:Pool,command:{templateId:string;requestId:string}):Promise<Result<Registration>>{
 if(!command||typeof command.templateId!=='string'||typeof command.requestId!=='string'||!command.requestId.trim()||command.requestId.length>200)return failure(new OperationError('INVALID_ARGUMENT','requestId','A nonempty request ID up to 200 characters is required'));
 try{return {ok:true,value:await transaction(pool,c=>publishLockedCurrent(c,command)),warnings:[]};}catch(e){return failure(e);}
}

export async function publishLockedCurrent(c:PoolClient,command:{templateId:string;requestId:string}):Promise<Registration>{
 const identity=await lockTemplate(c,command.templateId);
 const prior=(await c.query('SELECT v.tv_id AS id,v.tv_version AS version,v.tv_fingerprint AS fingerprint FROM publication_receipts r JOIN template_versions v ON v.tv_id=r.pr_version_id WHERE r.pr_template_id=$1 AND r.pr_request_id=$2',[command.templateId,command.requestId])).rows[0];
 if(prior)return {templateId:command.templateId,docKey:identity.doc_key,version:prior.version,versionId:prior.id,fingerprint:prior.fingerprint,created:false};
 const version=Number((await c.query('SELECT COALESCE(MAX(tv_version),0)+1 AS next FROM template_versions WHERE tv_template_id=$1',[command.templateId])).rows[0].next);
 if(version>2147483647)throw new OperationError('VERSION_LIMIT','version','Version limit reached');
 const current=await readRecord(c,command.templateId),valid=validateTemplate(assemble(current,version));if(!valid.ok)throw new OperationError('INVALID_TEMPLATE',valid.issues[0]?.path??'template','Current template is not ready: '+valid.issues.map(x=>x.path).join(', '));
 const id=(await c.query('SELECT uuidv7() AS id')).rows[0].id;
 await c.query('INSERT INTO template_versions(tv_id,tv_template_id,tv_version,tv_definition_json,tv_fingerprint,tv_source_draft_revision) VALUES($1,$2,$3,$4,$5,$6)',[id,command.templateId,version,JSON.stringify(valid.value.definition),valid.value.fingerprint,current.revision]);
 await writeSnapshot(c,current,id);
 await c.query('INSERT INTO publication_receipts(pr_template_id,pr_request_id,pr_version_id) VALUES($1,$2,$3)',[command.templateId,command.requestId,id]);
 return {templateId:command.templateId,docKey:identity.doc_key,version,versionId:id,fingerprint:valid.value.fingerprint,created:true};
}
