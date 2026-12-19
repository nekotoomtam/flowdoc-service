import {fork,type ChildProcess} from 'node:child_process';
import {isAbsolute} from 'node:path';
import type {PreviewRecord} from '../templates/assembly.js';

// A saved preview owns one bundled renderer. Only Core in that process can
// issue the fingerprint. No client-supplied validator, connection or ticket.
export class SavedPreview {
 #child?:ChildProcess;
 #closed=false;
 #approved=false;
 #sent=false;
 #timer?:NodeJS.Timeout;
 #fingerprint?:string;
 #checked=Promise.withResolvers<string|undefined>();
 #output=Promise.withResolvers<Buffer>();
 #env:NodeJS.ProcessEnv;

 constructor(env:NodeJS.ProcessEnv){
  this.#env=env;
  // The process may exit while the API is checking revision or fonts.
  void this.#output.promise.catch(()=>{});
  void this.#checked.promise.catch(()=>{});
 }

 static start(session:SavedPreview,record:PreviewRecord){
  const {schemaVersion,styles}=record.payload;
  // Do not keep the database rows alive across the validation await.
  return {revision:record.revision,fontSource:{schemaVersion,styles},checked:session.#validate(record)};
 }

 get requestedPage(){return this.#view?.page;}
 get cancelled(){return this.#closed;}

 get waiting(){
  return !this.#closed&&!this.#approved&&!!this.#fingerprint;
 }

 // Only start the executable while the split rows are being restored. It
 // cannot check a draft until start() supplies the full record exactly once.
 warm(large:boolean){
  const worker=process.env.FLOWDOC_COMPANY_PREVIEW_WORKER;
  if(!worker||!isAbsolute(worker)||this.#closed||this.#child)throw Error('Renderer unavailable');
  const child=this.#child=fork(worker,['--saved-preview'],{
   execArgv:large?['--max-semi-space-size=8','--heap-growing-percent=30']:[],
   env:this.#env,stdio:['pipe','pipe','ignore','ipc'],serialization:'advanced'
  });
  const chunks:Buffer[]=[];
  let size=0;
  this.#timer=setTimeout(()=>this.close(),30000);
  child.on('error',()=>this.close());
  child.stdin!.on('error',()=>this.close());
  child.stdout!.on('error',()=>this.close());
  child.stdout!.on('data',(chunk:Buffer)=>{
   size+=chunk.length;
   if(!this.#approved||size>48*1024*1024){this.close();return;}
   chunks.push(chunk);
  });
  child.once('close',code=>{
   if(code===0&&this.#approved&&!this.#closed)this.#output.resolve(Buffer.concat(chunks));
   this.close();
  });
  child.once('message',value=>{
   if(value===null){this.#checked.resolve(undefined);this.close();return;}
   if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value)){this.close();return;}
   this.#fingerprint=value;
   this.#checked.resolve(value);
  });
 }

 async #validate(record:PreviewRecord){
  if(this.#closed||this.#sent)throw Error('Renderer unavailable');
  if(!this.#child)this.warm(record.sections.reduce((size,s)=>size+s.payloadText.length,0)>=2_000_000);
  this.#sent=true;
  this.#child!.send(record,error=>{if(error)this.close();});
  return this.#checked.promise;
 }

 #view?:{page:number;sequence:number};
 #wake:(()=>void)|undefined;
 #defer:NodeJS.Timeout|undefined;

 // A page hint can prioritize the next interval but cannot approve layout,
 // change the requested content, or resume a different child.
 view(page:number,sequence:number){
  if(this.#closed||!Number.isSafeInteger(page)||page<1||page>2000||
     !Number.isSafeInteger(sequence)||sequence<0||
     (this.#view?sequence<=this.#view.sequence:sequence!==0))return false;
  this.#view={page,sequence};
  this.#wake?.();
  return true;
 }

 #schedule(child:ChildProcess){
  // Budget the total requested delay independently of page count.
  let remaining=200;
  let closedPages=0,waiting=false;
  child.on('message',packet=>{
   const step=packet as {kind?:string;pages?:number};
   const pages=step?.pages;
   if(this.#closed)return;
   if(waiting||step?.kind!=='layout-paused'||typeof pages!=='number'||
      !Number.isSafeInteger(pages)||pages<=closedPages||pages>=2000){
    this.close();return;
   }
   closedPages=pages;
   waiting=true;
   const horizon=()=>Math.min(2000,(this.#view?.page??0)+1);
   const resume=()=>{
    this.#wake=undefined;
    this.#defer=undefined;
    if(this.#closed)return;
    if(!child.connected){this.close();return;}
    waiting=false;
    // Stop at the read-ahead boundary. Further work is sequential and
    // bounded to eight pages between opportunities to cancel or reprioritize.
    const until=pages<horizon()?Math.min(pages+8,horizon()):Math.min(pages+8,2000);
    child.send({kind:'layout-resume',pages,...(this.#view?{until}:{})},error=>{if(error)this.close();});
   };
   if(!this.#view||pages<horizon()||!remaining){setImmediate(resume);return;}
   const delay=Math.min(8,remaining);
   remaining-=delay;
   this.#defer=setTimeout(resume,delay);
   this.#wake=()=>{
    if(pages>=horizon())return;
    clearTimeout(this.#defer);
    this.#wake=undefined;
    setImmediate(resume);
   };
  });
 }

 async layout(revision:number,fingerprint:string,trial:unknown,snapshot:unknown,importLayout:unknown,sliced=false,windowed=false){
  if(this.#closed||!this.#child||this.#approved||!this.#fingerprint||this.#fingerprint!==fingerprint)
   throw Error('Unverified preview');
  this.#approved=true;
  clearTimeout(this.#timer);
  this.#timer=setTimeout(()=>this.close(),110000);
  // The template is already in the renderer. Only send the approved inputs.
  if(sliced)this.#schedule(this.#child);
  // Pin the target only after revision and font checks. No page cache or
  // suspended renderer survives the response.
  const page=sliced&&windowed?this.#view?.page:undefined;
  this.#child.stdin!.end(JSON.stringify({revision,fingerprint,trial,snapshot,importLayout,
   ...(sliced?{sliced:true}:{}),...(page?{windowIndex:page-1}:{})}));
  const bytes=await this.#output.promise;
  return JSON.parse(bytes.toString('utf8'));
 }

 close(){
  if(this.#closed)return;
  this.#closed=true;
  clearTimeout(this.#defer);
  this.#wake=undefined;
  clearTimeout(this.#timer);
  const error=Error('Renderer unavailable');
  this.#checked.reject(error);
  this.#output.reject(error);
  const child=this.#child;
  if(child&&child.exitCode===null&&child.signalCode===null)child.kill();
 }
}
