import {generationJobsRead} from '../jobs/column-projection.js';
import {fontReleasesRead} from '../fonts/column-projections.js';
import {defaultFontPreflightGate,type FontPreflightGate} from '../fonts/preflight-gate.js';
import {checkFontReadiness,resolveFontReadiness} from '../fonts/readiness.js';
import {readReferences,verifyReferences,writeReferences,type ReferenceSet} from '../fonts/retention.js';
import {persistJobFonts} from '../fonts/snapshot.js';
import {createFontHeightAdjustments} from '../fonts/heightProposals.js';
import {randomUUID,createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {validateTemplate,prepareGeneration,composeDocument} from '@flowdoc/core';
import {transaction} from '../db/connection.js';
import {SavedPreview} from './savedPreview.js';
import {previewFingerprint} from './previewFingerprint.js';
import {assembleFreshDraft} from '../templates/assembly.js';
import {advanceTable,lockedTable,splitRowsEnabled,writeTableRows} from '../templates/rowDraft.js';
import {advanceRowChecks,readCheckedRows} from '../templates/rowCheck.js';
import {advanceTree,readTreeRows,rowTreeEnabled} from '../templates/rowTree.js';
import {readEditorResponse,readPreviewRecord,readRecord,writeDraftCurrent,type DraftStamp} from '../templates/storage.js';
import {reconcileDefinition} from './adapter.js';
import {failure,OperationError} from '../errors.js';
import {imageNodes} from '../images/nodes.js';
import {validJobId} from '../jobs/repository.js';
import {reserveJobCapacity,checkJobCapacity} from '../jobs/capacity.js';
import {enqueueWithUploadInTransaction} from '../uploads/claims.js';

const invalid=(path:string,message='Invalid authoring input'):never=>{throw new OperationError('INVALID_DATA',path,message);};
export function object(value:unknown):Record<string,any>{if(!value||typeof value!=='object'||Array.isArray(value))return invalid('request');return value as Record<string,any>;}
export function fields(value:unknown,allowed:string[]){const v=object(value);if(Object.keys(v).some(k=>!allowed.includes(k)))invalid('request','Unknown authoring field');return v;}
function canonical(v:any):string{return Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);}
async function owned(c:PoolClient,principal:string,id:string){const r=await c.query('SELECT t.tpl_doc_key AS doc_key FROM templates t JOIN authoring_templates a ON a.at_template_id=t.tpl_id WHERE t.tpl_id=$1 AND a.at_principal=$2 FOR UPDATE OF t',[id,principal]);if(!r.rows[0])throw new OperationError('TEMPLATE_NOT_FOUND','templateId','Draft not found');return r.rows[0];}
type ValidationProof={digest:string;validUntil:number};
type EditorRead={previous:PreviewReceipt|undefined;proof?:ValidationProof;wire?:boolean;sectionJson?:Buffer[];renderer?:SavedPreview};
// Only the actual renderer can carry this binding into the next request.
// Never cache a definition, a database client or an approval to render.
const prepared=new WeakMap<SavedPreview,{pool:Pool;key:string;revision:number;fingerprint:string;token:string;generation:string}>();
async function view(c:PoolClient,id:string,fullPreview=false,read?:EditorRead){
 const t=(await c.query('SELECT tpl_id AS id,tpl_doc_key AS doc_key,tpl_name AS name FROM templates WHERE tpl_id=$1',[id])).rows[0];
 const current=(await c.query('SELECT tc_revision AS revision FROM template_current WHERE tc_template_id=$1',[id])).rows[0];
 if(!current)return {templateId:id,docKey:t.doc_key,name:t.name,revision:0,state:'empty',definition:null,fingerprint:null};
 const stamp:DraftStamp|undefined=read?{}:undefined;
 if(stamp&&read?.renderer)stamp.renderer=read.renderer;
 const prior=read?.previous;
 const reusable=prior?.revision===current.revision?prior?.proof:undefined;
 const response=read?.wire&&stamp&&reusable&&reusable.validUntil>Date.now()
  ?await readEditorResponse(c,id,stamp,digest=>digest===reusable.digest&&reusable.validUntil>Date.now())
  :undefined;
 const definition=assembleFreshDraft(response?.record??await readRecord(c,id,false,stamp));
 let fingerprint:string|undefined;
 if(fullPreview)fingerprint=await previewFingerprint(definition);
 else if(stamp?.checkedHere)fingerprint=stamp.boundFingerprint;
 else if(response?.sectionJson&&read&&prior&&reusable){
  // The proof was checked against all current rows before deferring the
  // section bodies. Only the HTTP serializer may consume this partial view.
  read.sectionJson=response.sectionJson;
  read.proof=reusable;
  fingerprint=prior.fingerprint;
 }
 else{
  const digest=definition.schemaVersion===2?stamp?.digest:undefined;
  if(read&&digest&&prior&&reusable?.digest===digest&&reusable.validUntil>Date.now()){
   fingerprint=prior.fingerprint;
   read.proof=reusable; // Reopening a draft never renews the validation lifetime.
  }else{
   const checked=validateTemplate(definition);
   if(checked.ok){
    fingerprint=checked.value.fingerprint;
    if(read&&digest)read.proof={digest,validUntil:Date.now()+receiptLifetime};
   }
  }
 }
 if(!fingerprint)throw new OperationError('STORAGE_FAILED','draft','Stored draft failed validation');
 const fontReadiness=await draftFonts(c,id,current.revision,definition,fingerprint);
 if(stamp?.boundFingerprint&&stamp.boundFingerprint!==fingerprint)
  throw new OperationError('STORAGE_FAILED','draft','Changed row binding');
 return {templateId:id,docKey:t.doc_key,name:definition.name,revision:current.revision,state:'ready',definition,fingerprint,fontReadiness,
  ...(stamp?.rowFingerprint?{rowFingerprint:stamp.rowFingerprint}:{})};
}
async function draftFonts(c:PoolClient,id:string,revision:number,definition:{schemaVersion:unknown;styles:unknown},fingerprint:string,rowSave?:{references:ReferenceSet|null}){
 const refs=rowSave?rowSave.references:await readReferences(c,id,revision);
 const fontReadiness=await checkFontReadiness(c,definition,fingerprint,refs,undefined,undefined,{rowSave:!!rowSave});
 if(definition.schemaVersion===2&&(!refs||refs.definitionFingerprint!==fingerprint)){fontReadiness.status='incomplete';fontReadiness.issues=[{code:'FONT_CHECK_UNAVAILABLE',path:'/font',message:'Reference provenance is unavailable',remedy:'Restore the verified reference set',styleIds:[],occurrences:[],samples:[],total:1,truncated:false}];fontReadiness.total=1;}
 return fontReadiness;
}
async function receipt(c:PoolClient,principal:string,operation:string,target:string,input:any,run:()=>Promise<any>){
 if(typeof input.idempotencyKey!=='string'||input.idempotencyKey.length<1||input.idempotencyKey.length>200)invalid('idempotencyKey');
 const digest=createHash('sha256').update(canonical(input)).digest('hex');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([principal,operation,target,input.idempotencyKey])]);
 const old=(await c.query('SELECT ar_digest AS digest,ar_result AS result FROM authoring_receipts WHERE ar_principal=$1 AND ar_operation=$2 AND ar_target=$3 AND ar_request_key=$4',[principal,operation,target,input.idempotencyKey])).rows[0];
 if(old){if(old.digest!==digest)throw new OperationError('IDEMPOTENCY_CONFLICT','idempotencyKey','Key already used for different input');return old.result;}
 const result=await run();await c.query('INSERT INTO authoring_receipts(ar_principal,ar_operation,ar_target,ar_request_key,ar_digest,ar_result) VALUES($1,$2,$3,$4,$5,$6)',[principal,operation,target,input.idempotencyKey,digest,JSON.stringify(result)]);return result;
}
const revision=(expected:unknown,actual:number)=>{if(!Number.isSafeInteger(expected)||Number(expected)<0)invalid('expectedRevision');if(expected!==actual)throw new OperationError('STALE_CURRENT','expectedRevision','Reload draft before saving or previewing');};
const audit=(c:PoolClient,id:string,p:string,r:number,op:string,summary:unknown)=>c.query('INSERT INTO authoring_audit(aa_template_id,aa_principal,aa_revision,aa_operation,aa_summary) VALUES($1,$2,$3,$4,$5)',[id,p,r,op,JSON.stringify(summary)]);
async function writeDraft(c:PoolClient,id:string,principal:string,definition:any,before:any){
 const v=validateTemplate(definition);if(!v.ok)throw new AuthoringIssues(v);
 const previous=before.revision?await readRecord(c,id):undefined;
 await writeDraftCurrent(c,reconcileDefinition(v.value.definition,previous),previous);
 await c.query('UPDATE templates SET tpl_name=$2,tpl_updated_at=now() WHERE tpl_id=$1',[id,v.value.definition.name]);
 const after=await view(c,id);
 const check=after.definition?after.fontReadiness.status:undefined;
 if(check==='ready'||check==='blocked'){
   await c.query('UPDATE template_current SET tc_catalog_check=$2,tc_catalog_checked_revision=$3 WHERE tc_template_id=$1 AND tc_revision=$3',
     [id,check,after.revision]);
 }
 const difference=definitionDiff(before.definition,after.definition);
 await audit(c,id,principal,after.revision,'save',difference);
 return {...after,...difference};
}
export function definitionDiff(before:any,after:any){
 const diff:{path:string;change:string}[]=[];
 const visit=(a:any,b:any,path:string)=>{
  if(diff.length>200||canonical(a??null)===canonical(b??null))return;
  if(Array.isArray(a)&&Array.isArray(b)){
   const keyed=[...a,...b].every(v=>v&&typeof v==='object'&&typeof v.id==='string');
   if(keyed){const left=Object.fromEntries(a.map(v=>[v.id,v])),right=Object.fromEntries(b.map(v=>[v.id,v]));visit(left,right,path);
    if(diff.length<=200&&a.map(v=>v.id).join('\0')!==b.map(v=>v.id).join('\0'))diff.push({path:path+'.$order',change:'changed'});
   }else for(let i=0;i<Math.max(a.length,b.length)&&diff.length<=200;i++)visit(a[i],b[i],path+'.'+i);
  }else if(a&&b&&typeof a==='object'&&typeof b==='object'&&!Array.isArray(a)&&!Array.isArray(b)){
   for(const k of new Set([...Object.keys(a),...Object.keys(b)])){visit(a[k],b[k],path?path+'.'+k:k);if(diff.length>200)break;}
  }else diff.push({path,change:a===undefined?'added':b===undefined?'removed':'changed'});
 };
 visit(before,after,'');return {diff:diff.slice(0,200),diffLimit:200,diffTruncated:diff.length>200};
}

