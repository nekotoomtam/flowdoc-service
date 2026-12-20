import {readReferences,writeReferences,verifyReferences,type ReferenceSet} from '../fonts/retention.js';
import {isDeepStrictEqual} from 'node:util';
import {types,type PoolClient} from 'pg';
import {createHash} from 'node:crypto';
import {validateTemplate} from '@flowdoc/core';
import {assemble,decompose,checkRecord,schemaScope} from './assembly.js';
import type {CurrentRecord,Json,PreviewRecord} from './assembly.js';
import {OperationError} from '../errors.js';
import {restoreRowSection,splitRowsEnabled} from './rowDraft.js';
import {resolveTree,rowTreeEnabled} from './rowTree.js';
import type {SavedPreview} from '../authoring/savedPreview.js';
export type DraftStamp={digest?:string;rowFingerprint?:string;boundFingerprint?:string;checkedHere?:boolean;renderer?:SavedPreview};
export async function freshRecord(c:PoolClient,t:any):Promise<CurrentRecord>{
 let count=1;const probe=decompose(t,()=>String(count++));
 const ids=(await c.query<{id:string}>('SELECT uuidv7() AS id FROM generate_series(1,$1)',[(probe.sections?.length??0)+probe.formats.length+probe.schemas.length+probe.variables.length])).rows;let i=0;
 return decompose(t,()=>ids[i++]!.id);
}
export async function readRecord(c:PoolClient,id:string,version=false,stamp?:DraftStamp):Promise<CurrentRecord>{
 const record=await readRows(c,id,version,stamp,false);
 checkRecord(record);
 return record;
}

// This record must go straight to the bundled renderer for assembly and
// validation. It is neither a validated template nor an Editor read receipt.
export function readPreviewRecord(c:PoolClient,id:string):Promise<PreviewRecord>{
 return readRows(c,id,false,undefined,true);
}

// A wrapper distinguishes text captured from the JSONB decoder from a
// payload which happens to be a string. Never return these to object readers.
class EncodedSection {
 constructor(readonly bytes:Buffer){}
}

// Only a verified Editor response can consume a section as wire text.
// A miss must decode the same rows, without querying a second snapshot.
export async function readEditorResponse(c:PoolClient,id:string,stamp:{digest?:string},matches:(digest:string)=>boolean){
 const record:CurrentRecord=await readRows(c,id,false,stamp,false,true);
 const sections=record.sections!;
 const bodies=sections.map(s=>s.payload);
 if(stamp.digest&&matches(stamp.digest)&&
    !record.schemas.some(s=>s.scope==='header'||s.scope==='footer')&&
    bodies.every((p):p is EncodedSection=>p instanceof EncodedSection&&p.bytes[0]===0x7b&&p.bytes.at(-1)===0x7d)){
  // SQL and assembly both order by position. Rebuild keys, labels and
  // schemas normally. Band schemas require the full nested objects.
  for(const s of sections)s.payload={};
  checkRecord(record);
  return {record,sectionJson:bodies.map(p=>p.bytes)};
 }
 for(const s of sections)if(s.payload instanceof EncodedSection)s.payload=JSON.parse(s.payload.bytes.toString('utf8'));
 checkRecord(record);
 return {record,sectionJson:undefined};
}

