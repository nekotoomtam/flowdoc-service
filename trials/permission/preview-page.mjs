import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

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
export function projectOriginalPage(cache,index){
  const {commands,images,...page}=cache.draw.pages[index];
  const glyphs=Object.create(null);
  const lines=commands.map(command=>{
    const {text,bounds,fontId,fontSizePt,baselineOffsetPt,color,glyphs:run}=command;
    const [units,paths]=cache.paths[fontId];
    const font=cache.fonts.indexOf(fontId), scale=fontSizePt/units;
    let advance=0;
    const glyphUses=[];
    for(const g of run){
      const d=paths[g.glyphId], key='g'+font+'-'+g.glyphId;
      if(d){glyphs[key]=d;glyphUses.push([key,bounds.xPt+advance+g.offsetXPt,bounds.yPt+baselineOffsetPt-g.offsetYPt]);}
      advance+=g.advancePt;
    }
    const owner=cache.bindings?.lines.get(command);
    let edit;
    if(owner){
      let x=0;
      const clusters=run.map(g=>{
        const cluster=[x,owner.blank?0:owner.start+g.clusterStartOffset,owner.blank?0:owner.start+g.clusterEndOffset];
        x+=g.advancePt;return cluster;
      });
      edit={...owner,clusters,...cache.bindings.tab.get(owner.occurrence)};
    }
    return {text,...bounds,fontSizePt,baselineOffsetPt,color,scale,glyphUses,...(cache.sources?{sourceId:cache.sources[command.nodeId]?.sourceId}:{}),...(edit?{edit}:{})};
  });
  return {...page,sampleImages:images??[],glyphs,lines,formMarks:cache.bindings?.formMarks[index]};
}