// Only literal text runs in the first body table may be changed by a
// windowed client. Keep the original definition intact for audit and diff.
export function applyTableText(def:any,edits:unknown,positions?:Set<number>){
 const section=def?.sections?.[0],fragment=section?.source?.fragment;
 const table=fragment?.nodes[fragment.rootIds[0]];
 if(table?.type!=='table'||!Array.isArray(edits)||!edits.length||edits.length>2048)invalid('edits');
 const nodes={...fragment.nodes};
 const targets=new Map<string,number>();
 for(const [pos,row] of table.rowIds.entries()){
  for(const cell of nodes[row].cellIds){
   for(const id of nodes[cell].childIds)targets.set(id,pos);
  }
 }
 const changed=new Set<string>();
 for(const item of edits as unknown[]){
  const {nodeId,part,before,text}=fields(item,['nodeId','part','before','text']);
  if(!targets.has(nodeId)||typeof part!=='string'||typeof before!=='string'||typeof text!=='string'||!text.trim())invalid('edits');
  const node=nodes[nodeId],key=JSON.stringify([nodeId,part]);
  if(node.type!=='text-block'||changed.has(key))invalid('edits');
  const children=node.children.slice();
  const index=children.findIndex((run:any,i:number)=>'inline:'+(run.id??i)===part);
  if(children[index]?.type!=='text'||children[index].text!==before)invalid('edits');
  changed.add(key);
  positions?.add(targets.get(nodeId)!);
  children[index]={...children[index],text};
  nodes[nodeId]={...node,children};
 }
 const updated={...section,source:{...section.source,fragment:{...fragment,nodes}}};
 return {...def,sections:[updated,...def.sections.slice(1)]};
}
async function createIdentity(c:PoolClient, principal:string, name:string, docKey:string){
  // Workspace-scoped databases require the authenticated authoring context on insert.
  await c.query("SELECT set_config('flowdoc.authoring_principal',$1,true)",[principal]);
  const workspaceKey=principal.startsWith('personal:')?principal:principal.startsWith('company:')?principal.split(':',2)[1]:undefined;
  const workspace=workspaceKey?await c.query<{id:string}>('SELECT ws_id AS id FROM workspaces WHERE ws_legacy_workspace_key=$1',[workspaceKey]):null;
  if(workspaceKey&&!workspace?.rowCount)throw new OperationError('ACCESS_DENIED','workspace','Workspace unavailable');
  const id=randomUUID();const created=await c.query('INSERT INTO templates(tpl_id,tpl_doc_key,tpl_name,tpl_workspace_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING tpl_id AS id',[id,docKey,name,workspace?.rows[0]?.id??null]);
    if(!created.rowCount)throw new OperationError('TEMPLATE_IDENTITY_CONFLICT','docKey','Document key already exists');
    await c.query('INSERT INTO authoring_templates(at_template_id,at_principal) VALUES($1,$2)',[id,principal]);await audit(c,id,principal,0,'create',{});
  return id;
}
export async function createInitialInTransaction(c:PoolClient,principal:string,raw:unknown){
   const input=fields(raw,['definition','expectedRevision','idempotencyKey']);
   revision(input.expectedRevision,0);
   return receipt(c,principal,'create-initial','',input,async()=>{
    const def=object(input.definition);
    if(typeof def.docKey!=='string'||!/^editor-draft-[a-z0-9-]{1,42}$/.test(def.docKey)||
       typeof def.name!=='string'||!def.name.trim()||def.name.length>128||def.nodeModelVersion!==20||def.version!==1)invalid('definition');
    const key=def.docKey+'-'+createHash('sha256').update(principal).digest('hex').slice(0,24);
    const id=await createIdentity(c,principal,def.name,key);
    if(!Array.isArray(def.sections)||def.sections.some((section:any)=>section?.origin!==undefined))invalid('origin');
    return writeDraft(c,id,principal,{...def,templateId:id,docKey:key},await view(c,id));
   });
}
export async function copyPublishedDraftInTransaction(c:PoolClient,principal:string,source:unknown,fingerprint:string){
  const published=validateTemplate(source);
  if(!published.ok||published.value.fingerprint!==fingerprint)
    throw new OperationError('STORAGE_FAILED','template','Published template failed validation');
  const definition=published.value.definition;
  const key='editor-draft-embed-'+randomUUID();
  const id=await createIdentity(c,principal,definition.name,key);
  const examples=definition.examples?.map(example=>({...example,
    request:{...(example.request as Record<string,unknown>),docKey:key,version:1}}));
  const fork={...definition,templateId:id,docKey:key,version:1,...(examples?{examples}:{})};
  const draft=await writeDraft(c,id,principal,fork,await view(c,id));
  return draft.templateId as string;
}

