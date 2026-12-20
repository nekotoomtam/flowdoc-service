import {createHash,randomUUID} from 'node:crypto';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import type {PoolClient} from 'pg';
import {canonical} from '../fonts/repository.js';
import {OperationError} from '../errors.js';

// Opt-in, disposable accelerator for the split-row trial. Never a draft source.
// A plain SHA-256 cannot be combined from row digests. Keep the exact sorted
// bytes in compressed blocks so hashing need not hydrate or validate other rows.
export const rowChecksEnabled=()=>process.env.FLOWDOC_PERSONAL_ROW_CHECKS==='1';
const limit=1024*1024;
type Block={seq:number;first_id:string|null;bytes:Buffer;targets:Buffer;revision:number|null};
const unpack=(block:Block)=>inflateRawSync(block.bytes,{maxOutputLength:limit});
function broken():never{
 throw new OperationError('STORAGE_FAILED','draft','Inconsistent table validation data');
}

// Called only inside preparation after the checked definition, source stamp,
// and exact section round trip have been verified.
export async function prepareRowChecks(c:PoolClient,definition:any,fingerprint:string,revision:number){
 if(!rowChecksEnabled()||definition.sections.length!==1||definition.examples.length)return false;
 const section=definition.sections[0],fragment=section.source.fragment;
 const marker=randomUUID();
 const shell={...definition,sections:[{...section,source:{...section.source,fragment:{...fragment,nodes:marker}}}]};
 const split=canonical(shell).split(JSON.stringify(marker));
 if(split.length!==2)return false;
 const [prefix,suffix]=split as [string,string];
 const hash=createHash('sha256').update(prefix+'{');
 const nodes=fragment.nodes,keys=Object.keys(nodes).sort();
 // The order of keys never changes on a literal edit. Keep a 1-based
 // row number for each sorted key. Zero denotes a non-editable node.
 const owner=new Map<string,number>();
 const table=nodes[fragment.rootIds[0]];
 for(const [pos,rowId] of table.rowIds.entries()){
  for(const cell of nodes[rowId].cellIds){
   for(const key of nodes[cell].childIds)owner.set(key,pos+1);
  }
 }
 const blocks:Buffer[]=[],targets=[Buffer.alloc(0)];
 const starts:(string|null)[]=[];
 function append(first:string|null,bytes:string){
  if(Buffer.byteLength(bytes)>limit)return false;
  blocks.push(deflateRawSync(bytes,{level:6}));
  starts.push(first);
  return true;
 }
 if(!append(null,JSON.stringify(split)))return false;
 for(let i=0;i<keys.length;i+=192){
  const group=keys.slice(i,i+192);
  const data=canonical(Object.fromEntries(group.map(key=>[key,nodes[key]])));
  if(!append(group[0]!,data))return false;
  const index=Buffer.alloc(group.length*4);
  group.forEach((key,j)=>index.writeUInt32BE(owner.get(key)??0,j*4));
  targets.push(index);
  hash.update(i?',':'').update(data.slice(1,-1));
 }
 if(hash.update('}'+suffix).digest('hex')!==fingerprint)return false;
 await c.query(`INSERT INTO trial_row_checks(template,seq,first_id,bytes,targets,revision)
  SELECT $1,ord-1,key,bytes,targets,CASE WHEN ord=1 THEN $5::integer END
  FROM unnest($2::text[],$3::bytea[],$4::bytea[]) WITH ORDINALITY AS b(key,bytes,targets,ord)`,
  [definition.templateId,starts,blocks,targets,revision]);
 return true;
}

