import {createHash} from 'node:crypto';

const worker=/^\/assets\/preview-layout-worker-[\w-]{8,}\.js$/;
const engine=/^\/worker-engine\/([\w.-]+)\?v=([a-f0-9]{64})$/;
const assets=new Map([
  ['core.mjs','text/javascript'],['flowdoc_text_engine.js','text/javascript'],
  ['flowdoc_text_engine_bg.wasm','application/wasm'],
  // Older Editor bundles request the combined file.
  ['outlines.json','application/json'],
  ...['300','400','font-bold','font-italic','font-bold-italic'].map(key=>['outlines-'+key+'.json','application/json']),
]);
export function previewEngineType(name){return assets.get(name);}

// Called only after the session gate and a successful read of a static asset.
// Unversioned requests and errors retain the server's no-store default.
export function cachePreviewAsset(req,reply,bytes){
  if(req.method!=='GET'||reply.statusCode!==200)return;
  if(!worker.test(req.url)){
    const match=engine.exec(req.url);
    if(!match||!previewEngineType(match[1])||createHash('sha256').update(bytes).digest('hex')!==match[2])return;
  }
  reply.header('Cache-Control','private, max-age=300');
  reply.header('Vary','Cookie');
}
