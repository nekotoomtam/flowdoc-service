import {execFile} from 'node:child_process';
import {resolve} from 'node:path';

// The desktop lab runs on Windows, while the pinned Core ships a Linux runtime.
export function companyPdfRenderer(image){
  if(!/^sha256:[0-9a-f]{64}$/.test(image))throw Error('Expected an immutable local Service image');
  return async (imageInput,signal,fontSnapshot,fontRoot)=>{
    const args=['run','--rm','-i','--pull=never','--network=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--memory=1g','--cpus=2','--pids-limit=96',
      '--tmpfs','/tmp:rw,noexec,nosuid,size=384m','-e','FLOWDOC_RENDER_TEMP=/tmp'];
    if(fontSnapshot.bindings.length)args.push('--mount','type=bind,readonly,src='+resolve(fontRoot??'staging/fonts')+',dst=/fonts');
    const worker="if(require('./vendor/manifest.json').sha256!==process.argv[1])process.exit(1);import('./dist/jobs/render-child.js')";
    return new Promise(resolveResult=>{
      const process=execFile('docker',[...args,'--entrypoint','node',image,'-e',worker,fontSnapshot.rendererIdentity.sha256],
        {signal,timeout:120000,windowsHide:true,encoding:'buffer',maxBuffer:50*1024*1024},(err,bytes)=>{
          if(err||bytes.subarray(0,5).toString()!=='%PDF-')resolveResult({ok:false,issues:[{code:'RENDER_FAILED'}],warnings:[]});
          else resolveResult({ok:true,value:{bytes,mediaType:'application/pdf'},warnings:[]});
        });
      process.stdin.on('error',()=>{});
      process.stdin.end(JSON.stringify({mode:'document',imageInput,fontSnapshot,fontStorageRoot:'/fonts'}));
    });
  };
}
