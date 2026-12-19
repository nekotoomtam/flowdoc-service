import {createHash} from 'node:crypto';

const worker=/^\/assets\/preview-layout-worker-[\w-]{8,}\.js$/;
const engine=/^\/worker-engine\/(?:core\.mjs|flowdoc_text_engine\.js|flowdoc_text_engine_bg\.wasm|outlines\.json)\?v=([a-f0-9]{64})$/;

// Called only after the session gate and a successful read of a static asset.
// Unversioned requests and errors retain the server's no-store default.
export function cachePreviewAsset(req,reply,bytes){
  if(req.method!=='GET'||reply.statusCode!==200)return;
  if(!worker.test(req.url)){
    const match=engine.exec(req.url);
    if(!match||createHash('sha256').update(bytes).digest('hex')!==match[1])return;
  }
  reply.header('Cache-Control','private, max-age=300');
  reply.header('Vary','Cookie');
}
