import {it,expect} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {personalBodyColumnsReady,personalLayoutCapabilities} from '../trials/permission/personal-body-columns.mjs';

it('keeps personal column authoring off unless the worker and export renderer match',async()=>{
  const dist=await mkdtemp(join(tmpdir(),'personal-columns-'));
  const env={FLOWDOC_PERSONAL_BODY_COLUMNS:'1',PERMISSION_DOCUMENT_SCOPES:'1'};
  const enabled=(settings=env,ready=true)=>personalBodyColumnsReady(dist,async()=>ready,settings);
  try{
    const manifest=JSON.parse(await readFile(new URL('../vendor/manifest.json',import.meta.url),'utf8'));
    const dir=join(dist,'worker-engine');
    const worker=(commit,version=manifest.version)=>writeFile(join(dir,'manifest.json'),
      JSON.stringify({coreCommit:commit,coreVersion:version}));
    expect(await enabled()).toBe(false);
    await mkdir(dir);
    const capabilities=()=>personalLayoutCapabilities(dist,async()=>true,env);
    await worker('0'.repeat(40));
    expect(await capabilities()).toBe(false);
    expect(await enabled()).toBe(false);
    await worker(manifest.sourceCommit,'other');
    expect(await enabled()).toBe(false);
    await worker(manifest.sourceCommit);
    expect(await enabled({...env,FLOWDOC_PERSONAL_BODY_COLUMNS:'0'})).toBe(false);
    expect(await enabled({...env,PERMISSION_DOCUMENT_SCOPES:'0'})).toBe(false);
    expect(await enabled(env,false)).toBe(false);
    expect(await enabled()).toBe(true);
    expect(await capabilities()).toEqual({tablePosition:true,columnTables:true});
  }finally{
    await rm(dist,{recursive:true,force:true});
  }
});
