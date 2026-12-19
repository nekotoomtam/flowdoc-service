import {createHash} from 'node:crypto';
import type {Pool} from 'pg';
import {transaction} from '../db/connection.js';
import {readReferences,verifyReferences} from '../fonts/retention.js';
import {resolveFontReadiness} from '../fonts/readiness.js';
import {lockedTable} from '../templates/rowDraft.js';
import {previewPrefix,PreviewRows,resumeRowsEnabled,reuseRowsEnabled} from '../templates/rowTree.js';

type Cursor={page:number;row:number;serial:number;rowY:number;from:number;lines:[number,boolean][][]};
type WindowState={key:string;cuts:Map<number,Cursor>;pages:Map<number,unknown>;total?:number};
type Request={principal:string;id:string;revision:number;fingerprint:string;trial:any;page:number};
type Renderer=(input:unknown)=>Promise<{status:number;body:any;needRows?:boolean;cursors?:Cursor[]}>;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// One bounded most recent window per reader and document. No draft, access
// grant or live renderer survives the response. Cursors never come from HTTP.
export class RowPreview {
 readonly source=new PreviewRows();
 #cache=new Map<string,{state:WindowState;timer:NodeJS.Timeout}>();
 #drop(owner:string){
  clearTimeout(this.#cache.get(owner)?.timer);
  this.#cache.delete(owner);
 }
 close(){this.source.clear();for(const owner of this.#cache.keys())this.#drop(owner);}
 #remember(owner:string,state:WindowState){
  this.#drop(owner);
  while(state.cuts.size>64)state.cuts.delete(state.cuts.keys().next().value!);
  if(Buffer.byteLength(JSON.stringify([[...state.cuts],[...state.pages]]))>2*1024*1024)return;
  if(this.#cache.size>=8)this.#drop(this.#cache.keys().next().value!);
  const timer=setTimeout(()=>this.#drop(owner),60000);
  timer.unref();
  this.#cache.set(owner,{state,timer});
 }

 async window(pool:Pool,request:Request,render:Renderer,closed:()=>boolean){
  const {principal,id,revision,fingerprint,trial,page}=request;
  if(!resumeRowsEnabled()||!Number.isSafeInteger(page)||page<1||page>2000||
     !Number.isSafeInteger(revision)||!/^rows-v1:[a-f0-9]{64}$/.test(fingerprint)||
     !trial?.data||Array.isArray(trial.data)||typeof trial.data!=='object'||!Array.isArray(trial.sections)||
     trial.sections.length!==1||trial.focus||!Array.isArray(trial.images)||trial.images.length||trial.numberBlanks?.length)return;
  const index=page-1,first=Math.max(0,index-1),owner=digest([principal,id]);
  // Position is not trial data. Any actual input or font change starts over.
  const {pageIndex:_,...input}=trial;
  for(let scale=1;scale<=4&&!closed();scale*=2){
   const read=await transaction(pool,async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const locked=await lockedTable(c,id,principal,revision,fingerprint);
    const {tree,header,generation,total}=locked;
    if(!tree?.resumable||!generation||tree.token!==fingerprint||total<100)return;
    const refs=await readReferences(c,id,tree.base);
    verifyReferences(header.definition,tree.baseFingerprint,refs);
    const {snapshot}=await resolveFontReadiness(c,header.definition,tree.baseFingerprint,refs,undefined,undefined,{deferFiles:true});
    if(!snapshot||snapshot.legacy.length||!snapshot.bindings.length)return;
    const key=digest([revision,fingerprint,generation,input,snapshot]);
    const prior=this.#cache.get(owner)?.state;
    const state:WindowState=prior?.key===key?{...prior,cuts:new Map(prior.cuts),pages:new Map(prior.pages)}:
     {key,cuts:new Map(),pages:new Map()};
    const last=Math.min(index+1,(state.total??2000)-1);
    if(last<index)return;
    for(const i of state.pages.keys())if(i<first||i>last)state.pages.delete(i);
    const missing=[];
    for(let i=first;i<=last;i++)if(!state.pages.has(i))missing.push(i);
    if(!missing.length)return {state};
    const end=missing.at(-1)!;
    let begin=missing[0]!;
    while(begin&&!state.cuts.has(begin))begin--;
    // A cold, distant jump falls back to the normal checked document.
    if(end-begin>5)return;
    const start=state.cuts.get(begin),offset=start?.row??0;
    const count=Math.min(total-offset,512,(32*(end-begin+1)+8)*scale);
    const definition=await previewPrefix(c,id,locked,offset,count,
     reuseRowsEnabled()?{cache:this.source,principal}:undefined);
    if(!definition)return;
    const draft={templateId:id,docKey:definition.docKey,revision,fingerprint,definition};
    return {state,job:{operation:'preview',draft,body:{trial},snapshot,
     segment:{start,hasMore:offset+count<total,last:end,fontFingerprint:tree.baseFingerprint}}};
   });
   if(!read||closed())return;
   const {state,job}=read;
   let engineMs=0,renderMs=0;
   if(job){
    const result=await render(job);
    if(closed())return;
    if(result.needRows)continue;
    const b=result.body;
    if(result.status!==200||b.renderPath!=='service-window'||b.fingerprint!==fingerprint||
       b.revision!==revision||b.pageIndex!==(job.segment.start?.page??0)||b.blankMarkersOmitted)return;
    engineMs=b.engineMs;renderMs=b.renderMs;
    for(const cut of result.cursors??[])state.cuts.set(cut.page,cut);
    if(!b.more)state.total=b.knownPages;
    for(const [i,ink] of [[b.pageIndex,b.pages[0]],...b.priorityPages])
     if(i>=first&&i<=index+1)state.pages.set(i,ink);
   }
   if(!state.pages.has(index))return;
   const knownPages=Math.min(index+2,state.total??2000);
   const priorityPages=[];
   for(let i=first;i<knownPages;i++){
    if(!state.pages.has(i))return;
    if(i!==index)priorityPages.push([i,state.pages.get(i)]);
   }
   this.#remember(owner,state);
   return {renderPath:'service-window',paged:true,more:!state.total||state.total>knownPages,
    knownPages,pageIndex:index,pages:[state.pages.get(index)],priorityPages,revision,fingerprint,
    blankMarkersOmitted:false,engineMs,renderMs};
  }
 }
}
