import {permissionAccounts} from './permission-identity.mjs';
import {beginPermissionAudit} from './permission-audit.mjs';
import {createHash,timingSafeEqual} from 'node:crypto';
import {validateTemplate} from '@flowdoc/core';
import {transaction} from '../../dist/db/connection.js';
import {OperationError} from '../../dist/errors.js';
import {assemble} from '../../dist/templates/assembly.js';
import {companyConsumer,documentBaseline,setDocumentBaselineInTransaction} from '../../dist/templates/baseline.js';
import {publishLockedCurrent} from '../../dist/templates/publish.js';
import {readRecord} from '../../dist/templates/storage.js';
import {ownerQuery} from './scope-editor.mjs';

const hash=value=>createHash('sha256').update(value).digest();
const positive=value=>Number.isSafeInteger(value)&&value>0&&value<=2147483647;

export {companyConsumer} from '../../dist/templates/baseline.js';

// The trial provisions one API consumer per company. Resolve its grants at intake,
// since drafts can be created, published or trashed while the credential is active.
export function companyTaskResolver(pool,company,token,allowedDocKeys){
  if(typeof company!=='string'||!company||typeof token!=='string'||token.length<32)throw Error('Invalid company credential');
  if(!Array.isArray(allowedDocKeys)||allowedDocKeys.some(key=>typeof key!=='string'||!key.trim()))throw Error('Invalid document grant');
  const granted=[...new Set(allowedDocKeys)];
  const credential=hash('Bearer '+token);
  const {ownerKey,principalId}=companyConsumer(company);
  return async header=>{
    if(typeof header!=='string'||!timingSafeEqual(credential,hash(header)))return null;
    const {rows}=await pool.query(`SELECT t.tpl_doc_key AS doc_key FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id
      WHERE o.po_customer=$1 AND o.po_trashed_at IS NULL AND t.tpl_doc_key=ANY($2::text[])
      AND EXISTS(SELECT FROM template_versions v WHERE v.tv_template_id=t.tpl_id)`,[company,granted]);
    return {ownerKey,principalId,taskRead:false,docKeys:rows.map(row=>row.doc_key)};
  };
}

async function draftSnapshot(client,id){
  const record=await readRecord(client,id);
  const result=validateTemplate(assemble(record,1));
  if(!result.ok)throw new OperationError('INVALID_TEMPLATE','draft','Draft cannot be published');
  return {revision:record.revision,fingerprint:result.value.fingerprint};
}

async function reviewState(client,id){
  const {rows:[state]}=await client.query(`SELECT o.po_review_required AS required,
    (SELECT json_build_object('revision',r.pdr_revision,'by',w.login)
     FROM perm_draft_reviews r JOIN ${permissionAccounts} w ON w.account_id=r.pdr_reviewer
     WHERE r.pdr_template_id=o.po_template_id AND NOT perm_review_blocked(r.pdr_template_id,r.pdr_revision,r.pdr_reviewer)
     ORDER BY r.pdr_revision DESC,r.pdr_reviewed_at DESC,r.pdr_reviewer LIMIT 1) AS last
    FROM perm_owners o WHERE o.po_template_id=$1`,[id]);
  return state;
}

