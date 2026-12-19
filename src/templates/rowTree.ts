import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {validateTemplate} from '@flowdoc/core';
import {SavedPreview} from '../authoring/savedPreview.js';
import {OperationError} from '../errors.js';
import {canonical} from '../fonts/repository.js';
import {readReferences,verifyReferences,writeReferences} from '../fonts/retention.js';
import {assembleFreshDraft, type CurrentRecord} from './assembly.js';

// A versioned, private edit token. Never use it as a Core fingerprint.
export const rowTreeEnabled=()=>process.env.FLOWDOC_PERSONAL_ROW_TREE==='1'&&process.env.FLOWDOC_PERSONAL_SPLIT_ROWS==='1';
const width=32,size=32;
export const resumeRowsEnabled=()=>rowTreeEnabled()&&process.env.FLOWDOC_PERSONAL_LAYOUT_SLICES==='1'&&
 process.env.FLOWDOC_PERSONAL_VIEWPORT==='1'&&process.env.FLOWDOC_PERSONAL_PAGE_WINDOW==='1'&&
 process.env.FLOWDOC_PERSONAL_ROW_RESUME==='1';
type State={resumable?:boolean;base:number;baseFingerprint:string;shape:string;token:string};
type Pair={old:Buffer;next:Buffer};
type Branch={level:number;slot:number;hashes:Buffer};
function invalid():never{throw new OperationError('INVALID_DATA','edits','Invalid row edit');}
function damaged():never{throw new OperationError('STORAGE_FAILED','draft','Inconsistent row fingerprint');}
function digest(label:string,data:string|Buffer){
 return createHash('sha256').update('flowdoc/rows-v1/'+label+'\0').update(data).digest();
}
function leaf(pos:number,parts:any[]){
 return digest('row/'+pos,canonical(parts));
}
function branch(level:number,slot:number,data:Buffer){
 return digest('branch/'+level+'/'+slot,data);
}
function root(total:number,shape:string,projection:any,hash:Buffer){
 return 'rows-v1:'+digest('root',canonical([total,shape,projection,hash.toString('hex')])).toString('hex');
}
function rowParts(nodes:any,id:string){
 const row=nodes[id],items=[row];
 for(const cell of row.cellIds)items.push(nodes[cell],...nodes[cell].childIds.map((key:string)=>nodes[key]));
 return items;
}

// Build outside the edit path from an already checked complete definition.
// Order is committed by the positional leaves, including each row's own ID.
export function buildRowTree(def:any){
 const section=def.sections[0],source=section.source,fragment=source.fragment;
 const nodes=fragment.nodes,id=fragment.rootIds[0],table=nodes[id];
 const remaining={...nodes,[id]:{...table,rowIds:[]}};
 let layer:Buffer[]=table.rowIds.map((key:string,pos:number)=>{
  const parts=rowParts(nodes,key);
  for(const node of parts)delete remaining[node.id];
  return leaf(pos,parts);
 });
 if(!layer.length)damaged();
 const withFragment=(f:any)=>({...def,sections:[{...section,source:{...source,fragment:f}}]});
 const shape=digest('shape',canonical(withFragment({...fragment,nodes:remaining}))).toString('hex');
 const projection=withFragment({...fragment,rootIds:[id],nodes:{[id]:remaining[id]}});
 const branches:Branch[]=[];
 for(let level=0;layer.length>1;level++){
  const parents:Buffer[]=[];
  for(let i=0;i<layer.length;i+=width){
   const slot=i/width,hashes=Buffer.concat(layer.slice(i,i+width));
   branches.push({level,slot,hashes});
   parents.push(branch(level,slot,hashes));
  }
  layer=parents;
 }
 return {branches,projection,shape,token:root(table.rowIds.length,shape,projection,layer[0]!)};
}

