import {mkdtemp,readFile,copyFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

// node preview-build.mjs <Editor checkout> <locally available Service image> [output tag]
const [editor,serviceImage,tag='flowdoc-company-preview:local']=process.argv.slice(2);
if(!editor||!serviceImage)throw Error('Supply the built Editor checkout and the Service runtime image');
const here=fileURLToPath(new URL('.',import.meta.url)),service=resolve(here,'../..');
const context=await mkdtemp(join(tmpdir(),'flowdoc-company-preview-'));
try{
  const out=join(context,'renderer');await mkdir(out);
  const manifest=join(service,'vendor','manifest.json'),vendor=JSON.parse(await readFile(manifest));
  await copyFile(manifest,join(context,'vendor.json'));await copyFile(manifest,join(out,'vendor.json'));
  await copyFile(join(service,'vendor',vendor.file),join(context,'core.tgz'));
  await copyFile(join(here,'preview.Dockerfile'),join(context,'Dockerfile'));
  for(const name of ['preview-worker.mjs','preview-page.mjs'])await copyFile(join(here,name),join(out,name));
  for(const name of ['preview-glyph-paths.py','trial-preview-bindings.mjs','trial-engine-layout.mjs','trial-preview-images.mjs','trial-export.mjs','section-backgrounds.mjs'])
    await copyFile(join(editor,'scripts',name),join(out,name));
  await copyFile(join(editor,'dist/preview-watermark-runtime.cjs'),join(out,'preview-watermark-runtime.cjs'));
  execFileSync('docker',['build','--pull=false','--network=none','--build-arg','SERVICE_IMAGE='+serviceImage,'--build-arg','CORE_SHA256='+vendor.sha256,'-t',tag,context],{stdio:'inherit'});
}finally{await rm(context,{recursive:true,force:true});}
