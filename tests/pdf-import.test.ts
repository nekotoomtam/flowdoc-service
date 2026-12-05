import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import {generateDraft,buildRequest,importResult,openAiResult} from '../runtime/pdf-import/import.mjs';

const core = vi.hoisted(()=>({
 validateTemplate:vi.fn(),
 prepareGeneration:vi.fn(),
 composeDocument:vi.fn(),
}));
vi.mock('@flowdoc/core',()=>core);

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
 it('sends only the extracted measurements when the caller omits the PDF',()=>{
  const request=buildRequest('configured-model',identity,undefined,{pages:[{originalPage:3}]},'general rules');
  expect(request.input[0].content).toEqual([
   {type:'input_text',text:expect.stringContaining('"originalPage":3')},
  ]);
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
  expect(request.instructions).toContain('Do not infer headerBottom from insideHorizontal');
  expect(request.instructions).toContain('Page counter capability of the installed Core:');
  expect(request.instructions).toContain('A repeated Page 1 of 1');
  expect(request.instructions).not.toContain('In this build system-page-field is unsupported in band table cells');
  expect(request.instructions).toContain(useCatalog?'including a merged cell':'keep the position as editable source text');
  expect(request.instructions).toContain('Do not put a textStyles wrapper inside styles');
  expect(request.instructions).toContain('In header and footer text blocks, use props.textStyleId only');
  if(!useCatalog)expect(request.instructions).toContain('Never put a system-page-field or compact pageFieldLayout in a band table cell or frame');
  expect(request.instructions).toContain('props.pageFieldLayout:"compact"');
  const profile=request.instructions.split('Host font profile:').at(-1);
  expect(profile).toContain('schemaVersion '+(useCatalog?2:1));
  if(useCatalog){expect(profile).toContain(releaseId);expect(profile).not.toContain('private-file-path');}
  return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(raw)}]}]});
 });
 vi.stubGlobal('fetch',fetch);
 const validTemplate={fingerprint:'fixture'};
 const preparedInput={prepared:'fixture'};
 core.validateTemplate.mockReset().mockReturnValueOnce({ok:useCatalog}).mockReturnValueOnce({ok:true,value:validTemplate});
 core.prepareGeneration.mockReset().mockReturnValueOnce({ok:true,value:preparedInput});
 core.composeDocument.mockReset().mockReturnValueOnce({ok:true});
 try{
  const draft=await generateDraft({pdf:Buffer.from('%PDF'),identity,evidence:{},model:'test',key:'fixture',receiptPath:join(dir,'receipt.json'),
   fontReleases:useCatalog?[{releaseId,familyName:'Fixture',faces:[face],path:'private-file-path'}]:undefined});
  expect(draft).toEqual(raw);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(core.validateTemplate).toHaveBeenNthCalledWith(1,expect.objectContaining({
   sections:[expect.objectContaining({header:expect.objectContaining({
    fragment:expect.objectContaining({nodes:expect.objectContaining({
     merged:expect.objectContaining({props:expect.objectContaining({rowSpan:2}),childIds:['counter']}),
    })}),
   })})],
  }));
  expect(core.validateTemplate).toHaveBeenNthCalledWith(2,definition);
  expect(core.prepareGeneration).toHaveBeenCalledWith(validTemplate,sampleRequest);
  expect(core.composeDocument).toHaveBeenCalledWith(validTemplate,preparedInput);
 }finally{vi.unstubAllGlobals();await rm(dir,{recursive:true,force:true});}
});

it.each([
 ['definition','INVALID_TEMPLATE','sections[0].header'],
 ['sample data','INVALID_INPUT','sections[0].data'],
 ['composition','INVALID_TEMPLATE','sections[0]'],
])('rejects an API draft that fails Core %s without retrying',async (stage,code,path)=>{
 const dir=await mkdtemp(join(tmpdir(),'flowdoc-import-invalid-'));
 const receiptPath=join(dir,'receipt.json');
 const failed={ok:false,issues:[{code,path}]};
 const validated={ok:true,value:{fingerprint:'fixture'}};
 const prepared={ok:true,value:{prepared:'fixture'}};
 core.validateTemplate.mockReset().mockReturnValueOnce({ok:false}).mockReturnValueOnce(stage==='definition'?failed:validated);
 core.prepareGeneration.mockReset().mockReturnValueOnce(stage==='sample data'?failed:prepared);
 core.composeDocument.mockReset().mockReturnValueOnce(stage==='composition'?failed:{ok:true});
 const fetch=vi.fn(async ()=>Response.json({
  status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(raw)}]}],
 }));
 vi.stubGlobal('fetch',fetch);
 try{
  await expect(generateDraft({pdf:Buffer.from('%PDF'),identity,evidence:{},model:'test',key:'fixture',receiptPath}))
   .rejects.toThrow('Generated draft failed Core '+stage+': '+code+' '+path);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(await readFile(receiptPath,'utf8')).status).toBe('completed');
 }finally{vi.unstubAllGlobals();await rm(dir,{recursive:true,force:true});}
});