export async function prepareRowTree(c:PoolClient,draft:any){
 const def=draft.definition;
 if(def.sections.length!==1||def.examples.length||Object.keys(def.areaFormats??{}).length)return;
 const {branches,projection,shape,token}=buildRowTree(def);
 // Qualify the entire saved shape once, before allowing a reader to skip
 // any rows. Only literal text edits can advance this tree.
 const section=def.sections[0],fragment=section.source.fragment;
 const resumable=resumeRowsEnabled()&&!section.endingArea&&!section.header&&!section.footer&&
  !section.source.repeats?.length&&!section.source.cellRepeats?.length&&!section.source.rowGroups?.length&&
  [...Object.values(def.globalSchema.fields),...Object.values(section.inputSchema.fields)].every((f:any)=>f.type==='string'&&!f.formula)&&
  Object.values(fragment.nodes).every((n:any)=>{
   if(n.type==='table')return n.id===fragment.rootIds[0]&&!n.props.headerRowCount&&!n.props.repeatHeaderRows;
   if(n.type==='table-cell')return (n.props.rowSpan??1)===1&&(n.props.colSpan??1)===1&&n.childIds.length===1;
   if(n.type==='table-row')return true;
   return n.type==='text-block'&&!n.props.keepTogether&&!n.props.pageFieldLayout&&!n.props.anchorId&&!n.props.toc&&
    n.children.every((part:any)=>part.type==='text'||part.type==='field-ref');
  });
 const state:State={base:draft.revision,baseFingerprint:draft.fingerprint,shape,token,...(resumable?{resumable}:{})};
 await c.query(`INSERT INTO trial_row_branches(template,level,slot,hashes)
   SELECT $1,level,slot,hashes FROM unnest($2::int[],$3::int[],$4::bytea[]) AS b(level,slot,hashes)`,
  [def.templateId,branches.map(x=>x.level),branches.map(x=>x.slot),branches.map(x=>x.hashes)]);
 await c.query('UPDATE trial_row_heads SET tree=$2,header=$3 WHERE template=$1',
  [def.templateId,state,{...draft,definition:projection,readOnly:true,fingerprint:token}]);
}

// Absolute positions are hints only. Check every Node against the identified
// row, then let applyTableText verify cell membership, run, and old text.
export async function readTreeRows(c:PoolClient,id:string,locked:{header:any;total:number},edits:unknown,state:State){
 if(!Array.isArray(edits)||!edits.length||edits.length>2048)invalid();
 const wanted=new Set<number>();
 for(const item of edits){
  if(!Number.isSafeInteger(item?.row)||item.row<0||item.row>=locked.total)invalid();
  wanted.add(item.row);
 }
 const {rows}=await c.query(`SELECT pos,body FROM trial_row_parts
   WHERE template=$1 AND pos=ANY($2::integer[]) ORDER BY pos FOR UPDATE`,[id,[...wanted]]);
 if(rows.length!==wanted.size||state.token!==locked.header.fingerprint)damaged();
 const projection=locked.header.definition;
 const definition=structuredClone(projection);
 const {nodes,rootIds}=definition.sections[0].source.fragment;
 const table=nodes[rootIds[0]],positions:number[]=[],owner=new Map<string,number>();
 for(const {pos,body} of rows){
  if(!wanted.has(pos)||body.key!==body.parts[0]?.id)damaged();
  positions.push(pos);
  table.rowIds.push(body.key);
  for(const node of body.parts){
   if(Object.hasOwn(nodes,node.id)||node.id==='__proto__')damaged();
   nodes[node.id]=node;
   if(node.type==='text-block')owner.set(node.id,pos);
  }
 }
 const changes=edits.map(({row,...edit})=>{
  if(owner.get(edit.nodeId)!==row)invalid();
  return edit;
 });
 return {state,changes,projection,definition,positions,rows,total:locked.total};
}