// A successful Editor read proves that Core checked this revision. Keep only
// short-lived scalar receipts. Never retain a definition, connection or grant.
const receiptLifetime=300_000;
type PreviewReceipt={revision:number;fingerprint:string;expires:number;proof:ValidationProof|undefined};
const previewReads=new WeakMap<Pool,Map<string,PreviewReceipt>>();
function rememberPreview(pool:Pool,key:string,draft:Awaited<ReturnType<typeof view>>,read:EditorRead){
 if(draft.definition?.schemaVersion!==2||!draft.fingerprint||draft.fontReadiness?.status!=='ready'){
  forgetRead(pool,key,read);
  return;
 }
 let reads=previewReads.get(pool);
 if(!reads){reads=new Map();previewReads.set(pool,reads);}
 reads.delete(key);
 if(reads.size>=128)reads.delete(reads.keys().next().value!);
 reads.set(key,{revision:draft.revision,fingerprint:draft.fingerprint,expires:Date.now()+receiptLifetime,proof:read.proof});
}
function forgetRead(pool:Pool,key:string,read:EditorRead){
 const reads=previewReads.get(pool);
 if(reads&&reads.get(key)===read.previous)reads.delete(key);
}

// Only the captured, digest-matched JSONB object interiors are verbatim.
// Encode every reconstructed field normally, without marker substitution.
function editorJson(draft:Awaited<ReturnType<typeof view>>,bodies:Buffer[]){
 const {definition,...value}=draft;
 if(!definition||definition.sections.length!==bodies.length)throw new Error('Invalid draft response');
 const {sections,...root}=definition;
 const parts:Buffer[]=[Buffer.from('{"ok":true,"value":'+JSON.stringify(value).slice(0,-1)+
  ',"definition":'+JSON.stringify(root).slice(0,-1)+',"sections":[')];
 sections.forEach((section,i)=>{
  if(i)parts.push(Buffer.from(','));
  const body=bodies[i]!,fields=JSON.stringify(section);
  if(body.length===2)parts.push(Buffer.from(fields));
  else parts.push(body.subarray(0,-1),Buffer.from(','+fields.slice(1)));
 });
 parts.push(Buffer.from(']}},"warnings":[]}'));
 return Buffer.concat(parts);
}

