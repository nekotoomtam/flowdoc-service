import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadBundledResources} from '@flowdoc/core';
import {createRowRuntime} from '../dist/fonts/rowSaveRuntime.js';
import {resolveFontReadiness} from '../dist/fonts/readiness.js';

vi.mock('@flowdoc/core',async source=>({...await source(),loadBundledResources:vi.fn()}));
let root;
const loaded=options=>({ok:true,value:{...options,fonts:[]},warnings:[]});
const missing={ok:false,issues:[{code:'RESOURCE_UNAVAILABLE',path:'runtime'}],warnings:[]};
async function options(){
 return {pythonExecutable:process.execPath,tempRoot:await mkdtemp(join(root,'temp-'))};
}
beforeEach(async()=>{
 root=await mkdtemp(join(tmpdir(),'row-runtime-'));
 loadBundledResources.mockReset().mockImplementation(async opt=>loaded(opt));
});
afterEach(async()=>{
 vi.unstubAllEnvs();
 await rm(root,{recursive:true,force:true});
});
it('bounds successful checks by age and identity and does not share mutable paths',async()=>{
 let clock=0,key='A';
 const get=createRowRuntime(async()=>key,()=>clock);
 const a=await get(await options());
 a.value.fonts.push('mutated');
 clock=29_999;
 const next=await options();
 const b=await get(next);
 expect(b.value).toEqual({...next,fonts:[]});
 expect(loadBundledResources).toHaveBeenCalledTimes(1);
 clock=30_000;
 await get(await options());
 key='B';
 await get(await options());
 expect(loadBundledResources).toHaveBeenCalledTimes(3);
 key=undefined;
 await get(await options());
 await get(await options());
 expect(loadBundledResources).toHaveBeenCalledTimes(5);
});
it('retries after failure and refuses to reuse a check spanning a file change',async()=>{
 const keys=['a','a','b','b','b','b'];
 const get=createRowRuntime(async()=>keys.shift());
 loadBundledResources.mockResolvedValueOnce(missing);
 expect((await get(await options())).ok).toBe(false);
 for(let i=0;i<3;i++)expect((await get(await options())).ok).toBe(true);
 expect(loadBundledResources).toHaveBeenCalledTimes(3);
});
it('keeps a fresh writable directory on reuse and separates simultaneous saves',async()=>{
 const get=createRowRuntime(async()=>'key');
 await get(await options());
 const dirs=await Promise.all([options(),options()]);
 const results=await Promise.all(dirs.map(get));
 expect(results.map(x=>x.value.tempRoot)).toEqual(dirs.map(x=>x.tempRoot));
 expect(loadBundledResources).toHaveBeenCalledTimes(1);
 await expect(get({pythonExecutable:process.execPath,tempRoot:join(root,'missing')})).rejects.toBeDefined();
});
it('revalidates runtime on executable replacement or disappearance',async()=>{
 const path=join(root,'local-python'),get=createRowRuntime();
 const run=async()=>get({...await options(),pythonExecutable:path});
 await writeFile(path,'version 1');
 await run();await run();
 expect(loadBundledResources).toHaveBeenCalledTimes(1);
 await writeFile(path,'another version');
 await run();
 expect(loadBundledResources).toHaveBeenCalledTimes(2);
 await rm(path);
 loadBundledResources.mockResolvedValueOnce(missing);
 expect((await run()).ok).toBe(false);
});
it('reuses only runtime, verifies current access, library font and license on each save',async()=>{
 vi.stubEnv('PYTHON_EXECUTABLE',process.execPath);
 const pkg=new URL('../node_modules/@flowdoc/core/',import.meta.url);
 const {resources}=JSON.parse(await readFile(new URL('resources.json',pkg),'utf8'));
 await mkdir(join(root,'assets'));
 async function asset(id){
  const f=resources.find(a=>a.id===id),storageKey=f.sha256+'.bin',path=join(root,'assets',storageKey);
  const bytes=await readFile(new URL(f.path,pkg));
  await writeFile(path,bytes);
  return {sha256:f.sha256,storageKey,path,bytes};
 }
 const font=await asset('font-regular'),license=await asset('font-license');
 const releaseId='11111111-1111-4111-8111-111111111111';
 const style={font:{kind:'library',releaseId,weight:400,style:'normal'}};
 const definition={schemaVersion:2,styles:{heading:style,body:style}};
 let state='active';
 const query=vi.fn(async sql=>{
  if(sql.includes('AS font_releases'))return {rows:[{state,ever_activated_at:true}]};
  if(sql.includes('f.asset_id'))return {rows:[{id:releaseId,asset_id:releaseId,sha256:font.sha256,storage_key:font.storageKey,
   parsed_metadata:{coverage:[]},metadata:{licenseAssetIds:[releaseId]}}]};
  if(sql.includes('license-text'))return {rows:[{id:releaseId,sha256:license.sha256,storageKey:license.storageKey}]};
  throw Error('unexpected query');
 });
 const check=async(rowSave=true)=>resolveFontReadiness({query},definition,'a'.repeat(64),null,undefined,root,{rowSave});
 const result=await check();
 expect(result.readiness.status).toBe('ready');
 expect(result.snapshot.bindings.map(x=>x.styleId)).toEqual(['heading','body']);
 expect(query).toHaveBeenCalledTimes(3);
 expect((await check()).readiness.status).toBe('ready');
 expect(query).toHaveBeenCalledTimes(6);
 expect(loadBundledResources).toHaveBeenCalledTimes(1);
 state='retired';
 expect((await check()).readiness.issues[0].code).toBe('FONT_REFERENCE_NOT_RETAINED');
 state='active';
 for(const a of [font,license]){
  await writeFile(a.path,Buffer.alloc(a.bytes.length));
  expect((await check()).readiness.status).toBe('incomplete');
  await writeFile(a.path,a.bytes);
  expect((await check()).readiness.status).toBe('ready');
 }
 expect(loadBundledResources).toHaveBeenCalledTimes(1);
 await check(false);await check(false);
 expect(loadBundledResources).toHaveBeenCalledTimes(3);
});