export function registerCompanyReleases(app,pool){
  const route='/api/companies/:company/drafts/:id';
  function handle(method,path,run){
    app.route({method,url:route+path,async handler(req,reply){
      const {company,id}=req.params;
      try{
        const result=await transaction(pool,async client=>{
          const owner=await client.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest]);
          if(!owner.rowCount){
            if(path!=='/publication-state'&&path!=='/publish-baseline'&&!(method==='GET'&&path==='/review-policy'))return [403];
            const grant=await client.query("SELECT FROM scope_paths WHERE sp_key_digest=$1 AND sp_company=$2 AND sp_template_id=$3 AND sp_action='publish'",[req.webDigest,company,id]);
            if(!grant.rowCount)return [403];
          }
          if(path==='/publish-baseline')await client.query('SELECT FROM perm_company_spaces WHERE pcs_company=$1 FOR SHARE',[company]);
          const doc=await client.query(`SELECT t.tpl_id AS id FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id
            WHERE o.po_customer=$1 AND o.po_trashed_at IS NULL AND t.tpl_id=$2 FOR UPDATE OF t FOR SHARE OF o`,[company,id]);
          if(!doc.rowCount)return [404];
          return run(client,id,companyConsumer(company),req.body,req);
        });
        return reply.code(result[0]).send(result[1]);
      }catch(error){
        if(error instanceof OperationError&&error.code==='INVALID_TEMPLATE')return reply.code(422).send({error:'invalid_draft'});
        throw error;
      }
    }});
  }
  handle('GET','/baseline',async(client,id,consumer)=>{
    const state=await documentBaseline(client,id,consumer);
    return [200,{...state,latest:state.versions[0]??0,...await draftSnapshot(client,id),review:await reviewState(client,id),consumer}];
  });
  handle('GET','/publication-state',async(client,id,consumer)=>{
    const {versions,pinned}=await documentBaseline(client,id,consumer);
    return [200,{latest:versions[0]??0,pinned,...await draftSnapshot(client,id),review:await reviewState(client,id),consumer}];
  });
  handle('GET','/review-policy',async(client,id)=>[200,await reviewState(client,id)]);
  handle('PUT','/review-policy',async(client,id,_consumer,body,req)=>{
    if(typeof body?.required!=='boolean')return [400];
    const audit=await beginPermissionAudit(client,{company:req.params.company,actorDigest:req.webDigest,action:'review-policy',documentId:id});
    await client.query('UPDATE perm_owners SET po_review_required=$2 WHERE po_template_id=$1',[id,body.required]);
    await audit.record();
    return [200,await reviewState(client,id)];
  });
  handle('PUT','/baseline',async(client,id,consumer,body)=>{
    if(!positive(body?.version)||!positive(body.latest)||(body.pinned!==null&&!positive(body.pinned)))return [400];
    const changed=await setDocumentBaselineInTransaction(client,id,consumer,body,body.version);
    return changed==='updated'?[200,{version:body.version}]:[changed==='stale'?409:422,{error:changed}];
  });
  handle('POST','/publish-baseline',async(client,id,consumer,body)=>{
    if(!positive(body?.revision)||!Number.isSafeInteger(body.latest)||body.latest<0||
       typeof body.fingerprint!=='string'||body.fingerprint.length>150||typeof body.requestId!=='string'||
       !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.requestId))return [400];
    // The request ID covers the exact confirmation, even if the reply was lost and the draft later changed.
    const prefix='company-release:'+body.requestId.toLowerCase()+':';
    const receipt=prefix+hash(JSON.stringify([body.revision,body.fingerprint,body.latest])).toString('hex');
    const {rows:[prior]}=await client.query(`SELECT r.pr_request_id AS request_id,v.tv_version AS version FROM publication_receipts r
      JOIN template_versions v ON v.tv_id=r.pr_version_id WHERE r.pr_template_id=$1 AND starts_with(r.pr_request_id,$2)`,[id,prefix]);
    if(prior)return prior.request_id===receipt?[200,{version:prior.version}]:[409,{error:'request_conflict'}];
    await client.query('SELECT tc_revision AS revision FROM template_current WHERE tc_template_id=$1 FOR UPDATE',[id]);
    const snapshot=await draftSnapshot(client,id);
    const {versions}=await documentBaseline(client,id,consumer);
    if(snapshot.revision!==body.revision||snapshot.fingerprint!==body.fingerprint||(versions[0]??0)!==body.latest)
      return [409,{error:'stale_draft'}];
    const review=await reviewState(client,id);
    if(review.required&&review.last?.revision!==snapshot.revision)return [409,{error:'review_required'}];
    const published=await publishLockedCurrent(client,{templateId:id,requestId:receipt});
    await client.query('INSERT INTO perm_publication_boundaries(ppb_template_id,ppb_revision) VALUES ($1,$2) ON CONFLICT DO NOTHING',[id,snapshot.revision]);
    return [201,{version:published.version}];
  });
}