export async function readCheckedRows(c:PoolClient,id:string,locked:{header:any;total:number},edits:unknown){
 if(!rowChecksEnabled()||!Array.isArray(edits)||!edits.length||edits.length>2048)return;
 const ids=[...new Set<string>(edits.map(e=>e?.nodeId))].sort();
 if(ids.some(key=>typeof key!=='string'||!key.isWellFormed()||key.includes('\0')))
  throw new OperationError('INVALID_DATA','edits','Invalid text target');
 const {rows:blocks}=await c.query<Block>(
  'SELECT seq,first_id,bytes,targets,revision FROM trial_row_checks WHERE template=$1 ORDER BY seq',[id]);
 if(!blocks.length||blocks[0]!.revision!==locked.header.revision)return; // Unprepared, unsupported or lost after restart.
 if(blocks.length<2||blocks[0]!.seq!==0||blocks[0]!.first_id!==null)broken();
 const [prefix,suffix]=JSON.parse(unpack(blocks[0]!).toString());
 const def=JSON.parse(prefix+'{}'+suffix);
 const fragment=def.sections[0].source.fragment,tableId=fragment.rootIds[0];
 const table=locked.header.definition.sections[0].source.fragment.nodes[tableId];
 const nodes=Object.create(null);
 fragment.rootIds=[tableId];fragment.nodes=nodes;
 nodes[tableId]={...table,rowIds:[]};
 const selected=new Set<number>();
 const touched=new Map<number,{group:Record<string,any>;keys:string[]}>();
 let offset=0;
 for(let i=1;i<blocks.length&&offset<ids.length;i++){
  const block=blocks[i]!,end=blocks[i+1]?.first_id;
  if(end!=null&&ids[offset]!>=end)continue;
  const group=JSON.parse(unpack(block).toString());
  const keys=Object.keys(group).sort();
  if(block.targets.length!==keys.length*4)broken();
  const start=offset;
  while(offset<ids.length&&(end==null||ids[offset]!<end)){
   const key=ids[offset++]!,idx=keys.indexOf(key);
   const pos=idx<0?-1:block.targets.readUInt32BE(idx*4)-1;
   if(pos<0||pos>=locked.total)throw new OperationError('INVALID_DATA','edits','Unknown text target');
   selected.add(pos);
  }
  touched.set(i,{group,keys:ids.slice(start,offset)});
 }
 if(offset!==ids.length)broken();
 const {rows}=await c.query(`SELECT pos,body FROM trial_row_parts
   WHERE template=$1 AND pos=ANY($2::integer[]) ORDER BY pos FOR UPDATE`,[id,[...selected]]);
 if(rows.length!==selected.size)broken();
 const positions:number[]=[];
 for(const {pos,body} of rows){
  if(pos<0||pos>=locked.total||body.key!==body.parts[0]?.id)broken();
  positions.push(pos);
  nodes[tableId].rowIds.push(body.key);
  for(const node of body.parts){
   if(Object.hasOwn(nodes,node.id))broken();
   nodes[node.id]=node;
  }
 }
 if(ids.some(key=>nodes[key]?.type!=='text-block'))
  throw new OperationError('INVALID_DATA','edits','Unknown text target');
 return {definition:def,positions,blocks,prefix,suffix,touched};
}
type Projection=NonNullable<Awaited<ReturnType<typeof readCheckedRows>>>;

// Re-hash the old stream as well. A missing, stale or corrupt accelerator
// cannot approve a write. Only touched blocks are decoded as JSON or updated.
export async function advanceRowChecks(c:PoolClient,projection:Projection,validated:any,prior:string){
 const {blocks,touched,prefix,suffix}=projection;
 const before=projection.definition.sections[0].source.fragment.nodes;
 const after=validated.sections[0].source.fragment.nodes;
 const old=createHash('sha256').update(prefix+'{'),next=old.copy();
 const changed=new Map<number,Buffer>();
 let discard=false;
 for(let i=1;i<blocks.length;i++){
  const block=blocks[i]!;
  if(block.seq!==i||block.first_id===null)broken();
  const bytes=unpack(block);
  if(i>1){old.update(',');next.update(',');}
  old.update(bytes.subarray(1,-1));
  const change=touched.get(i);
  if(!change){next.update(bytes.subarray(1,-1));continue;}
  const {group,keys}=change;
  for(const key of keys){
   if(!Object.hasOwn(group,key)||canonical(group[key])!==canonical(before[key]))broken();
   group[key]=after[key];
  }
  const updated=canonical(group);
  next.update(updated.slice(1,-1));
  if(Buffer.byteLength(updated)>limit){
   // Large valid edits remain supported. Drop the accelerator atomically.
   discard=true;
  }else changed.set(i,deflateRawSync(updated,{level:6}));
 }
 if(old.update('}'+suffix).digest('hex')!==prior)broken();
 if(discard)await c.query('DELETE FROM trial_row_checks WHERE template=$1',[validated.templateId]);
 else{
  await c.query('UPDATE trial_row_checks SET revision=revision+1 WHERE template=$1 AND seq=0',[validated.templateId]);
  for(const [seq,bytes] of changed){
   await c.query('UPDATE trial_row_checks SET bytes=$3 WHERE template=$1 AND seq=$2',[validated.templateId,seq,bytes]);
  }
 }
 return next.update('}'+suffix).digest('hex');
}
