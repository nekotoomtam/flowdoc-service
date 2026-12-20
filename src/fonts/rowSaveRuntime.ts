import {loadBundledResources} from '@flowdoc/core';
import {constants} from 'node:fs';
import {access,readFile,realpath,stat,writeFile} from 'node:fs/promises';
import {delimiter,dirname,isAbsolute,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

type Options=Parameters<typeof loadBundledResources>[0];
type Success=Extract<Awaited<ReturnType<typeof loadBundledResources>>,{ok:true}>;
type Checked={key:string;until:number;base:Omit<Success['value'],'tempRoot'>};

// Record logical and resolved identities, including same-size replacements.
// This is an invalidation hint. Only Core can establish a successful check.
async function stamp(path:string,root?:string){
 const target=await realpath(path);
 if(root&&!target.startsWith(root+sep))throw Error('Untracked resource');
 const f=await stat(target,{bigint:true});
 if(!f.isFile())throw Error('Expected file');
 return [path,target,f.dev,f.ino,f.size,f.mtimeNs,f.ctimeNs].map(String);
}
async function executable(name:string){
 if(isAbsolute(name))return stamp(name);
 if(name.includes(sep))return stamp(resolve(name));
 for(const dir of process.env.PATH?.split(delimiter)??[]){
  const path=resolve(dir,name);
  try{await access(path,constants.X_OK);}catch{continue;}
  return stamp(path);
 }
 throw Error('Executable unavailable');
}
async function identity(python:string){
 try{
  const root=dirname(dirname(fileURLToPath(import.meta.resolve('@flowdoc/core'))));
  const manifest=join(root,'resources.json');
  const info=await stamp(manifest,root);
  const files:unknown=JSON.parse(await readFile(manifest,'utf8')).resources;
  if(!Array.isArray(files)||!files.length||files.length>32)return;
  const resources=await Promise.all(files.map(async entry=>{
   const path=resolve(root,entry.path);
   if(!path.startsWith(root+sep))throw Error('Untracked resource');
   return stamp(path,root);
  }));
  const {PATH,PYTHONHOME,PYTHONPATH,VIRTUAL_ENV,LD_LIBRARY_PATH}=process.env;
  return JSON.stringify([info,resources,python,await executable(python),process.cwd(),PATH,PYTHONHOME,PYTHONPATH,VIRTUAL_ENV,LD_LIBRARY_PATH]);
 }catch{return undefined;}
}

// One process-local descriptor, never user bindings, file bytes, temp paths
// or permission decisions. Limit the life of checks behind Python wrappers.
export function createRowRuntime(keyOf=identity,now=()=>performance.now()){
 let checked:Checked|undefined;
 return async function rowRuntime(options:Options):ReturnType<typeof loadBundledResources>{
  const key=await keyOf(options.pythonExecutable);
  const hit=checked;
  if(key&&hit?.key===key&&now()<hit.until){
   // The caller always owns a fresh mkdtemp directory and removes it in finally.
   await writeFile(join(options.tempRoot,'write-check'),'ok',{flag:'wx'});
   return {ok:true,value:{...structuredClone(hit.base),tempRoot:options.tempRoot},warnings:[]};
  }
  checked=undefined;
  const result=await loadBundledResources(options);
  if(result.ok&&key&&await keyOf(options.pythonExecutable)===key){
   const {tempRoot,...base}=result.value;
   checked={key,until:now()+30_000,base:structuredClone(base)};
  }
  return result;
 };
}
export const rowSaveRuntime=createRowRuntime();