// Only Editor reads request a digest. Capture JSONB text during the regular
// query instead of serializing a second graph. Bind payloads to the ordered
// scalar columns and row groups, including schemas that have no JSONB column.
async function readRows(c:PoolClient,id:string,version:boolean,stamp:DraftStamp|undefined,preview:boolean,deferSections=false){
 let hash=stamp&&!version?createHash('sha256'):undefined;
 if(stamp)delete stamp.digest;
 async function query(text:string,values:string[],defer=false){
  if(!hash)return c.query(text,values);
  let captured=0;
  const result=await c.query({text,values,types:{
   getTypeParser(oid,format){
    const parse=c.getTypeParser(oid,format);
    if(oid!==types.builtins.JSONB||format!=='text')return parse;
    return (raw:string)=>{
     // NUL cannot occur literally in JSON text. Keep field boundaries unambiguous.
     // Encode once for the digest and the response. The bytes belong only
     // to this request, never to the receipt kept across reads.
     const section=defer?new EncodedSection(Buffer.from(raw,'utf8')):undefined;
     hash?.update('j').update(section?.bytes??raw).update('\0');
     captured++;
     return section??parse(raw);
    };
   }
  }});
  hash.update('m');
  let expected=0;
  for(const row of result.rows){
   const {payload,...columns}=row;
   if(Object.hasOwn(row,'payload'))expected++;
   hash.update(JSON.stringify(columns)).update('\0');
  }
  hash.update('end\0');
  if(captured!==expected)hash=undefined; // Missing raw values force a full validation.
  return result;
 }
 const head=await query(version?'SELECT ts_payload AS payload,0 AS revision FROM template_snapshots WHERE ts_version_id=$1':'SELECT tc_payload AS payload,tc_revision AS revision FROM template_current WHERE tc_template_id=$1',[id]);
 if(!head.rows.length)throw new OperationError('TEMPLATE_NOT_FOUND','template','Current or snapshot not found');
 const formats=(await query(version?'SELECT fmv_id AS id,fmv_section_version_id AS "sectionId",fmv_key AS key,fmv_position AS position,fmv_payload AS payload,fmv_owner_area_variable_version_id AS "ownerAreaVariableId",fmv_source_definition_id AS "sourceDefinitionId" FROM format_versions WHERE fmv_template_version_id=$1 ORDER BY fmv_position,fmv_id':'SELECT fm_id AS id,fm_section_id AS "sectionId",fm_key AS key,fm_position AS position,fm_payload AS payload,fm_owner_area_variable_id AS "ownerAreaVariableId",fm_source_definition_id AS "sourceDefinitionId" FROM formats WHERE fm_template_id=$1 ORDER BY fm_position,fm_id',[id])).rows;
 const schemas=(await query(version?'SELECT vsv_id AS id,vsv_section_version_id AS "sectionId",vsv_scope AS scope,vsv_format_version_id AS "formatId" FROM variable_schema_versions WHERE vsv_template_version_id=$1 ORDER BY vsv_id':'SELECT vs_id AS id,vs_section_id AS "sectionId",vs_scope AS scope,vs_format_id AS "formatId" FROM variable_schemas WHERE vs_template_id=$1 ORDER BY vs_id',[id])).rows;
 const variables=(await query(version?'SELECT v.vv_id AS id,v.vv_schema_version_id AS "schemaId",v.vv_parent_version_id AS "parentId",v.vv_key AS key,v.vv_type_id AS "typeId",v.vv_position AS position,v.vv_payload AS payload FROM variable_versions v JOIN variable_schema_versions s ON s.vsv_id=v.vv_schema_version_id WHERE s.vsv_template_version_id=$1 ORDER BY v.vv_position,v.vv_id':'SELECT v.var_id AS id,v.var_schema_id AS "schemaId",v.var_parent_id AS "parentId",v.var_key AS key,v.var_type_id AS "typeId",v.var_position AS position,v.var_payload AS payload FROM variables v JOIN variable_schemas s ON s.vs_id=v.var_schema_id WHERE s.vs_template_id=$1 ORDER BY v.var_position,v.var_id',[id])).rows;
 const split=!version&&splitRowsEnabled()?(await c.query(
  rowTreeEnabled()?"SELECT section_id,total,tree,header->>'fingerprint' AS token,stamp FROM trial_row_heads WHERE template=$1 AND ready FOR UPDATE":
  'SELECT section_id,total FROM trial_row_heads WHERE template=$1 AND ready FOR SHARE',[id])).rows[0]:undefined;
 // A digest of a skeleton alone must never authorize a deferred response.
 if(split)hash=undefined;
 if(split?.tree&&stamp?.renderer&&!await readReferences(c,id,head.rows[0].revision)){
  // Only the explicit Editor to Preview transition gets a head start. The
  // row count is a memory sizing hint, never an identity or validation.
  stamp.renderer.warm(split.total>=1000);
 }
 const body=preview?'sec_payload::text AS "payloadText"':'sec_payload AS payload';
 const sections=(await query(version?'SELECT sv_id AS id,sv_source_definition_id AS "sourceDefinitionId",sv_key AS key,sv_label AS label,sv_position AS position,sv_payload AS payload FROM section_versions WHERE sv_template_version_id=$1 ORDER BY sv_position,sv_id':`SELECT sec_id AS id,sec_source_definition_id AS "sourceDefinitionId",sec_key AS key,sec_label AS label,sec_position AS position,${body} FROM sections WHERE sec_template_id=$1 ORDER BY sec_position,sec_id`,[id],deferSections)).rows.map(({label,...s}:any)=>({...s,...(label===null?{}:{label})}));
 if(split){
  const section=sections.find(s=>s.id===split.section_id);
  if(!section)throw new OperationError('STORAGE_FAILED','draft','Missing table section');
  const payload=preview?JSON.parse(section.payloadText):section.payload;
  await restoreRowSection(c,id,payload,split.total);
  if(preview){
   section.payloadText=JSON.stringify(payload);
   if(split.tree)section.payload=payload;
  }
 }
 const record={sections,templateId:head.rows[0].payload.templateId,revision:head.rows[0].revision,payload:head.rows[0].payload,formats,schemas,variables};
 if(split?.tree){
  if(split.tree.token!==split.token||!Array.isArray(split.stamp))
   throw new OperationError('STORAGE_FAILED','draft','Invalidated row fingerprint');
  const canonical=await resolveTree(c,record,split.tree,stamp?.renderer);
  if(preview)delete sections[0].payload;
  if(stamp){stamp.rowFingerprint=split.tree.token;stamp.boundFingerprint=canonical.fingerprint;stamp.checkedHere=canonical.checked;}
 }
 if(stamp&&hash)stamp.digest=hash.digest('hex');
 return record;
}
export async function writeCurrent(c:PoolClient,r:CurrentRecord,inherited:ReferenceSet|null=null,additionalInherited:ReferenceSet[]=[]):Promise<void>{
 checkRecord(r);
 const prior=(await c.query('SELECT tc_revision AS revision FROM template_current WHERE tc_template_id=$1',[r.templateId])).rows[0];
 const oldRecord=prior?await readRecord(c,r.templateId):undefined;
 const previous=prior?await readReferences(c,r.templateId,prior.revision):inherited;
 if(oldRecord){const old=validateTemplate(assemble(oldRecord,1));if(!old.ok)throw new OperationError('STORAGE_FAILED','draft','Stored draft failed validation');verifyReferences(old.value.definition,old.value.fingerprint,previous);}
 // Retain original creation times when replacing an ID-bearing current graph.
 const times=new Map<string,Date>();for(const row of (await c.query('SELECT sec_id AS id,sec_created_at AS created_at FROM sections WHERE sec_template_id=$1 UNION ALL SELECT fm_id AS id,fm_created_at AS created_at FROM formats WHERE fm_template_id=$1 UNION ALL SELECT vs_id AS id,vs_created_at AS created_at FROM variable_schemas WHERE vs_template_id=$1 UNION ALL SELECT v.var_id AS id,v.var_created_at AS created_at FROM variables v JOIN variable_schemas s ON s.vs_id=v.var_schema_id WHERE s.vs_template_id=$1',[r.templateId])).rows)times.set(row.id,row.created_at);
 await c.query('INSERT INTO template_current(tc_template_id,tc_payload) VALUES($1,$2) ON CONFLICT(tc_template_id) DO UPDATE SET tc_payload=$2,tc_revision=template_current.tc_revision+1,tc_updated_at=now()',[r.templateId,JSON.stringify(r.payload)]);
 await c.query('DELETE FROM formats WHERE fm_template_id=$1',[r.templateId]);await c.query('DELETE FROM variable_schemas WHERE vs_template_id=$1',[r.templateId]);await c.query('DELETE FROM sections WHERE sec_template_id=$1',[r.templateId]);
 for(const s of r.sections??[])await c.query('INSERT INTO sections(sec_id,sec_template_id,sec_source_definition_id,sec_key,sec_label,sec_position,sec_payload,sec_created_at) VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8,now()))',[s.id,r.templateId,s.sourceDefinitionId,s.key,s.label??null,s.position,JSON.stringify(s.payload),times.get(s.id)??null]);
 for(const f of r.formats)await c.query('INSERT INTO formats(fm_id,fm_template_id,fm_key,fm_position,fm_payload,fm_created_at,fm_owner_area_variable_id,fm_source_definition_id,fm_section_id) VALUES($1,$2,$3,$4,$5,COALESCE($6,now()),$7,$8,$9)',[f.id,r.templateId,f.key,f.position,JSON.stringify(f.payload),times.get(f.id)??null,f.ownerAreaVariableId??null,f.sourceDefinitionId??null,f.sectionId??null]);
 for(const s of r.schemas)await c.query('INSERT INTO variable_schemas(vs_id,vs_template_id,vs_format_id,vs_created_at,vs_scope,vs_section_id) VALUES($1,$2,$3,COALESCE($4,now()),$5,$6)',[s.id,r.templateId,s.formatId,times.get(s.id)??null,schemaScope(s),s.sectionId??null]);
 for(const v of r.variables)await c.query('INSERT INTO variables(var_id,var_schema_id,var_parent_id,var_key,var_type_id,var_position,var_payload,var_created_at) VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8,now()))',[v.id,v.schemaId,v.parentId,v.key,v.typeId,v.position,JSON.stringify(v.payload),times.get(v.id)??null]);
 await c.query('UPDATE templates SET tpl_name=$2,tpl_updated_at=now() WHERE tpl_id=$1',[r.templateId,r.payload.name]);
 const after=validateTemplate(assemble(r,1));if(!after.ok)throw new OperationError('INVALID_DATA','definition','Invalid definition');
 const revision=(await c.query('SELECT tc_revision AS revision FROM template_current WHERE tc_template_id=$1',[r.templateId])).rows[0].revision;
 await writeReferences(c,after.value.definition,after.value.fingerprint,revision,previous,undefined,additionalInherited);
}