export async function advanceTree(c:PoolClient,scope:Awaited<ReturnType<typeof readTreeRows>>,validated:any){
 const {rows,total,projection,state}=scope;
 const id=validated.templateId;
 const fragment=validated.sections[0].source.fragment;
 let layer=new Map<number,Pair>();
 for(const {pos,body} of rows){
  layer.set(pos,{old:leaf(pos,body.parts),next:leaf(pos,rowParts(fragment.nodes,body.key))});
 }
 const {updates,top}=await treePath(c,id,total,layer,true);
 if(root(total,state.shape,projection,top.old)!==state.token)damaged();
 const token=root(total,state.shape,projection,top.next);
 for(const b of updates){
  await c.query('UPDATE trial_row_branches SET hashes=$4 WHERE template=$1 AND level=$2 AND slot=$3',[id,b.level,b.slot,b.hashes]);
 }
 await c.query('UPDATE trial_row_heads SET tree=$2 WHERE template=$1',[id,{...state,token}]);
 return token;
}

async function treePath(c:PoolClient,id:string,total:number,layer:Map<number,Pair>,writing:boolean){
 const updates:Branch[]=[];
 for(let count=total,level=0;count>1;count=Math.ceil(count/width),level++){
  const slots=[...new Set(Array.from(layer.keys(),pos=>Math.floor(pos/width)))];
  const {rows:groups}=await c.query<Branch>(`SELECT slot,hashes FROM trial_row_branches
   WHERE template=$1 AND level=$2 AND slot=ANY($3::int[]) ORDER BY slot ${writing?'FOR UPDATE':''}`,[id,level,slots]);
  if(groups.length!==slots.length)damaged();
  const parents=new Map<number,Pair>();
  for(const {slot,hashes} of groups){
   const length=Math.min(width,count-slot*width);
   if(hashes.length!==length*size)damaged();
   const next=writing?Buffer.from(hashes):hashes;
   for(let i=0;i<length;i++){
    const pair=layer.get(slot*width+i);
    if(!pair)continue;
    if(!hashes.subarray(i*size,(i+1)*size).equals(pair.old))damaged();
    if(writing)pair.next.copy(next,i*size);
   }
   if(writing)updates.push({level,slot,hashes:next});
   const old=branch(level,slot,hashes);
   parents.set(slot,{old,next:writing?branch(level,slot,next):old});
  }
  layer=parents;
 }
 const top=layer.get(0);
 if(!top)damaged();
 return {updates,top};
}

// The edit window omits other roots. Reattach them only after checking
// the skeleton and every requested positional leaf against the saved tree.
// This read-only prefix never issues a canonical fingerprint.
type SourceRow={pos:number;body:any};
type SourceSlice={start:number;end:number;data:Buffer;timer:NodeJS.Timeout};

