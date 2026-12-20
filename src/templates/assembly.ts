import type {TemplateDefinition} from '@flowdoc/core';
import {OperationError} from '../errors.js';
export type Json = Record<string, any>;
export interface SectionRow {id:string;sourceDefinitionId:string;key:string;label?:string;position:number;payload:Json}
export interface FormatRow {sectionId?:string|null;id:string;key:string;position:number;payload:Json;ownerAreaVariableId?:string|null;sourceDefinitionId?:string|null}
export interface SchemaRow {sectionId?:string|null;id:string;formatId:string|null;scope?:'global'|'section'|'format'|'header'|'footer'}
export const schemaScope=(s:SchemaRow)=>s.scope??(s.formatId===null?'global':'format');
export interface VariableRow {id:string;schemaId:string;parentId:string|null;key:string;typeId:number;position:number;payload:Json}
export interface CurrentRecord {sections?:SectionRow[];templateId:string;revision:number;payload:Json;formats:FormatRow[];schemas:SchemaRow[];variables:VariableRow[]}
// The bundled renderer is the only reader of these unparsed section bodies.
export type PreviewRecord=Omit<CurrentRecord,'sections'>&{
 sections:(Omit<SectionRow,'payload'>&{payloadText:string})[];
};
const codes:Record<number,string>={110001:'string',110002:'object',110003:'array',110004:'image',110005:'link',110006:'area',110007:'number',110008:'date'};
const typeIds:Record<string,number>={string:110001,array:110003,image:110004,link:110005,area:110006,number:110007,date:110008};
const invalid=(path:string):never=>{throw new OperationError('INVALID_DATA',path,'Invalid current record structure');};
export function decompose(input:TemplateDefinition,id:()=>string):CurrentRecord {
 if(input.nodeModelVersion!==20)invalid('nodeModelVersion');
 const t:Json=structuredClone(input),{globalSchema,version,areaFormats,...payload}=t;
 const record:CurrentRecord={templateId:t.templateId,revision:0,payload,formats:[],schemas:[],variables:[]};
 // An explicitly empty optional map still participates in the Core fingerprint.
 if(areaFormats&&Object.keys(areaFormats).length===0)record.payload.areaFormats={};
 function schema(s:any,formatId:string|null,scope:NonNullable<SchemaRow['scope']>=formatId===null?'global':'format',sectionId:string|null=null){const sid=id();record.schemas.push({id:sid,formatId,scope,sectionId});
  function fields(fields:Json,parentId:string|null){Object.entries(fields).forEach(([key,f],position)=>{const vid=id(),{type,items,...rest}=f;if(!Object.hasOwn(typeIds,type))invalid('type');record.variables.push({id:vid,schemaId:sid,parentId,key,typeId:typeIds[type]!,position,payload:rest});if(type==='array')fieldsChild(items.fields,vid);});}
  const fieldsChild=(f:Json,p:string)=>fields(f,p);fields(s.fields,null);
 }
 schema(globalSchema,null);
 delete record.payload.sections;record.sections=[];t.sections.forEach((s:Json,position:number)=>{
  const sid=id(),{id:sourceDefinitionId,label,inputSchema,...rest}=s;
  const recordKey=rest.sectionKey;
  delete rest.sectionKey;
  record.sections!.push({id:sid,sourceDefinitionId,key:recordKey,...(label===undefined?{}:{label}),position,payload:rest});
  schema(inputSchema,null,'section',sid);
  for(const k of ['header','footer'] as const)if(rest[k]){schema(rest[k].inputSchema,null,k,sid);delete rest[k].inputSchema;}
 });
 const owners=new Map(record.variables.filter(v=>v.typeId===110006).map(v=>[v.payload.areaId,v.id]));
 Object.entries(areaFormats??{}).forEach(([sourceDefinitionId,f]:[string,any],position)=>{const fid=id(),{key,ownerAreaId,inputSchema,...rest}=f,owner=owners.get(ownerAreaId);if(!owner)invalid('ownerAreaId');record.formats.push({id:fid,key,position,payload:rest,ownerAreaVariableId:owner!,sourceDefinitionId,sectionId:record.schemas.find(s=>s.id===record.variables.find(v=>v.id===owner)!.schemaId)!.sectionId??null});schema(inputSchema,fid,'format',record.formats.at(-1)!.sectionId??null);});return record;
}
export function checkRecord(r:CurrentRecord):void {
 if(!r||typeof r.templateId!=='string'||!r.payload||r.payload.templateId!==r.templateId||!Array.isArray(r.formats)||!Array.isArray(r.schemas)||!Array.isArray(r.variables))invalid('record');
 if(r.payload.nodeModelVersion!==20)invalid('nodeModelVersion');
 if(Object.hasOwn(r.payload,'areaFormats')&&(!r.payload.areaFormats||typeof r.payload.areaFormats!=='object'||Array.isArray(r.payload.areaFormats)||Object.keys(r.payload.areaFormats).length))invalid('areaFormats');
 const ids=new Set<string>();for(const row of [...(r.sections??[]),...r.formats,...r.schemas,...r.variables]){if(typeof row.id!=='string'||!row.id||ids.has(row.id))invalid('id');ids.add(row.id);}
 const fmt=new Map(r.formats.map(f=>[f.id,f])),schemas=new Map(r.schemas.map(s=>[s.id,s])),vars=new Map(r.variables.map(v=>[v.id,v]));
 const sections=new Map((r.sections??[]).map(s=>[s.id,s]));
 const sectionKeys=new Set<string>(),sectionSources=new Set<string>(),positions=new Set<number>();
 if(!Array.isArray(r.sections)||!r.sections.length||Object.hasOwn(r.payload,'sections'))invalid('sections');
 for(const s of r.sections??[]){if(!s.key||sectionKeys.has(s.key)||!s.sourceDefinitionId||sectionSources.has(s.sourceDefinitionId)||!Number.isInteger(s.position)||s.position<0||positions.has(s.position)||!s.payload||['id','key','label','inputSchema','formats','sectionKey'].some(k=>Object.hasOwn(s.payload,k)))invalid('sections');sectionKeys.add(s.key);sectionSources.add(s.sourceDefinitionId);positions.add(s.position);}
 const formatKeys=new Set<string>();for(const f of r.formats){const scope=JSON.stringify([f.sectionId??null,f.ownerAreaVariableId??null,f.key]);if(!f.key||formatKeys.has(scope)||!Number.isInteger(f.position)||f.position<0||!f.payload)invalid('formats');formatKeys.add(scope);if(f.sectionId!=null&&!sections.has(f.sectionId))invalid('format.sectionId');if(f.ownerAreaVariableId==null||f.sourceDefinitionId==null)invalid('formatOwner');}
 const owners=new Set<string>(),ownerKey=(scope:string,sectionId:string|null|undefined,formatId:string|null)=>JSON.stringify([scope,sectionId??null,formatId]);
 for(const s of r.schemas){const scope=schemaScope(s);if(!['global','section','format','header','footer'].includes(scope)||(scope==='format'?(s.formatId===null||!fmt.has(s.formatId)):s.formatId!==null))invalid('schemas');if(s.sectionId!=null&&!sections.has(s.sectionId))invalid('schemas.sectionId');if(scope==='global'&&s.sectionId!=null||scope==='section'&&s.sectionId==null||['header','footer'].includes(scope)&&s.sectionId==null)invalid('schemas.sectionId');if(s.formatId&&(s.sectionId??null)!==(fmt.get(s.formatId)!.sectionId??null))invalid('schemas.owner');const key=ownerKey(scope,s.sectionId,s.formatId);if(owners.has(key))invalid('schemas');owners.add(key);if(['header','footer'].includes(scope)&&!sections.get(s.sectionId!)?.payload[scope])invalid('schemas');}
 if(!owners.has(ownerKey('global',null,null))||r.formats.some(f=>!owners.has(ownerKey('format',f.sectionId,f.id))))invalid('schemas');
 for(const sec of r.sections??[]){if(!owners.has(ownerKey('section',sec.id,null)))invalid('schemas');for(const k of ['header','footer'])if(sec.payload[k]&&(!owners.has(ownerKey(k,sec.id,null))||Object.hasOwn(sec.payload[k],'inputSchema')))invalid('schemas');}
 for(const k of ['header','footer'])if(r.payload[k])invalid('schemas');

 const names=new Set();for(const v of r.variables){if(!schemas.has(v.schemaId)||typeof v.key!=='string'||!v.key||v.key.includes('.')||!codes[v.typeId]||!Number.isInteger(v.position)||v.position<0||!v.payload)invalid('variables');const name=JSON.stringify([v.schemaId,v.parentId,v.key]);if(names.has(name))invalid('key');names.add(name);
  if(v.typeId===110006&&(v.parentId!==null||typeof v.payload.areaId!=='string'||!v.payload.areaId))invalid('area');
  if(v.typeId===110002)invalid('type'); // Object is an envelope/item, not a supported arbitrary field.
  {
   let parent=v.parentId,depth=0;
   while(parent!==null){const p=vars.get(parent);if(!p||p.schemaId!==v.schemaId||p.typeId!==110003||++depth>2)invalid('parent');parent=p!.parentId;}
   if(depth>0&&![110001,110004,110005,110003,110007,110008].includes(v.typeId)||v.typeId===110003&&depth>=2)invalid('parent');
  }
  const seen=new Set([v.id]);let p=v.parentId;while(p!==null){if(seen.has(p))invalid('cycle');seen.add(p);p=vars.get(p)?.parentId??null;}
  for(const reserved of ['id','key','type','items','fields','schemaId','parentId'])if(Object.hasOwn(v.payload,reserved))invalid('payload');
 }
 const authored=new Set<string>(),areas=new Set<string>();
 for(const v of r.variables)if(v.typeId===110006){if(areas.has(v.payload.areaId))invalid('areaId');areas.add(v.payload.areaId);const parent=schemas.get(v.schemaId)!;if(parent.formatId&&fmt.get(parent.formatId)?.ownerAreaVariableId)invalid('nestedArea');}
 for(const f of r.formats){if(f.ownerAreaVariableId!=null){const owner=vars.get(f.ownerAreaVariableId);if(!owner||owner.typeId!==110006||typeof f.sourceDefinitionId!=='string'||!f.sourceDefinitionId||authored.has(f.sourceDefinitionId))invalid('formatOwner');authored.add(f.sourceDefinitionId!);if((f.sectionId??null)!==(schemas.get(owner!.schemaId)!.sectionId??null))invalid('area.sectionId');}else if(f.sourceDefinitionId!=null)invalid('formatOwner');}
 // Nonempty Area definitions remain row-owned; only the checked empty marker is root metadata.
 for(const k of ['globalSchema','formats','version'])if(Object.hasOwn(r.payload,k))invalid('payload');
 for(const f of r.formats)if(['inputSchema','key','ownerAreaId'].some(k=>Object.hasOwn(f.payload,k)))invalid('formats');
}
export function assemble(r:CurrentRecord,version:number):TemplateDefinition {
 return assembleRecord(r,version,'detached');
}

