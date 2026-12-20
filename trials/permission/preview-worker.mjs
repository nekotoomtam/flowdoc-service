import {once} from 'node:events';
import * as core from '@flowdoc/core';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {validateTemplate,prepareGeneration,composeDocument,loadBundledResources,loadLibraryFonts} from '@flowdoc/core';
import {layoutPreview} from './trial-engine-layout.mjs';
import {trialImages} from './trial-preview-images.mjs';
import {markBlankDates,markBlankNumbers,markBlankRuns,previewInput,trialBindings} from './trial-preview-bindings.mjs';
import {createTrialExports} from './trial-export.mjs';
import {glyphPaths,hashPages} from './preview-page.mjs';
import {projectTrialPage as projectOriginalPage} from './trial-preview-projection.mjs';
import {projectImportedLayout} from './layout-strokes.mjs';
import {assemblePreviewRecord} from '../dist/templates/assembly.js';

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
async function render({draft,body,operation,snapshot,importLayout,segment},validated,sliced=false,windowIndex){
  if(segment){
    if(operation!=='preview'||snapshot.definitionFingerprint!==segment.fontFingerprint)throw Error('Invalid segment');
    sliced=true;
    windowIndex=segment.start?.page??0;
  }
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
  const template=validated??take(validateTemplate(definition));
  const sample={docKey:draft.docKey,version:definition.version,data:trial.data,sections:trial.sections};
  const resources=await resourcesFor();
  let engineMs=0;
  const schedule=sliced&&typeof core.layoutPreviewInSlices==='function'?createPageSchedule():undefined;
  async function layout(blanks,omitDates=false){
    const {input,marks}=previewInput(sample,blanks,definition);
    const prepared=take(prepareGeneration(template,input));
    const resolved=take(composeDocument(template,prepared));
    markBlankRuns(resolved,marks);markBlankNumbers(definition,resolved,trial.numberBlanks);
    markBlankDates(definition,resolved,sample,trial.dateBlanks,omitDates);
    const {assets,dimensions}=await trialImages(trial.images,resolved);
    const start=performance.now();
    if(schedule&&Number.isInteger(windowIndex)&&!importLayout&&!trial.focus&&!trial.images.length&&
       !trial.numberBlanks?.length&&!trial.dateBlanks?.length&&definition.sections.length===1&&
       !Object.values(definition.sections[0].inputSchema.fields).some(field=>field.formula)&&
       typeof core.layoutPreviewWindow==='function'){
      const window=await core.layoutPreviewWindow(resolved,resources,windowIndex,AbortSignal.timeout(105000),segment);
      if(window?.needRows)return {needRows:true};
      if(window){
        engineMs+=performance.now()-start;
        return {result:{ok:true,value:window.draw},window,prepared,resolved,assets};
      }
    }
    if(segment)throw Error('Unsupported segment');
    const result=schedule
      ?await core.layoutPreviewInSlices(resolved,resources,dimensions,schedule,AbortSignal.timeout(105000))
      :await layoutPreview(resolved,resources,dimensions);
    engineMs+=performance.now()-start;
    return {result,prepared,resolved,assets};
  }
  let laidOut=await layout(trial.blanks),blankMarkersOmitted=false;
  if(laidOut.needRows)return {status:200,needRows:true};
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
  if(laidOut.window){
    const {index,first,more}=laidOut.window;
    const definitions=new Map(resolved.sections.map(section=>[section.sectionId,section.definitionId]));
    const project=i=>{
      const page=projectOriginalPage(projection,i);
      page.sectionDefinitionId=definitions.get(page.sectionId);
      return page;
    };
    const priorityPages=[];
    for(let i=first;i<draw.pages.length;i++)if(i!==index)priorityPages.push([i,project(i)]);
    const vendor=JSON.parse(await readFile(new URL('./vendor.json',import.meta.url),'utf8'));
    // knownPages is a lower bound until the natural end. Never issue an
    // export proof, full-book hash or reusable Preview ID for a window.
    return {status:200,...(segment?{cursors:laidOut.window.cursors}:{}),body:{renderPath:'service-window',paged:true,more,knownPages:draw.pages.length,
      pageIndex:index,pages:[project(index)],priorityPages,revision:draft.revision,fingerprint:draft.fingerprint,
      engineVersion:vendor.version,blankMarkersOmitted,engineMs,renderMs:performance.now()-started}};
  }
  const pages=draw.pages.map((_,index)=>projectOriginalPage(projection,index));
  const layoutHash=hashPages(pages);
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
async function readInput(){
  const chunks=[];for await(const part of process.stdin)chunks.push(part);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function checkSavedDraft(){
  const [record]=await once(process,'message');
  const definition=assemblePreviewRecord(record);
  const checked=validateTemplate(definition);
  process.send(checked.ok?checked.value.fingerprint:null);
  return take(checked);
}
function createPageSchedule(){
  let last=0,until;
  return async progress=>{
    const pages=progress.closedPages;
    if(pages<=last||(until===undefined?pages>2&&pages%8!==0:pages<until))return;
    last=pages;
    const resumed=once(process,'message',{signal:AbortSignal.timeout(10000)});
    process.send({kind:'layout-paused',pages});
    const [reply]=await resumed;
    if(reply?.kind!=='layout-resume'||reply.pages!==pages)throw Error('Unexpected layout response');
    until=reply.until;
    if(until!==undefined&&(!Number.isSafeInteger(until)||until<=pages||until>Math.min(2000,pages+8)))
      throw Error('Unexpected layout interval');
  };
}
async function savedPreview(){
  // The API checks the current revision, reference set and font snapshot
  // before writing to stdin. Keep only Core's validated copy while waiting.
  const template=await checkSavedDraft();
  const {revision,fingerprint,trial,snapshot,importLayout,sliced,windowIndex}=await readInput();
  if(fingerprint!==template.fingerprint||snapshot?.definitionFingerprint!==fingerprint)
    throw Error('Preview fingerprint changed');
  const {definition}=template;
  const draft={definition,docKey:definition.docKey,templateId:definition.templateId,revision,fingerprint};
  return render({draft,body:{trial},operation:'preview',snapshot,importLayout},template,sliced===true,windowIndex);
}
let result;
try{
  result=process.send&&process.argv[2]==='--saved-preview'
    ?await savedPreview():await render(await readInput());
}catch(error){
  result=error instanceof InputError?{status:422,body:{issues:error.issues}}:
    /^invalid_(image|blank)/.test(error.message)?{status:422,body:{error:error.message}}:
    {status:503,body:{error:'renderer_unavailable'}};
}
process.stdout.write(JSON.stringify(result));