const same=(a:unknown,b:unknown)=>isDeepStrictEqual(a,b,{skipPrototype:true});
function sameRows<T extends {id:string}>(before:T[],after:T[],project:(row:T)=>unknown){
 if(before.length!==after.length)return false;
 const prior=new Map(before.map(row=>[row.id,project(row)]));
 return after.every(row=>prior.has(row.id)&&same(prior.get(row.id),project(row)));
}
function contentShape(payload:Json){
 const maskFragment=(host:Json)=>{
  if(!host.fragment)return host;
  const nodes=Object.entries(host.fragment.nodes as Record<string,Json>).map(([id,node])=>{
   if(node.type!=='text-block')return [id,node];
   const children=(node.children as Json[]).map(inline=>{
    if(inline.type==='text'){const {text,...shape}=inline;return shape;}
    if(inline.type==='field-ref'){const {scope,key,...shape}=inline;return shape;}
    return inline;
   });
   return [id,{...node,children}];
  });
  return {...host,fragment:{...host.fragment,nodes:Object.fromEntries(nodes)}};
 };
 const shape={...maskFragment(payload)};
 for(const key of ['source','header','footer'])if(shape[key])shape[key]=maskFragment(shape[key]);
 return shape;
}
function changedContentRows<T extends {id:string;payload:Json}>(before:T[],after:T[]){
 if(!sameRows(before,after,({payload,...identity})=>identity))return;
 const prior=new Map(before.map(row=>[row.id,row.payload]));
 const changed=after.filter(row=>!same(prior.get(row.id),row.payload));
 if(changed.every(row=>same(contentShape(prior.get(row.id)!),contentShape(row.payload))))return changed;
}

