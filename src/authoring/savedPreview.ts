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

 // The child waits on this connection with its own cursor. Never accept
 // continuations from HTTP or move one between requests or renderer jobs.
 #schedule(child:ChildProcess){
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
   // Leave an event-loop turn for cancellation and other API work.
   setImmediate(()=>{
    if(this.#closed)return;
    if(!child.connected){this.close();return;}
    waiting=false;
    child.send({kind:'layout-resume',pages},error=>{if(error)this.close();});
   });
  });
 }

 async layout(revision:number,fingerprint:string,trial:unknown,snapshot:unknown,importLayout:unknown,sliced=false){
  if(this.#closed||!this.#child||this.#approved||!this.#fingerprint||this.#fingerprint!==fingerprint)
   throw Error('Unverified preview');
  this.#approved=true;
  clearTimeout(this.#timer);
  this.#timer=setTimeout(()=>this.close(),110000);
  // The template is already in the renderer. Only send the approved inputs.
  if(sliced)this.#schedule(this.#child);
  this.#child.stdin!.end(JSON.stringify({revision,fingerprint,trial,snapshot,importLayout,...(sliced?{sliced:true}:{})}));
  const bytes=await this.#output.promise;
  return JSON.parse(bytes.toString('utf8'));
 }

 close(){
  if(this.#closed)return;
  this.#closed=true;
  clearTimeout(this.#timer);
  const error=Error('Renderer unavailable');
  this.#checked.reject(error);
  this.#output.reject(error);
  const child=this.#child;
  if(child&&child.exitCode===null&&child.signalCode===null)child.kill();
 }
}