export function createAuthoring(pool:Pool,principal:string,options:{maxOutstanding:number;imagesEnabled:boolean;preflight?:FontPreflightGate}, draftAccess?: (c:PoolClient,id:string,action:"view"|"edit")=>Promise<{doc_key:string}>){
 const safe=async(fn:()=>Promise<any>)=>{try{return {ok:true as const,value:await fn(),warnings:[]};}catch(e){return e instanceof AuthoringIssues?e.result:failure(e);}};
 const authorizeRead=async(c:PoolClient,id:string)=>draftAccess?draftAccess(c,id,'view'):owned(c,principal,id);
 const readKey=(id:string)=>createHash('sha256').update(JSON.stringify([principal,id])).digest('hex');
 const getDraft=async(id:string,fullPreview:boolean,wire:boolean,renderer?:SavedPreview)=>{
  const key=readKey(id);
  const read:EditorRead|undefined=fullPreview?undefined:{previous:previewReads.get(pool)?.get(key),wire};
  if(read&&renderer)read.renderer=renderer;
  try{
   const draft=await transaction(pool,async c=>{
    await authorizeRead(c,id);
    const result=await view(c,id,fullPreview,read);
    if(renderer?.waiting&&result.fingerprint&&result.rowFingerprint){
     const {revision,fingerprint,rowFingerprint:token}=result;
     const {generation}=await lockedTable(c,id,principal,revision,token);
     if(generation)prepared.set(renderer,{pool,key,revision,fingerprint,token,generation});
    }
    return result;
   });
   const result=read?.sectionJson?{ok:true as const,serialized:editorJson(draft,read.sectionJson)}:{ok:true as const,value:draft,warnings:[]};
   if(read)rememberPreview(pool,key,draft,read);
   return result;
  }catch(e){
   if(read)forgetRead(pool,key,read);
   return e instanceof AuthoringIssues?e.result:failure(e);
  }
 };
 return {
  ...createFontHeightAdjustments(pool,principal,{owned,view,receipt,write:writeDraft}),
  create:(raw:unknown)=>safe(()=>transaction(pool,async c=>{
   const input=fields(raw,['name','docKey','idempotencyKey']);
   if(typeof input.name!=='string'||!input.name.trim()||input.name.length>200||typeof input.docKey!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(input.docKey))invalid('name/docKey');
   return receipt(c,principal,'create','',input,async()=>{
    const id=await createIdentity(c,principal, input.name,input.docKey);return view(c,id);
   });
  })),
  createInitial:(raw:unknown)=>safe(()=>transaction(pool,c=>createInitialInTransaction(c,principal,raw))),
  // The session owns the validated draft. Give the route only the metadata
  // needed to verify the revision and resolve fonts before approving layout.
  savedPreview:(id:string,session:SavedPreview)=>safe(()=>transaction(pool,async c=>{
   await authorizeRead(c,id);
   const current=(await c.query('SELECT tc_revision AS revision FROM template_current WHERE tc_template_id=$1',[id])).rows[0];
   if(!current)return {state:'empty',revision:0,fingerprint:null,definition:null};
   const staged=prepared.get(session);
   if(staged){
    prepared.delete(session);
    if(draftAccess||staged.pool!==pool||staged.key!==readKey(id)||current.revision!==staged.revision)
     throw new OperationError('STALE_CURRENT','draft','Preview source changed');
    // Recheck the live source stamp, including same-revision repairs. Row
    // writes also invalidate/update the locked head, even on an edit-back.
    const {revision,fingerprint,token}=staged;
    const {generation}=await lockedTable(c,id,principal,revision,token);
    if(generation!==staged.generation)throw new OperationError('STALE_CURRENT','draft','Preview source changed');
    const {rows:[fontSource]}=await c.query(`SELECT tc_payload->'schemaVersion' AS "schemaVersion",tc_payload->'styles' AS styles
     FROM template_current WHERE tc_template_id=$1 AND tc_revision=$2`,[id,revision]);
    if(!fontSource)throw new OperationError('STALE_CURRENT','draft','Preview source changed');
    const readiness=await draftFonts(c,id,revision,fontSource,fingerprint);
    return {state:'ready',revision,fingerprint,fontSource,fontReadiness:readiness};
   }
   const {revision,fontSource,checked}=SavedPreview.start(session,await readPreviewRecord(c,id));
   const fingerprint=await checked;
   if(!fingerprint||revision!==current.revision)throw new OperationError('STORAGE_FAILED','draft','Stored draft failed validation');
   const fontReadiness=await draftFonts(c,id,revision,fontSource,fingerprint);
   return {state:'ready',revision,fingerprint,fontSource,fontReadiness};
  })),
  get:(id:string,fullPreview=false)=>getDraft(id,fullPreview,false),
  getEditorResponse:(id:string,renderer?:SavedPreview)=>getDraft(id,false,true,draftAccess?undefined:renderer),
  saveTableText:(id:string,raw:unknown,acknowledgeRows=false)=>safe(()=>transaction(pool,async c=>{
   if(draftAccess)invalid('edits');
   const input=fields(raw,['edits','fingerprint','expectedRevision','idempotencyKey']);
   await owned(c,principal,id);
   const compact=acknowledgeRows&&splitRowsEnabled();
   return receipt(c,principal,compact?'save-table-text':'save',id,input,async()=>{
    const locked=compact?await lockedTable(c,id,principal,input.expectedRevision,input.fingerprint):undefined;
    const tree=locked?.tree?await readTreeRows(c,id,locked,input.edits,locked.tree):undefined;
    const projection=locked&&!rowTreeEnabled()?await readCheckedRows(c,id,locked,input.edits):undefined;
    const scope=tree??projection;
    const before=scope&&locked?
     {...locked.header,definition:scope.definition}:await view(c,id);
    revision(input.expectedRevision,before.revision);
    if(!before.definition||!before.fingerprint||before.fingerprint!==input.fingerprint)
     throw new OperationError('STALE_CURRENT','fingerprint','Reload the draft before saving');
    const positions=new Set<number>();
    const definition=applyTableText(before.definition,tree?.changes??input.edits,positions);
    if(!locked)return writeDraft(c,id,principal,definition,before);
    const refRevision=tree?.state.base??before.revision,refFingerprint=tree?.state.baseFingerprint??before.fingerprint;
    const previous=await readReferences(c,id,refRevision);
    verifyReferences(before.definition,refFingerprint,previous);
    const checked=validateTemplate(definition);
    if(!checked.ok)throw new AuthoringIssues(checked);
    const validated=checked.value.definition;
    const fingerprint=tree?await advanceTree(c,tree,validated):
     projection?await advanceRowChecks(c,projection,validated,before.fingerprint):checked.value.fingerprint;
    const head=await c.query('UPDATE template_current SET tc_revision=tc_revision+1,tc_updated_at=now() WHERE tc_template_id=$1 AND tc_revision=$2 RETURNING tc_revision AS revision',
     [id,before.revision]);
    if(head.rowCount!==1)throw new OperationError('STALE_CURRENT','expectedRevision','Reload draft before saving');
    const next=head.rows[0].revision;
    await writeTableRows(c,id,validated,positions,locked.total,scope?.positions);
    if(!tree)await writeReferences(c,validated,fingerprint,next,previous);
    // Only the row tree retains the verified base revision's font references.
    const ready=await draftFonts(c,id,tree?refRevision:next,validated,tree?refFingerprint:fingerprint,tree?{references:previous}:undefined);
    await c.query('UPDATE templates SET tpl_updated_at=now() WHERE tpl_id=$1',[id]);
    if(ready.status==='ready'||ready.status==='blocked')
     await c.query('UPDATE template_current SET tc_catalog_check=$2,tc_catalog_checked_revision=$3 WHERE tc_template_id=$1 AND tc_revision=$3',[id,ready.status,next]);
    await advanceTable(c,id,principal,next,fingerprint);
    const diff=input.edits.slice(0,200).map((edit:any)=>({
     path:['sections',validated.sections[0]!.id,'source.fragment.nodes',edit.nodeId,'children',edit.part.slice(7),'text'].join('.'),change:'changed'
    }));
    await audit(c,id,principal,next,'save',{diff,diffLimit:200,diffTruncated:input.edits.length>200});
    return {tableSaved:true,templateId:id,revision:next,fingerprint,changedRows:positions.size};
   });
  })),
  // Metadata only. A miss lets the caller run the ordinary authorized get().
  // Recheck access before reading even a style. Saves bump tc_revision and
  // write the matching reference set in the same transaction.
  previewHead:(id:string)=>safe(async()=>{
   const receipt=previewReads.get(pool)?.get(readKey(id));
   if(!receipt||receipt.expires<=Date.now())return null;
   return transaction(pool,async c=>{
    await authorizeRead(c,id);
    const {rows:[row]}=await c.query(`SELECT tc_payload->'styles' AS styles
     FROM template_current
     WHERE tc_template_id=$1 AND tc_revision=$2 AND tc_payload->>'templateId'=$1::uuid::text
       AND tc_payload->'schemaVersion'='2'::jsonb`,[id,receipt.revision]);
    if(!row?.styles||typeof row.styles!=='object'||Array.isArray(row.styles)||!Object.keys(row.styles).length)return null;
    return {revision:receipt.revision,fingerprint:receipt.fingerprint,fontSource:{schemaVersion:2,styles:row.styles}};
   });
  }),
  save:(id:string,raw:unknown)=>safe(()=>transaction(pool,async c=>{
   const input=fields(raw,['definition','expectedRevision','idempotencyKey']);const identity=draftAccess?await draftAccess(c,id,"edit"):await owned(c,principal,id);
   return receipt(c,principal,'save',id,input,async()=>{
    const before=await view(c,id);revision(input.expectedRevision,before.revision);
    const v=validateTemplate(input.definition);if(!v.ok)throw new AuthoringIssues(v);
    if(v.value.definition.nodeModelVersion!==20)invalid('nodeModelVersion');
    if(before.definition&&before.definition.nodeModelVersion!==v.value.definition.nodeModelVersion)throw new OperationError('VERSION_MISMATCH','nodeModelVersion','Model changes require explicit conversion into a new draft');
    {
     for(const section of v.value.definition.sections){const prior=before.definition?.sections.find((p:any)=>p.id===section.id);if(canonical(("origin" in section?section.origin:null)??null)!==canonical((prior&&"origin" in prior?prior.origin:null)??null))invalid('origin','Origin metadata is server owned');}
    }
    if(v.value.definition.templateId!==id||v.value.definition.docKey!==identity.doc_key||v.value.definition.version!==1)invalid('definition','Identity must match the created draft; draft definition version is 1');
    return writeDraft(c,id,principal,v.value.definition,before);
   });
  })),
  fontReadiness:(id:string,raw:unknown,signal?:AbortSignal)=>safe(()=>(options.preflight??defaultFontPreflightGate).admit(signal,options.maxOutstanding,()=>transaction(pool,async c=>{
   const input=fields(raw,['expectedRevision','sampleRequest']);await owned(c,principal,id);const draft=await view(c,id);revision(input.expectedRevision,draft.revision);
   if(!draft.definition)throw new OperationError('DRAFT_EMPTY','draft','Save a definition before checking fonts');
   const v=validateTemplate(draft.definition);if(!v.ok)throw new AuthoringIssues(v);const refs=await readReferences(c,id,draft.revision);verifyReferences(draft.definition,draft.fingerprint!,refs);
   let actual;
   if(input.sampleRequest!==undefined){const request=object(input.sampleRequest),{uploadId,...coreInput}=request;const p=prepareGeneration(v.value,coreInput);if(!p.ok)throw new AuthoringIssues(p);const d=composeDocument(v.value,p.value);if(!d.ok)throw new AuthoringIssues(d);actual={document:d.value,input:request};}
   return {templateId:id,revision:draft.revision,fontReadiness:await checkFontReadiness(c,draft.definition,draft.fingerprint!,refs,actual,undefined,{preflight:options.preflight,signal})};
  }))),
  validate:async(raw:unknown,signal?:AbortSignal)=>{const warnings:import('@flowdoc/core').Issue[]=[];const result=await safe(()=>(options.preflight??defaultFontPreflightGate).admit(signal,options.maxOutstanding,()=>transaction(pool,async c=>{
   const input=fields(raw,['definition','sampleRequest']),v=validateTemplate(input.definition);if(!v.ok)throw new AuthoringIssues(v);if(v.value.definition.nodeModelVersion!==20)invalid('nodeModelVersion');
   let refs=null;
   const owner=(await c.query('SELECT 1 FROM authoring_templates WHERE at_template_id=$1 AND at_principal=$2',[v.value.definition.templateId,principal])).rowCount;
   if(owner){const saved=await view(c,v.value.definition.templateId);refs=await readReferences(c,saved.templateId,saved.revision);if(saved.definition)verifyReferences(saved.definition,saved.fingerprint!,refs);if(refs)refs={...refs,definitionFingerprint:v.value.fingerprint};}
   if(input.sampleRequest!==undefined){const p=prepareGeneration(v.value,input.sampleRequest);if(!p.ok)throw new AuthoringIssues(p);const d=composeDocument(v.value,p.value);if(!d.ok)throw new AuthoringIssues(d);warnings.push(...p.warnings,...d.warnings);return {fingerprint:v.value.fingerprint,composed:true,fontReadiness:await checkFontReadiness(c,v.value.definition,v.value.fingerprint,refs,{document:d.value,input:input.sampleRequest},undefined,{preflight:options.preflight,signal})};}
   return {fingerprint:v.value.fingerprint,composed:false,fontReadiness:await checkFontReadiness(c,v.value.definition,v.value.fingerprint,refs)};
  })));return result.ok?{...result,warnings}:result;},
  preview:(id:string,raw:unknown,signal?:AbortSignal)=>safe(()=>(options.preflight??defaultFontPreflightGate).admit(signal,options.maxOutstanding,()=>transaction(pool,async c=>{
   const input=fields(raw,['expectedRevision','sampleRequest','idempotencyKey']);await owned(c,principal,id);
   return receipt(c,principal,'preview',id,input,async()=>{
    const draft=await view(c,id);revision(input.expectedRevision,draft.revision);if(!draft.definition)throw new OperationError('DRAFT_EMPTY','draft','Save a complete definition before preview');
    const v=validateTemplate(draft.definition);if(!v.ok)throw new AuthoringIssues(v);
    const request=object(input.sampleRequest),{uploadId,...coreInput}=request;
    const p=prepareGeneration(v.value,coreInput);if(!p.ok)throw new AuthoringIssues(p);const d=composeDocument(v.value,p.value);if(!d.ok)throw new AuthoringIssues(d);
    await checkJobCapacity(c,options.maxOutstanding);
    const retained=await readReferences(c,id,draft.revision);verifyReferences(draft.definition,draft.fingerprint!,retained);
    const releaseIds=[...new Set(Object.values(draft.definition.styles).flatMap((s:any)=>s.font?.kind==='library'?[s.font.releaseId]:[]))].sort();
    if(releaseIds.length)await c.query(`SELECT id FROM ${fontReleasesRead} AS font_releases WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`,[releaseIds]);
    const fonts=await resolveFontReadiness(c,draft.definition,draft.fingerprint!,retained,{document:d.value,input:request},undefined,{preflight:options.preflight,signal});
    if(!fonts.snapshot)throw new AuthoringIssues({ok:false,issues:fonts.readiness.issues,warnings:[]});
    const refs=imageNodes(d.value).map(n=>n.props.resourceId).filter(Boolean);
    const pin={templateId:id,revision:draft.revision,definition:draft.definition,fingerprint:draft.fingerprint!};let jobId:string;
    if(refs.length||uploadId!==undefined){
     if(!options.imagesEnabled)throw new OperationError('IMAGE_JOBS_UNAVAILABLE','images','Image preparation unavailable');
     if(typeof uploadId!=='string')invalid('uploadId','A fresh finalized upload is required');
     if(!validJobId(uploadId)||(await c.query('SELECT 1 FROM upload_sessions WHERE us_id=$1 AND us_authoring_principal=$2',[uploadId,principal])).rowCount!==1)throw new OperationError('UPLOAD_NOT_FOUND','uploadId','Authoring upload not found');
     jobId=(await enqueueWithUploadInTransaction(c,{uploadId,versionId:null,originalInput:request,preparedInput:p.value,resourceIds:refs,preview:pin},Date.now(),options.maxOutstanding)).jobId;
    }else{
     await reserveJobCapacity(c,options.maxOutstanding);
     jobId=(await c.query("INSERT INTO generation_jobs(gj_id,gj_template_version_id,gj_original_input,gj_prepared_input,gj_warnings_json,gj_skipped_indices,gj_preview_template_id,gj_preview_revision,gj_preview_definition,gj_preview_fingerprint) VALUES(uuidv7(),NULL,$1,$2,$3,$4,$5,$6,$7,$8) RETURNING gj_id AS id",[JSON.stringify(request),JSON.stringify(p.value),JSON.stringify(p.warnings),JSON.stringify(p.value.skippedContentIndices),id,draft.revision,JSON.stringify(draft.definition),draft.fingerprint])).rows[0].id;
    }
    await persistJobFonts(c,jobId,fonts.snapshot);
    await audit(c,id,principal,draft.revision,'preview',{jobId,fingerprint:draft.fingerprint});return {jobId,templateId:id,revision:draft.revision,fingerprint:draft.fingerprint,status:'queued',warnings:p.warnings};
   });
  }))),
  async previewOwner(jobId:string){if(!validJobId(jobId))return null;const r=await pool.query(`SELECT j.preview_template_id,j.preview_revision,j.preview_fingerprint FROM ${generationJobsRead} j JOIN authoring_templates a ON a.at_template_id=j.preview_template_id WHERE j.id=$1 AND a.at_principal=$2`,[jobId,principal]);return r.rows[0]??null;}
 };
}
class AuthoringIssues extends OperationError {constructor(public result:any){super(result.issues[0]?.code??'INVALID_DATA',result.issues[0]?.path??'request',result.issues[0]?.message??'Invalid authoring input');}}
