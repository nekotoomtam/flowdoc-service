import {readFile} from 'node:fs/promises';
import Fastify from 'fastify';
import {validateTemplate} from '@flowdoc/core';
import {expect,it,vi} from 'vitest';
import {createFontPreflightGate} from '../dist/fonts/preflight-gate.js';
import {registerEzySuiteApi} from '../dist/http/ezysuite-api.js';
import {loadTemplate} from '../dist/templates/registry.js';

vi.mock('../dist/templates/registry.js',()=>({loadTemplate:vi.fn()}));

it('uses the supplied font gate and PDF renderer when worker isolation is required',async()=>{
 const template=validateTemplate(await readFile(new URL('../examples/area-document-template.json',import.meta.url),'utf8'));
 expect(template.ok).toBe(true);
 const definition=template.value.definition;
 const {data,sections}=JSON.parse(await readFile(new URL('../examples/area-document-request.json',import.meta.url),'utf8'));
 const workspace='98f62389-a2c6-40d5-8902-5c9e33ea2eab';
 const keyId='a2232575-84a4-43a6-8b1f-e354f410981f';
 vi.mocked(loadTemplate).mockResolvedValue({ok:true,value:{template:template.value,versionId:'version-one'},warnings:[]});
 const query=vi.fn(async sql=>{
  if(sql.includes('WITH key_context'))return {rows:[{company:'test-company',workspace_id:workspace,key_id:keyId,render_allowed:true}]};
  if(sql.includes('FROM template_versions v LEFT JOIN document_baselines'))return {rows:[{version:1,pinned:true}]};
  if(sql.includes('SELECT tpl_doc_key AS doc_key'))return {rows:[{doc_key:definition.docKey}]};
  if(sql.includes("to_regclass('font_reference_sets')"))return {rows:[{present:null}]};
  if(sql.includes('pg_try_advisory_xact_lock'))return {rows:[{locked:true}]};
  if(/^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/.test(sql))return {rows:[]};
  throw Error('Unexpected query in published PDF fixture');
 });
 const pool={query,connect:async()=>({query,release(){}})};
 const bytes=Buffer.from('%PDF-1.7\nfixture\n');
 const valid={ok:true,value:{bytes,mediaType:'application/pdf'},warnings:[]};
 const probe=vi.fn(async()=>({...valid,warnings:[{code:'PROBE_WARNING',path:'probe',message:'Only the probe saw this'}]}));
 const render=vi.fn(async()=>valid);
 const preflight=createFontPreflightGate(undefined,probe);
 const app=Fastify();
 // Fastify injection supplies rawHeaders but omits Node's headersDistinct getter.
 app.addHook('onRequest',async({raw})=>{
  const distinct={};
  for(let index=0;index<raw.rawHeaders.length;index+=2){
   const name=raw.rawHeaders[index].toLowerCase();
   (distinct[name]??=[]).push(raw.rawHeaders[index+1]);
  }
  Object.defineProperty(raw,'headersDistinct',{value:distinct});
 });
 vi.stubEnv('FLOWDOC_WORKER_ISOLATION','required');
 try{
  await app.register(registerEzySuiteApi,{pool,pdf:{render,preflight},offlineExport:true});
  const request={method:'POST',url:'/flowdoc/v1/templates/'+definition.templateId+'/render',
   headers:{authorization:'Bearer '+'local-test-credential'.repeat(2)},payload:{data,sections}};
  const output=await app.inject(request);
  expect(output.statusCode,output.statusCode===200?undefined:output.payload).toBe(200);
  expect(output.headers).toMatchObject({
   'content-type':'application/pdf','content-disposition':'attachment; filename="document.pdf"',
   'x-flowdoc-version':'1','x-flowdoc-warnings':'0','cache-control':'no-store'
  });
  expect(output.rawPayload).toEqual(bytes);
  expect(output.headers).not.toHaveProperty('x-flowdoc-warning-codes');
  expect(probe).toHaveBeenCalledTimes(1);
  expect(render).toHaveBeenCalledTimes(1);
  expect(probe.mock.invocationCallOrder[0]).toBeLessThan(render.mock.invocationCallOrder[0]);
  expect(probe.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
  expect(render.mock.calls[0][1]).toBeInstanceOf(AbortSignal);

  const missingContent={code:'FORMAT_CONTENT_OMITTED',path:'sections.private',message:'Private fixture text'};
  render.mockResolvedValueOnce({...valid,warnings:[missingContent,
    {code:'FORMAT_FRAME_NOT_SHOWN',path:'formats.private',message:'Private layout identifier'},missingContent]});
  const withWarnings=await app.inject(request);
  expect(withWarnings.statusCode).toBe(200);
  expect(withWarnings.headers).toMatchObject({
   'content-type':'application/pdf','x-flowdoc-warnings':'3',
   'x-flowdoc-warning-codes':'FORMAT_CONTENT_OMITTED,FORMAT_FRAME_NOT_SHOWN'
  });
  expect(withWarnings.rawPayload).toEqual(bytes);
  expect(JSON.stringify(withWarnings.headers)).not.toContain('private');

  render.mockResolvedValueOnce({...valid,warnings:Array.from({length:20},(_,i)=>({
   code:'WARNING_'+i+'_'.repeat(48),path:'fixture',message:'fixture'
  }))});
  const manyWarnings=await app.inject(request);
  expect(manyWarnings.statusCode).toBe(200);
  expect(manyWarnings.headers['x-flowdoc-warnings']).toBe('20');
  const codes=manyWarnings.headers['x-flowdoc-warning-codes'];
  expect(codes.length).toBeLessThanOrEqual(1024);
  expect(codes.split(',')).toContain('OTHER_WARNING');
  expect(manyWarnings.rawPayload).toEqual(bytes);

  render.mockRejectedValueOnce(Object.assign(new Error('Worker unavailable'),{code:'WORKER_BROKER_UNAVAILABLE'}));
  const unavailable=await app.inject(request);
  expect(unavailable.statusCode).toBe(503);
  expect(unavailable.headers).not.toHaveProperty('x-flowdoc-warnings');
  expect(unavailable.headers).not.toHaveProperty('x-flowdoc-warning-codes');
  expect(unavailable.json()).toEqual({code:'RENDER_UNAVAILABLE'});

  expect((await app.inject('/flowdoc/v1/templates')).statusCode).toBe(404);
  const spec=await app.inject('/flowdoc/v1/docs/json');
  expect(spec.statusCode).toBe(200);
  const document=spec.json();
  const operations=Object.values(document.paths).flatMap(path=>Object.values(path));
  expect(document.paths['/flowdoc/v1/templates']).toBeUndefined();
  expect(document.paths['/flowdoc/v1/context']).toBeUndefined();
  expect(Object.keys(document.paths).every(path=>path.startsWith('/flowdoc/v1/'))).toBe(true);
  expect(operations).toHaveLength(6);
  for(const operation of operations){
   expect(operation.security).toEqual([{serviceToken:[]}]);
   expect(operation.parameters?.find(p=>p.name==='x-flowdoc-tag')).toBeUndefined();
  }
  const search=document.paths['/flowdoc/v1/templates/search'].post;
  expect(search.requestBody.content['application/json'].schema.properties.limit).toMatchObject({
   type:'integer',minimum:1,maximum:100,default:25
  });
  expect(search.responses['200'].content['application/json'].schema.properties.items.items.required).toEqual([
   'templateId','docKey','name','isPublished'
  ]);
  const contract=document.paths['/flowdoc/v1/templates/{templateId}/render'].post.responses['200'];
  expect(contract.content['application/pdf'].schema).toEqual({type:'string',format:'binary'});
  expect(contract.headers).toMatchObject({
   'X-FlowDoc-Version':{schema:{type:'integer'}},
   'X-FlowDoc-Warnings':{schema:{type:'integer',minimum:0}},
   'X-FlowDoc-Warning-Codes':{schema:{type:'string',maxLength:1024}}
  });
 }finally{
  await app.close();
  await preflight.stop();
  vi.unstubAllEnvs();
 }
});
