import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serialize} from 'node:v8';
import {validateTemplate,type TemplateDefinition} from '@flowdoc/core';

// Keep small previews on the regular path. Count only top-level table row
// references so deciding where to validate never requires walking every cell.
export function largePreview(definition:TemplateDefinition){
 if(!Array.isArray(definition?.sections))return false;
 let rows=0;
 for(const section of definition.sections){
  if(section?.source?.kind!=='authored')continue;
  const fragment=section.source.fragment;
  if(!Array.isArray(fragment?.rootIds))continue;
  for(const id of fragment.rootIds){
   const block=fragment.nodes?.[id];
   if(block?.type==='table'&&Array.isArray(block.rowIds))rows+=block.rowIds.length;
   if(rows>=2000)return true;
  }
 }
 return false;
}

let busy=false;
const validator=fileURLToPath(new URL('./validatePreview.js',import.meta.url));

// The callback runs after the validator exits. Its temporary Core objects
// are gone before we start the renderer. Never queue a second copy to wait.
function isolatedFingerprint(bytes:Buffer):Promise<string|undefined>{
 return new Promise((resolve,reject)=>{
  const child=execFile(process.execPath,[validator],{
   env:{},windowsHide:true,timeout:30000,maxBuffer:4096
  },(error,stdout)=>{
   if(error)reject(error);
   else resolve(/^[a-f0-9]{64}$/.test(stdout)?stdout:undefined);
  });
  child.stdin!.on('error',()=>child.kill());
  child.stdin!.end(bytes);
 });
}

export async function previewFingerprint(definition:TemplateDefinition){
 if(!busy&&largePreview(definition)){
  busy=true;
  try{
   return await isolatedFingerprint(serialize(definition));
  }catch{
   // If the helper cannot run, require the same Core validation in-process.
  }finally{busy=false;}
 }
 const checked=validateTemplate(definition);
 return checked.ok?checked.value.fingerprint:undefined;
}
