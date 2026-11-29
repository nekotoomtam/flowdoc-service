import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import {generateDraft,buildRequest,importResult,openAiResult} from '../runtime/pdf-import/import.mjs';

const identity={docKey:'pdf-import-test',templateId:'draft-external',assets:{asset1:'asset-placeholder'}};
const definition={docKey:identity.docKey,templateId:identity.templateId,nodeModelVersion:20};
const sampleRequest={docKey:identity.docKey,data:{photo:identity.assets.asset1}};
const raw={definition,sampleRequest,assetBindings:identity.assets,limitations:['Render to confirm the placement.']};

describe('PDF Import request',()=>{
 it('sends the selected PDF, measurements, and stable identity without storing the response server-side',()=>{
  const request=buildRequest('configured-model',identity,Buffer.from('%PDF-1.7'),{pages:[{originalPage:3}]},'general rules');
  expect(request.store).toBe(false);
  expect(request.model).toBe('configured-model');
  expect(request.instructions).toContain('general rules');
  expect(request.input[0].content[0].text).toContain('originalPage');
  expect(request.input[0].content[1].file_data).toBe('data:application/pdf;base64,JVBERi0xLjc=');
 });
 it('rejects incomplete or unrelated results and does not normalize unsafe texts',()=>{
  expect(()=>openAiResult({status:'incomplete',output:[]},identity)).toThrow(/incomplete/);
  expect(()=>importResult({...raw,definition:{...definition,templateId:'some-draft'}},identity)).toThrow(/identity/);
  expect(()=>importResult({...raw,sampleRequest:{...sampleRequest,bad:'\u0000'}},identity)).toThrow(/control/);
 });
 it('returns the model output as generated',()=>{
  const answer={status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(raw)}]}]};
  expect(openAiResult(answer,identity)).toEqual(raw);
 });
});

it.each([false,true])('composes the host font profile and band geometry rules (catalog=%s)',async useCatalog=>{
 const dir=await mkdtemp(join(tmpdir(),'flowdoc-import-font-'));
 const face={weight:400,style:'normal'};
 const releaseId='94169537-50b6-40e7-9f80-ce7414b5688e';
 const fetch=vi.fn(async (_url:unknown,options:{body:string})=>{
  const request=JSON.parse(options.body);
  expect(request.instructions).toContain('offset:{value:D,unit:"pt"}');
  expect(request.instructions).toContain('sum of serialized column widths');
  const profile=request.instructions.split('Host font profile:').at(-1);
  expect(profile).toContain('schemaVersion '+(useCatalog?2:1));
  if(useCatalog){expect(profile).toContain(releaseId);expect(profile).not.toContain('private-file-path');}
  return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(raw)}]}]});
 });
 vi.stubGlobal('fetch',fetch);
 try{
  await generateDraft({pdf:Buffer.from('%PDF'),identity,evidence:{},model:'test',key:'fixture',receiptPath:join(dir,'receipt.json'),
   fontReleases:useCatalog?[{releaseId,familyName:'Fixture',faces:[face],path:'private-file-path'}]:undefined});
  expect(fetch).toHaveBeenCalledTimes(1);
 }finally{vi.unstubAllGlobals();await rm(dir,{recursive:true,force:true});}
});