// Per Preview host, keep only the last small source window for each reader.
// Never retain a mutable definition, database connection or permission grant.
export class PreviewRows {
 #slices=new Map<string,SourceSlice>();
 #drop(key:string){
  clearTimeout(this.#slices.get(key)?.timer);
  this.#slices.delete(key);
 }
 clear(){for(const key of this.#slices.keys())this.#drop(key);}
 get(key:string,start:number,end:number){
  const slice=this.#slices.get(key);
  if(!slice||slice.end<=start||slice.start>=end)return;
  const rows:SourceRow[]=JSON.parse(slice.data.toString());
  return rows.slice(Math.max(0,start-slice.start),end-slice.start);
 }
 remember(key:string,rows:SourceRow[]){
  this.#drop(key);
  if(!rows.length||rows.length>96)return;
  const data=Buffer.from(JSON.stringify(rows));
  if(data.length>512*1024)return;
  if(this.#slices.size>=8)this.#drop(this.#slices.keys().next().value!);
  const timer=setTimeout(()=>this.#drop(key),10000);
  timer.unref();
  const start=rows[0]!.pos;
  this.#slices.set(key,{start,end:start+rows.length,data,timer});
 }
}

export const reuseRowsEnabled=()=>resumeRowsEnabled()&&process.env.FLOWDOC_PERSONAL_ROW_REUSE==='1';

export async function previewPrefix(c:PoolClient,id:string,locked:{total:number;header:any;tree:State;generation?:string|undefined},
 start=0,count=48,reuse?:{cache:PreviewRows;principal:string}){
 const {header,total,tree}=locked;
 if(!tree||total<100||tree.token!==header.fingerprint||header.templateId!==id)return;
 if(!Number.isSafeInteger(start)||start<0||start>=total||!Number.isInteger(count)||count<1||count>512)return;
 const end=Math.min(start+count,total);
 const projection=header.definition,section=projection.sections[0];
 const key=section.source.fragment.rootIds[0];
 const {rows:[shell]}=await c.query(`SELECT jsonb_set(sec_payload#>'{source,fragment}',
   ARRAY['nodes',$2::text,'rowIds'],'[]'::jsonb,false) AS fragment FROM sections
   WHERE sec_template_id=$1 AND sec_source_definition_id=$3`,[id,key,section.id]);
 const fragment=shell?.fragment;
 if(fragment?.rootIds?.[0]!==key||fragment.nodes[key]?.rowIds?.length!==0)damaged();
 const definition={...projection,sections:[{...section,source:{...section.source,fragment}}]};
 if(digest('shape',canonical(definition)).toString('hex')!==tree.shape)damaged();
 // Callers have locked and authorized this revision in the current transaction.
 // Verify the combined range against the current tree even on a complete hit.
 const identity=reuse&&tree.resumable&&locked.generation?digest('preview',JSON.stringify([
  reuse.principal,id,header.revision,tree.token,locked.generation,total])).toString('hex'):undefined;
 const cached=identity?reuse?.cache.get(identity,start,end):undefined;
 const read=async(from:number,to:number):Promise<SourceRow[]>=>from>=to?[]:
  (await c.query('SELECT pos,body FROM trial_row_parts WHERE template=$1 AND pos>=$2 AND pos<$3 ORDER BY pos',[id,from,to])).rows;
 const rows=cached?[...await read(start,cached[0]!.pos),...cached,...await read(cached.at(-1)!.pos+1,end)]:await read(start,end);
 if(rows.length!==end-start)damaged();
 const layer=new Map<number,Pair>();
 for(const [i,{pos,body}] of rows.entries()){
  if(pos!==start+i||body.key!==body.parts[0]?.id)damaged();
  const hash=leaf(pos,body.parts);
  layer.set(pos,{old:hash,next:hash});
  fragment.nodes[key].rowIds.push(body.key);
  for(const node of body.parts){
   if(!node.id||node.id==='__proto__'||Object.hasOwn(fragment.nodes,node.id))damaged();
   fragment.nodes[node.id]=node;
  }
 }
 const {top}=await treePath(c,id,total,layer,false);
 if(root(total,tree.shape,projection,top.old)!==tree.token)damaged();
 if(identity)reuse!.cache.remember(identity,rows);
 return definition;
}

// At a full read boundary retain the canonical Core identity. Only literal
// edits may inherit the immutable base font bindings. Materialize a normal
// reference set once the full revision is actually consumed.
export async function resolveTree(c:PoolClient,record:CurrentRecord,state:State,renderer?:SavedPreview){
 const {templateId:id,revision}=record;
 const current=await readReferences(c,id,revision);
 // A prior full read already bound this immutable revision. Its ordinary
 // Core validation must still match this reference on the way out.
 if(current)return {fingerprint:current.definitionFingerprint,checked:false};
 const definition=assembleFreshDraft(record);
 // Start Core in the renderer while the API verifies the independent row
 // tree. The child has no approval to lay out anything at this point.
 const running=renderer?SavedPreview.start(renderer,{...record,sections:(record.sections??[])
  .map(({payload,...s})=>({...s,payloadText:JSON.stringify(payload)}))}).checked:undefined;
 // The tree check can fail before the renderer answers.
 void running?.catch(()=>{});
 if(buildRowTree(definition).token!==state.token)damaged();
 const checked=running?undefined:validateTemplate(definition);
 const fingerprint=checked?.ok?checked.value.fingerprint:await running;
 if(!fingerprint)damaged();
 const previous=await readReferences(c,id,state.base);
 verifyReferences(definition,state.baseFingerprint,previous);
 await writeReferences(c,definition,fingerprint,revision,previous);
 return {fingerprint,checked:true};
}
