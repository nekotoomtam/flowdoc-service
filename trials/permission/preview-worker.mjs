import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {validateTemplate,prepareGeneration,composeDocument,loadBundledResources,loadLibraryFonts} from '@flowdoc/core';
import {layoutPreview} from './trial-engine-layout.mjs';
import {trialImages} from './trial-preview-images.mjs';
import {markBlankDates,markBlankNumbers,markBlankRuns,previewInput,trialBindings} from './trial-preview-bindings.mjs';
import {createTrialExports} from './trial-export.mjs';
import {glyphPaths,projectOriginalPage} from './preview-page.mjs';
import {projectImportedLayout} from './layout-strokes.mjs';

class InputError extends Error{
  constructor(result){super('Invalid render input');this.issues=result.issues.slice(0,20).map(({code,path})=>({code,path}));}
}
function take(result){if(!result.ok)throw new InputError(result);return result.value;}
async function loadResources(snapshot){
  const base=take(await loadBundledResources({pythonExecutable:process.env.PYTHON_EXECUTABLE??'python',tempRoot:'/tmp'}));
  for(const expected of snapshot.legacy){
    if(!base.fonts.some(f=>f.id===expected.id&&f.sha256===expected.sha256))throw new InputError({issues:[{code:'FONT_ASSET_HASH_MISMATCH',path:'font'}]});
  }
  if(!snapshot.bindings.length)return base;
  const dir=process.env.FLOWDOC_PREVIEW_FONT_DIR;
  const local=asset=>{
    if(!dir||!/^[a-f0-9]{64}$/.test(asset.sha256)||asset.storageKey!==asset.sha256+'.bin')throw Error('Invalid font binding');
    return {...asset,path:join(dir,asset.storageKey)};
  };
  const faces=new Map(snapshot.bindings.map(f=>[f.faceId,{...local(f),licenses:f.licenses.map(local)}]));
  return take(await loadLibraryFonts(base,[...faces.values()]));
}
async function render({draft,body,operation,snapshot,importLayout}){
  const resourcesFor=()=>loadResources(snapshot);
  if(operation==='export'){
    const projectPdfBorders=importLayout?((pages,sections)=>{
      const projected=projectImportedLayout(importLayout,pages,sections);
      return projected.pages.map(({widthPt,heightPt,borders})=>({widthPt,heightPt,
        borders:(borders??[]).filter(border=>border.nodeId.startsWith('measured-stroke~'))}));
    }):undefined;
    const runner=createTrialExports('/tmp',()=>({ok:true,value:draft}),resourcesFor,undefined,{projectPdfBorders});
    const result=await runner.generate(draft.templateId,body);
    if(result.status!==200)return result;
    const {id,size,mediaType,warningCount}=result.body;
    try{
      if(size>32*1024*1024)return {status:413,body:{error:'export_too_large'}};
      const chunks=[];
      for(let offset=0;offset<size;){
        const chunk=await runner.chunk(draft.templateId,{id,offset});
        if(chunk.status!==200)throw Error('Invalid export chunk');
        const bytes=Buffer.from(chunk.bytes,'base64');chunks.push(bytes);offset+=bytes.length;
      }
      return {status:200,mediaType,warningCount,bytes:Buffer.concat(chunks).toString('base64')};
    }finally{await runner.release(draft.templateId,{id});}
  }
  const started=performance.now();
  const {definition}=draft,{trial}=body;
  const template=take(validateTemplate(definition));
  const sample={docKey:draft.docKey,version:definition.version,data:trial.data,sections:trial.sections};
  const resources=await resourcesFor();
  let engineMs=0;
  async function layout(blanks,omitDates=false){
    const {input,marks}=previewInput(sample,blanks,definition);
    const prepared=take(prepareGeneration(template,input));
    const resolved=take(composeDocument(template,prepared));
    markBlankRuns(resolved,marks);markBlankNumbers(definition,resolved,trial.numberBlanks);
    markBlankDates(definition,resolved,sample,trial.dateBlanks,omitDates);
    const {assets,dimensions}=await trialImages(trial.images,resolved);
    const start=performance.now();
    const result=await layoutPreview(resolved,resources,dimensions);
    engineMs+=performance.now()-start;
    return {result,prepared,resolved,assets};
  }
  let laidOut=await layout(trial.blanks),blankMarkersOmitted=false;
  // A label can wrap in a fixed band even when the document's actual blank value fits.
  if(!laidOut.result.ok&&(trial.blanks?.length||trial.dateBlanks?.length)&&laidOut.result.issues.some(issue=>issue.code==='LAYOUT_FAILED')){
    const fallback=await layout([],true);
    if(fallback.result.ok){laidOut=fallback;blankMarkersOmitted=true;}
  }
  const {result,prepared,resolved,assets}=laidOut;
  const draw=take(result);
  const projected=importLayout?projectImportedLayout(importLayout,draw.pages,resolved.sections):undefined;
  if(projected)draw.pages=projected.pages;
  const paths=await glyphPaths(draw,resources),bindings=trialBindings(definition,resolved,sample,draw);
  const projection={draw,bindings,paths,fonts:Object.keys(paths)};
  const pages=draw.pages.map((_,index)=>projectOriginalPage(projection,index));
  const layoutHash=createHash('sha256').update(JSON.stringify(pages)).digest('hex');
  const sectionDefinitions=new Map(resolved.sections.map(section=>[section.sectionId,section.definitionId]));
  pages.forEach((page,index)=>{page.sectionDefinitionId=sectionDefinitions.get(draw.pages[index].sectionId);});
  const formulaResults=[];
  for(const section of definition.sections){
    const keys=Object.keys(section.inputSchema.fields).filter(key=>section.inputSchema.fields[key].formula);
    if(keys.length)for(const instance of prepared.sections.filter(row=>row.id===section.id)){
      formulaResults.push({instanceKey:instance.instanceKey,values:Object.fromEntries(keys.map(key=>[key,instance.data[key]]))});
    }
  }
  const vendor=JSON.parse(await readFile(new URL('./vendor.json',import.meta.url),'utf8'));
  const workerFonts=snapshot.legacy.length&&!snapshot.bindings.length
    ?resources.fonts.map(({id,sha256})=>({id,sha256})):undefined;
  return {status:200,body:{pages,pageCount:pages.length,fieldPages:bindings.fieldPages,formulaResults,
    previewId:randomUUID(),revision:draft.revision,fingerprint:draft.fingerprint,engineVersion:vendor.version,
    layoutHash,workerFonts,blankMarkersOmitted,...(projected?{importStrokeWarnings:projected.warnings}:{}),renderPath:'engine-layout',engineMs,renderMs:performance.now()-started},
    assets:[...assets].map(([id,asset])=>({id,type:asset.type,bytes:asset.bytes.toString('base64')}))};
}
let result;
try{
  const chunks=[];for await(const part of process.stdin)chunks.push(part);
  result=await render(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}catch(error){
  result=error instanceof InputError?{status:422,body:{issues:error.issues}}:
    /^invalid_(image|blank)/.test(error.message)?{status:422,body:{error:error.message}}:
    {status:503,body:{error:'renderer_unavailable'}};
}
process.stdout.write(JSON.stringify(result));
