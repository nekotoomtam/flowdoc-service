import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

// Same JSON array bytes as the original layout hash, one plain page at a time.
export function hashPages(pages){
  const hash=createHash('sha256').update('[');
  for(let i=0;i<pages.length;i++){
    if(i)hash.update(',');
    hash.update(JSON.stringify(pages[i])??'null');
  }
  return hash.update(']').digest('hex');
}

// A worker handles one render, so only request outlines used by that document.
export function glyphPaths(draw,resources){
  const used=new Map();
  for(const page of draw.pages)for(const line of page.commands){
    if(!used.has(line.fontId))used.set(line.fontId,new Set());
    for(const glyph of line.glyphs)used.get(line.fontId).add(glyph.glyphId);
  }
  const faces=resources.fonts.filter(font=>used.has(font.id))
    .map(font=>[font.id,font.path,[...used.get(font.id)]]);
  return new Promise((resolve,reject)=>{
    const proc=execFile(resources.pythonExecutable,[fileURLToPath(new URL('./preview-glyph-paths.py',import.meta.url))],
      {encoding:'utf8',maxBuffer:8*1024*1024,timeout:20000},(error,stdout)=>{
        if(error)return reject(error);
        try{resolve(JSON.parse(stdout));}catch(error){reject(error);}
      });
    proc.stdin.on('error',reject);
    proc.stdin.end(JSON.stringify(faces));
  });
}