// Only consume a fresh database read whose record is discarded immediately.
// Transfer the section graph to the draft. Callers retaining their input must
// use assemble(), which still returns a fully detached definition.
export function assembleFreshDraft(r:CurrentRecord):TemplateDefinition {
 return assembleRecord(r,1,'consume');
}

export function assemblePreviewRecord(record:PreviewRecord):TemplateDefinition {
 const sections=record.sections.map(({payloadText,...row})=>{
  if(typeof payloadText!=='string')invalid('sections');
  return {...row,payload:JSON.parse(payloadText)};
 });
 // Run the same record and ownership checks after decoding, before Core.
 return assembleFreshDraft({...record,sections});
}

function assembleRecord(r:CurrentRecord,version:number,mode:'detached'|'consume'):TemplateDefinition {
 checkRecord(r);
 const schemasByFormat=new Map(r.schemas.filter(s=>s.formatId!==null).map(s=>[s.formatId,s])),varsById=new Map(r.variables.map(v=>[v.id,v]));
 const groups=new Map<string,VariableRow[]>();for(const v of r.variables){const k=JSON.stringify([v.schemaId,v.parentId]),g=groups.get(k)??[];g.push(v);groups.set(k,g);}for(const g of groups.values())g.sort((a,b)=>a.position-b.position);
 function schema(s:SchemaRow){function fields(parentId:string|null):Json {const out:Json=Object.create(null);for(const v of groups.get(JSON.stringify([s.id,parentId]))??[]){out[v.key]={...structuredClone(v.payload),type:codes[v.typeId]};if(v.typeId===110003)out[v.key].items={type:'object',fields:fields(v.id)};}return out;}return {type:'object',fields:fields(null)};}
 const areaFormats:Json=Object.create(null);for(const f of [...r.formats].sort((a,b)=>a.position-b.position)){const value={...structuredClone(f.payload),inputSchema:schema(schemasByFormat.get(f.id)!)};if(f.ownerAreaVariableId!=null)areaFormats[f.sourceDefinitionId!]={...value,key:f.key,ownerAreaId:varsById.get(f.ownerAreaVariableId)!.payload.areaId};}

 const payload=structuredClone(r.payload);
 // Examples belong to the published envelope, not to an earlier draft import.
 if(Array.isArray(payload.examples))for(const e of payload.examples)if(e?.request&&typeof e.request==='object')e.request.version=version;
 payload.sections=[...(r.sections??[])].sort((a,b)=>a.position-b.position).map(s=>{
  const p=mode==='consume'?{...s.payload}:structuredClone(s.payload);
  for(const k of ['header','footer'])if(p[k]){
   // Band schemas are reconstructed below. Never attach them to the DB row.
   if(mode==='consume')p[k]=structuredClone(p[k]);
   p[k].inputSchema=schema(r.schemas.find(v=>v.sectionId===s.id&&schemaScope(v)===k)!);
  }
  return {...p,id:s.sourceDefinitionId,sectionKey:s.key,...(s.label===undefined?{}:{label:s.label}),
   inputSchema:schema(r.schemas.find(v=>v.sectionId===s.id&&schemaScope(v)==='section')!)};
 });
 return {...payload,templateId:r.templateId,version,globalSchema:schema(r.schemas.find(s=>schemaScope(s)==='global')!),...(Object.keys(areaFormats).length?{areaFormats}:{})} as TemplateDefinition;
}