/** Save text and bindings on the existing normalized graph under the draft lock. */
export async function writeDraftCurrent(c:PoolClient,next:CurrentRecord,prior?:CurrentRecord){
 if(!prior||prior.payload.nodeModelVersion!==20||prior.templateId!==next.templateId||
    !same(prior.payload,next.payload)||
    !sameRows(prior.schemas,next.schemas,s=>({...s,sectionId:s.sectionId??null,scope:schemaScope(s)}))||
    !sameRows(prior.variables,next.variables,v=>v))return writeCurrent(c,next);
 const sections=changedContentRows(prior.sections??[],next.sections??[]);
 const formats=changedContentRows(prior.formats,next.formats);
 if(!sections||!formats||(!sections.length&&!formats.length))return writeCurrent(c,next);

 const old=validateTemplate(assemble(prior,1));
 if(!old.ok)throw new OperationError('STORAGE_FAILED','draft','Stored draft failed validation');
 const previous=await readReferences(c,prior.templateId,prior.revision);
 verifyReferences(old.value.definition,old.value.fingerprint,previous);
 const after=validateTemplate(assemble(next,1));
 if(!after.ok)throw new OperationError('INVALID_DATA','definition','Invalid definition');
 const head=await c.query('UPDATE template_current SET tc_revision=tc_revision+1,tc_updated_at=now() WHERE tc_template_id=$1 AND tc_revision=$2 RETURNING tc_revision AS revision',
  [prior.templateId,prior.revision]);
 if(!head.rowCount)throw new OperationError('STALE_CURRENT','expectedRevision','Reload draft before saving or previewing');
 for(const [table,prefix,rows] of [['sections','sec_',sections],['formats','fm_',formats]] as const){
  for(const row of rows){
   const updated=await c.query(`UPDATE ${table} SET ${prefix}payload=$1,${prefix}updated_at=now() WHERE ${prefix}template_id=$2 AND ${prefix}id=$3`,
    [JSON.stringify(row.payload),prior.templateId,row.id]);
   if(updated.rowCount!==1)throw new OperationError('STORAGE_FAILED','draft','Current content row was not found');
  }
 }
 await writeReferences(c,after.value.definition,after.value.fingerprint,head.rows[0].revision,previous);
}
export async function writeSnapshot(c:PoolClient,r:CurrentRecord,versionId:string,detachedSource=false):Promise<void>{
 checkRecord(r);
 const version=(await c.query('SELECT tv_version AS version FROM template_versions WHERE tv_id=$1',[versionId])).rows[0].version;
 const validated=validateTemplate(assemble(r,version));if(!validated.ok)throw new OperationError('INVALID_DATA','definition','Invalid definition');
 const previous=detachedSource?null:await readReferences(c,r.templateId,r.revision);
 if(!detachedSource){const current=validateTemplate(assemble(r,1));if(current.ok)verifyReferences(current.value.definition,current.value.fingerprint,previous);}
 await writeReferences(c,validated.value.definition,validated.value.fingerprint,0,previous,versionId);
 const rows=[...(r.sections??[]),...r.formats,...r.schemas,...r.variables],ids=(await c.query<{id:string}>('SELECT uuidv7() AS id FROM generate_series(1,$1)',[rows.length])).rows;
 const map=new Map(rows.map((row,i)=>[row.id,ids[i]!.id]));
 await c.query('INSERT INTO template_snapshots(ts_version_id,ts_payload) VALUES($1,$2)',[versionId,JSON.stringify(r.payload)]);
 for(const s of r.sections??[])await c.query('INSERT INTO section_versions(sv_id,sv_template_version_id,sv_source_section_id,sv_source_definition_id,sv_key,sv_label,sv_position,sv_payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[map.get(s.id),versionId,detachedSource?null:s.id,s.sourceDefinitionId,s.key,s.label??null,s.position,JSON.stringify(s.payload)]);
 for(const f of r.formats)await c.query('INSERT INTO format_versions(fmv_id,fmv_template_version_id,fmv_source_format_id,fmv_key,fmv_position,fmv_payload,fmv_owner_area_variable_version_id,fmv_source_definition_id,fmv_section_version_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[map.get(f.id),versionId,detachedSource?null:f.id,f.key,f.position,JSON.stringify(f.payload),f.ownerAreaVariableId?map.get(f.ownerAreaVariableId):null,f.sourceDefinitionId??null,f.sectionId?map.get(f.sectionId):null]);
 for(const s of r.schemas)await c.query('INSERT INTO variable_schema_versions(vsv_id,vsv_template_version_id,vsv_source_schema_id,vsv_format_version_id,vsv_scope,vsv_section_version_id) VALUES($1,$2,$3,$4,$5,$6)',[map.get(s.id),versionId,detachedSource?null:s.id,s.formatId?map.get(s.formatId):null,schemaScope(s),s.sectionId?map.get(s.sectionId):null]);
 for(const v of r.variables)await c.query('INSERT INTO variable_versions(vv_id,vv_schema_version_id,vv_source_variable_id,vv_parent_version_id,vv_key,vv_type_id,vv_position,vv_payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[map.get(v.id),map.get(v.schemaId),detachedSource?null:v.id,v.parentId?map.get(v.parentId):null,v.key,v.typeId,v.position,JSON.stringify(v.payload)]);
}
export async function backfill(c:PoolClient,legacyTemplateColumns=false):Promise<void>{
 const rows=(await c.query(legacyTemplateColumns?
  'SELECT v.id,v.template_id,v.version,v.definition_json,v.fingerprint FROM template_versions v LEFT JOIN template_snapshots s ON s.version_id=v.id WHERE s.version_id IS NULL ORDER BY v.template_id,v.version':
  'SELECT v.tv_id AS id,v.tv_template_id AS template_id,v.tv_version AS version,v.tv_definition_json AS definition_json,v.tv_fingerprint AS fingerprint FROM template_versions v LEFT JOIN template_snapshots s ON s.ts_version_id=v.tv_id WHERE s.ts_version_id IS NULL ORDER BY v.tv_template_id,v.tv_version')).rows;
 for(const v of rows){const valid=validateTemplate(v.definition_json);if(!valid.ok||valid.value.fingerprint!==v.fingerprint)throw new OperationError('STORAGE_FAILED','migration','Stored template is unsupported or failed validation');const r=await freshRecord(c,valid.value.definition);await writeSnapshot(c,r,v.id,true);}
 for(const t of (await c.query(legacyTemplateColumns?
  'SELECT t.id,v.definition_json FROM templates t JOIN LATERAL (SELECT definition_json FROM template_versions WHERE template_id=t.id ORDER BY version DESC LIMIT 1) v ON true LEFT JOIN template_current c ON c.template_id=t.id WHERE c.template_id IS NULL':
  'SELECT t.tpl_id AS id,v.definition_json FROM templates t JOIN LATERAL (SELECT tv_definition_json AS definition_json FROM template_versions WHERE tv_template_id=t.tpl_id ORDER BY tv_version DESC LIMIT 1) v ON true LEFT JOIN template_current c ON c.tc_template_id=t.tpl_id WHERE c.tc_template_id IS NULL')).rows)await writeCurrent(c,await freshRecord(c,t.definition_json));
}
export async function verifySnapshot(c:PoolClient,id:string,version:number,fingerprint:string){const valid=validateTemplate(assemble(await readRecord(c,id,true),version));if(!valid.ok||valid.value.fingerprint!==fingerprint)throw new OperationError('STORAGE_FAILED','template','Stored snapshot failed validation');return valid.value;}

/** Forward migration records verified legacy provenance without rewriting old definitions. */
export async function backfillLegacyFontReferences(c:PoolClient,legacyColumns:boolean,legacyTemplateColumns=false){
 for(const row of (await c.query(legacyTemplateColumns?
  "SELECT template_id,revision FROM template_current WHERE payload->>'schemaVersion'='1'":
  "SELECT tc_template_id AS template_id,tc_revision AS revision FROM template_current WHERE tc_payload->>'schemaVersion'='1'")).rows){
  if(await readReferences(c,row.template_id,row.revision,undefined,legacyColumns))continue;
  try{const definition=assemble(await readRecord(c,row.template_id),1),v=validateTemplate(definition);if(v.ok)await writeReferences(c,v.value.definition,v.value.fingerprint,row.revision,null,undefined,[],legacyColumns);}catch(e){if(e instanceof OperationError)continue;throw e;}
 }
 for(const row of (await c.query(legacyTemplateColumns?
  "SELECT id,definition_json,fingerprint FROM template_versions WHERE definition_json->>'schemaVersion'='1'":
  "SELECT tv_id AS id,tv_definition_json AS definition_json,tv_fingerprint AS fingerprint FROM template_versions WHERE tv_definition_json->>'schemaVersion'='1'")).rows){
  if(await readReferences(c,'',0,row.id,legacyColumns))continue;
  const v=validateTemplate(row.definition_json);if(v.ok&&v.value.fingerprint===row.fingerprint)await writeReferences(c,v.value.definition,v.value.fingerprint,0,null,row.id,[],legacyColumns);
 }
}
