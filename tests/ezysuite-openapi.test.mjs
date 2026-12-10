import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {registerEzySuiteApi} from '../dist/http/ezysuite-api.js';

it('exports the Workspace catalog and input contract without a render operation',async()=>{
 const app=Fastify();
 const pool={query:vi.fn(),connect:vi.fn()};
 try{
  await app.register(registerEzySuiteApi,{pool,offlineExport:true});
  const removed=[
   ['GET','/flowdoc/v1/templates'],
   ['GET','/flowdoc/v1/context'],
   ['POST','/flowdoc/v1/templates/template-one/render']
  ];
  for(const [method,url] of removed)expect((await app.inject({method,url})).statusCode).toBe(404);
  expect(pool.query).not.toHaveBeenCalled();
  expect(pool.connect).not.toHaveBeenCalled();

  const spec=await app.inject('/flowdoc/v1/docs/json');
  expect(spec.statusCode).toBe(200);
  const {paths}=spec.json();
  expect(Object.keys(paths)).toEqual([
   '/flowdoc/v1/templates/search',
   '/flowdoc/v1/template-catalog/summary',
   '/flowdoc/v1/templates/{templateId}',
   '/flowdoc/v1/templates/{templateId}/versions',
   '/flowdoc/v1/templates/{templateId}/schema'
  ]);
  for(const operation of Object.values(paths).flatMap(methods=>Object.values(methods))){
   expect(operation.security).toEqual([{serviceToken:[]}]);
   expect(operation.parameters?.some(parameter=>parameter.in==='header')).toBe(false);
  }
  const search=paths['/flowdoc/v1/templates/search'].post;
  expect(search.requestBody.content['application/json'].schema.properties.limit).toMatchObject({
   type:'integer',minimum:1,maximum:100,default:25
  });
  const searchShape=search.responses['200'].content['application/json'].schema;
  expect(searchShape.properties.items.items.required).toEqual(['templateId','docKey','name','isPublished']);
  const summary=paths['/flowdoc/v1/template-catalog/summary'].get.responses['200'].content['application/json'].schema;
  expect(summary.required).toEqual(['total','published','unpublished']);
  expect(Object.keys(summary.properties)).toEqual(summary.required);
  const schema=paths['/flowdoc/v1/templates/{templateId}/schema'].get;
  expect(schema.responses['409'].content['application/json'].schema.properties.code.enum).toEqual(['NO_PUBLISHED_VERSION']);
 }finally{
  await app.close();
 }
});
