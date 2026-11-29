import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {transaction} from '../db/connection.js';

export interface DocumentConsumer {ownerKey:string;principalId:string}

export function companyConsumer(company:string){
  return {ownerKey:'company:'+createHash('sha256').update(company).digest().toString('hex'),principalId:'document-api',label:'API บริษัท '+company};
}

export async function documentBaseline(db:Pool|PoolClient,id:string,consumer:DocumentConsumer){
 const rows=await db.query<{version:number;pinned:boolean}>(`
   SELECT v.tv_version AS version,b.db_version IS NOT NULL AS pinned
   FROM template_versions v LEFT JOIN document_baselines b
     ON b.db_template_id=v.tv_template_id AND b.db_version=v.tv_version AND b.db_owner_key=$2 AND b.db_principal_id=$3
   WHERE v.tv_template_id=$1 ORDER BY v.tv_version DESC`,[id,consumer.ownerKey,consumer.principalId]);
 return {pinned:rows.rows.find(row=>row.pinned)?.version??null,versions:rows.rows.map(row=>row.version)};
}

export async function setDocumentBaseline(pool:Pool,id:string,consumer:DocumentConsumer,
 expected:{pinned:number|null;latest:number},target:number){
 return transaction(pool,client=>setDocumentBaselineInTransaction(client,id,consumer,expected,target));
}

export async function setDocumentBaselineInTransaction(client:PoolClient,id:string,consumer:DocumentConsumer,
 expected:{pinned:number|null;latest:number},target:number){
   await client.query('SELECT tpl_id FROM templates WHERE tpl_id=$1 FOR UPDATE',[id]);
   const state=await documentBaseline(client,id,consumer);
   if(state.pinned!==expected.pinned || state.versions[0]!==expected.latest)return 'stale';
   if(!state.versions.includes(target))return 'invalid';
   await client.query(`INSERT INTO document_baselines(db_owner_key,db_principal_id,db_template_id,db_version) VALUES ($1,$2,$3,$4)
     ON CONFLICT(db_owner_key,db_principal_id,db_template_id) DO UPDATE SET db_version=EXCLUDED.db_version`,
     [consumer.ownerKey,consumer.principalId,id,target]);
   return 'updated';
}
