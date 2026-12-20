import {test} from 'vitest';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import Fastify from 'fastify';
import {cachePreviewAsset} from '../trials/permission/preview-static-cache.mjs';

const bytes=Buffer.from('static file');
const version='?v='+createHash('sha256').update(bytes).digest('hex');
const worker='/assets/preview-layout-worker-a1b2C3_d.js';

test('only the hashed worker and explicitly allowed versioned assets can enter the private HTTP cache',async t=>{
  const server=Fastify();
  t.onTestFinished(()=>server.close());
  server.addHook('onRequest',async(req,reply)=>{reply.header('Cache-Control','no-store');});
  server.all('/*',async(req,reply)=>{
    reply.code(Number(req.headers['x-test-status']||200));
    cachePreviewAsset(req,reply,bytes);
    return reply.send(bytes);
  });
  const check=async(url,enabled=false,method='GET',status=200)=>{
    const r=await server.inject({url,method,headers:{'x-test-status':String(status)}});
    assert.equal(r.statusCode,status);
    assert.equal(r.headers['cache-control'],enabled?'private, max-age=300':'no-store',url);
    assert.equal(r.headers.vary,enabled?'Cookie':undefined);
  };
  await check(worker,true);
  for(const file of ['core.mjs','flowdoc_text_engine.js','flowdoc_text_engine_bg.wasm','outlines.json',
    'outlines-300.json','outlines-400.json','outlines-font-bold.json','outlines-font-italic.json','outlines-font-bold-italic.json']){
    const url='/worker-engine/'+file;
    await check(url+version,true);
    await check(url);
    await check(url+'?v='+'1'.repeat(64));
    await check(url+version+'&other=1');
  }
  for(const url of [worker+'?x=1','/assets/preview-layout-worker.js','/assets/other-12345678.js',
    '/worker-engine/outlines-700.json'+version,'/worker-engine/outlines-unknown.json'+version,
    '/worker-engine/THIRD-PARTY-NOTICES.txt'+version,'/worker-engine/manifest.json'+version,'/worker-engine/font.ttf'+version,
    '/api/editor-phase1/drafts/demo'+version,'/phase1-editor.html'])await check(url);
  for(const status of [401,403,404,500])await check(worker,false,'GET',status);
  await check(worker,false,'POST');
});