export function normalizeAreaDeletions(existing:CurrentRecord,incoming:CurrentRecord):CurrentRecord {
 const out=structuredClone(incoming),remaining=new Set(out.variables.map(v=>v.id)),removed=existing.variables.filter(v=>v.typeId===110006&&!remaining.has(v.id));
 const ids=new Set(removed.map(v=>v.id)),authored=new Set(removed.map(v=>v.payload.areaId));
 const formats=new Set(existing.formats.filter(f=>f.ownerAreaVariableId&&ids.has(f.ownerAreaVariableId)).map(f=>f.id));
 const schemas=new Set(existing.schemas.filter(s=>s.formatId&&formats.has(s.formatId)).map(s=>s.id));
 out.formats=out.formats.filter(f=>!formats.has(f.id));out.schemas=out.schemas.filter(s=>!schemas.has(s.id));out.variables=out.variables.filter(v=>!schemas.has(v.schemaId));
 const fragments=out.formats.map(f=>f.payload.fragment);
 for(const s of out.sections??[])if(s.payload.source?.kind==='authored')fragments.push(s.payload.source.fragment);
 for(const fragment of fragments){if(!fragment||!fragment.nodes)continue;const deleted=new Set<string>();for(const [id,n] of Object.entries(fragment.nodes) as [string,any][])if(n?.type==='area'&&authored.has(n.props?.areaId)){delete fragment.nodes[id];deleted.add(id);}if(Array.isArray(fragment.rootIds))fragment.rootIds=fragment.rootIds.filter((id:string)=>!deleted.has(id));for(const n of Object.values(fragment.nodes) as any[])if(Array.isArray(n.childIds))n.childIds=n.childIds.filter((id:string)=>!deleted.has(id));}
 return out;
}

export function normalizeSectionDeletions(existing:CurrentRecord,incoming:CurrentRecord):CurrentRecord {
 const out=structuredClone(incoming),remaining=new Set((out.sections??[]).map(s=>s.id)),removed=new Set((existing.sections??[]).filter(s=>!remaining.has(s.id)).map(s=>s.id));
 const schemas=new Set(existing.schemas.filter(s=>s.sectionId&&removed.has(s.sectionId)).map(s=>s.id));
 out.formats=out.formats.filter(f=>!f.sectionId||!removed.has(f.sectionId));out.schemas=out.schemas.filter(s=>!schemas.has(s.id));out.variables=out.variables.filter(v=>!schemas.has(v.schemaId));return out;
}
