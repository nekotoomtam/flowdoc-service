import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {open,readFile,rename,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateDraft,importResult,submitDraft} from './import.mjs';
import {readPreparedPagination,requestPaginationDecision,stagePaginationRequest} from './pagination-evidence.mjs';
import {assembleLayoutDraft} from './layout-assembly.mjs';
import {bindScannedForm,matchLocalForm} from './local-form.mjs';
import {applyRegionalEvidence,buildRegionalRequest,planRegionalOcr} from './local-region.mjs';

const usage = `PDF Import operator tool
  node runtime/pdf-import/run.mjs prepare SOURCE.pdf WORK_DIR [--pages 1,3,4] [--evidence-v02 | --layout-evidence-only]
  node runtime/pdf-import/run.mjs pagination WORK_DIR [--stage]
  node runtime/pdf-import/run.mjs compose WORK_DIR DRAFT_DIR [DECISION.json]
  node runtime/pdf-import/run.mjs local SOURCE.pdf WORK_DIR FORM_CATALOG.json [--pages 1,3,4]
  node runtime/pdf-import/run.mjs generate WORK_DIR
  node runtime/pdf-import/run.mjs submit WORK_DIR

Use a new private WORK_DIR for prepare. Omit --pages to select all pages (up to 30).
Prepare requires Poppler and Python with runtime/pdf-import/requirements.txt.
Image-only pages use OpenCV and Tesseract during prepare when available, including separate color graphics when detected.
Local matches a complete PDF layout with embedded text or an image-only scan against the supplied form catalog. It does not call a model.
For registered fields with embedded images, local reads only those regions and saves any conflicting choices as an unsent request.
Set PDF_IMPORT_TESSERACT to override the Tesseract executable and PDF_IMPORT_OCR_LANG
to select installed languages. The default is tha+eng when both are installed, otherwise eng.
Set PDF_IMPORT_FONT_CATALOG to a host JSON file containing an array of renderable catalog releases for schema 2.
Use --layout-evidence-only for pagination when the legacy draft output is unnecessary.
Pagination uses Evidence 0.2 and sends geometry only, or writes the request with --stage.
Compose uses the staged request and its saved pagination decision. It writes a local draft and measured stroke plan without calling OpenAI.
Generate sends only the selected pages to OpenAI. Configure OPENAI_API_KEY and PDF_IMPORT_MODEL.
Submit uses AUTHORING_URL and AUTHORING_TOKEN for FlowDoc Service and queues a draft preview.
Reuse the same work directory to resume submission. Use a new preparation for another paid call.
Set PDF_IMPORT_PYTHON to override the Python program (the default is python).
`;

function needed(name){
  const value=process.env[name]?.trim();
  if(!value)throw new Error(name+' is required');
  return value;
}
async function json(path){
  return JSON.parse(await readFile(path,'utf8'));
}
async function save(path,data){
  const tmp=path+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
  await rename(tmp,path);
}
const assetKey=/^asset[1-9][0-9]*$/;

async function pagination(dir, stageOnly){
  const {evidence,sourcePageCount}=await readPreparedPagination(dir);
  const context=stagePaginationRequest(evidence,{model:needed('PDF_IMPORT_MODEL'),sourcePageCount});
  const output=join(dir,'pagination-decision.json');
  if(context.status==='review'){
    await save(output,context);
    console.log(JSON.stringify(context));
    return;
  }
  const request=JSON.stringify(context.request);
  if(stageOnly){
    await save(join(dir,'pagination-request.json'),context.request);
    const reviewPages=[...new Set(context.reviewTables.map(table=>table.pageNumber))];
    console.log(JSON.stringify({status:'staged',requestBytes:context.requestBytes,...(reviewPages.length?{reviewPages}:{})}));
    return;
  }
  const key=needed('OPENAI_API_KEY');
  const lock=await open(join(dir,'pagination-attempt.json'),'wx',0o600);
  const requestSha256=createHash('sha256').update(request).digest('hex');
  try{await lock.writeFile(JSON.stringify({requestSha256,requestBytes:context.requestBytes})+'\n');}
  finally{await lock.close();}
  const decision=await requestPaginationDecision(context,{key});
  await save(output,{...decision,sourceDocumentId:evidence.documentId});
  console.log(JSON.stringify({status:decision.status,requestBytes:context.requestBytes}));
}

async function prepare(source,out,pages,localForm=false){
  const file=fileURLToPath(new URL('prepare.py',import.meta.url));
  const result=spawnSync(process.env.PDF_IMPORT_PYTHON??'python',[file,resolve(source),out,...(pages?['--pages',pages]:[]),
    ...(localForm?['--local-form']:[])],{
    stdio:'inherit',windowsHide:true,timeout:600_000,
  });
  if(result.error||result.status!==0)throw new Error('PDF preparation failed');
  return json(join(out,'prepared.json'));
}

function pageSelection(args){
  if(!args.length)return undefined;
  if(args.length!==2||args[0]!=='--pages'||!args[1])throw new Error(usage);
  return args[1];
}

function requireValid(result,stage){
  if(!result.ok)throw new Error(stage+' failed: '+result.issues.map(({code,path})=>code+' '+path).join(', '));
  return result.value;
}

async function readLocalRegions(dir,match){
  const plan=planRegionalOcr(match);
  if(!plan.length)return [];
  await save(join(dir,'regional-plan.json'),plan);
  const program=fileURLToPath(new URL('region_ocr.py',import.meta.url));
  const result=spawnSync(process.env.PDF_IMPORT_PYTHON??'python',['-B',program,dir],{
    encoding:'utf8',windowsHide:true,timeout:120_000,maxBuffer:2*1024*1024,
  });
  if(result.error||result.status!==0)throw new Error('Regional OCR process failed');
  return JSON.parse(result.stdout);
}

async function local(source,work,catalogPath,pages){
  const started=performance.now();
  const catalog=await json(resolve(catalogPath));
  const dir=resolve(work);
  const beforePrepare=performance.now();
  const prepared=await prepare(source,dir,pages,true);
  const afterPrepare=performance.now();
  const match=matchLocalForm(prepared,catalog);
  const afterMatch=performance.now();
  const receipt={status:match.status,source:match.source,selectedPages:prepared.selectedPages,providerCalls:0,
    prepareMs:afterPrepare-beforePrepare,matchMs:afterMatch-afterPrepare};
  if(match.status!=='matched'){
    await save(join(dir,'local-match.json'),{...receipt,reason:match.reason,candidates:match.candidates,totalMs:performance.now()-started});
    process.exitCode=2;
    console.log(JSON.stringify(receipt));
    return;
  }
  const regionStarted=performance.now();
  const reads=await readLocalRegions(dir,match);
  const regionalOcrMs=performance.now()-regionStarted;
  const beforeBind=performance.now();
  const {identity,draft,reviewRegions}=bindScannedForm(match,prepared.assets);
  const {tasks,review,fields}=applyRegionalEvidence(draft,reads);
  reviewRegions.push(...review);
  if(review.length&&!draft.limitations.length)draft.limitations.push('Some source text requires review. See the local import review regions.');
  const {validateTemplate,prepareGeneration,composeDocument}=await import('@flowdoc/core');
  const template=requireValid(validateTemplate(draft.definition),'Validate template');
  const input=requireValid(prepareGeneration(template,draft.sampleRequest),'Bind scanned records');
  requireValid(composeDocument(template,input),'Compose document');
  const bindAndValidateMs=performance.now()-beforeBind;
  const requestStart=performance.now();
  const dryRun=await buildRegionalRequest(tasks,file=>readFile(join(dir,file)));
  if(dryRun)await save(join(dir,'regional-dry-run.json'),dryRun);
  const requestBuildMs=performance.now()-requestStart;
  if(reads.length)await save(join(dir,'regional-evidence.json'),{reads,fields,tasks});
  await save(join(dir,'draft.json'),draft);
  await save(join(dir,'review-regions.json'),reviewRegions);
  await save(join(dir,'identity.json'),identity);
  const report={...receipt,source:reads.length?'hybrid':match.source,formId:match.form.id,sections:draft.definition.sections.length,
    records:draft.sampleRequest.sections.length,reviewRegions:reviewRegions.length,
    regionalOcrMs,tesseractMs:reads.reduce((ms,read)=>ms+(read.ocrMs??0),0),ocrRegions:reads.filter(read=>read.cropFile).length,
    wholePageOcr:prepared.evidence.scanLayouts?.occurrences.length??0,
    dryRunTasks:tasks.length,dryRunRequestBytes:dryRun?Buffer.byteLength(JSON.stringify(dryRun)):0,requestBuildMs,
    bindAndValidateMs,totalMs:performance.now()-started};
  await save(join(dir,'local-match.json'),report);
  console.log(JSON.stringify(report));
}

async function main(){
  const [command,path,...args]=process.argv.slice(2);
  if(!command||command==='--help'||command==='-h'){
    process.stdout.write(usage);
    return;
  }
  if(!path)throw new Error(usage);
  if(command==='prepare'){
    const [out,...flags]=args;
    const isEvidenceMode=flag=>flag==='--evidence-v02'||flag==='--layout-evidence-only';
    const modes=flags.filter(isEvidenceMode);
    const options=flags.filter(flag=>!isEvidenceMode(flag));
    const [pagesFlag,pages]=options;
    if(!out||modes.length>1||(options.length!==0&&(options.length!==2||pagesFlag!=='--pages'||!pages)))throw new Error(usage);
    const file=fileURLToPath(new URL('prepare.py',import.meta.url));
    const result=spawnSync(process.env.PDF_IMPORT_PYTHON??'python',[file,resolve(path),resolve(out),...(pages?['--pages',pages]:[]),...modes],{
      stdio:'inherit',windowsHide:true,timeout:600_000,
    });
    if(result.error||result.status!==0)throw new Error('PDF preparation failed');
    const metadata=await json(join(out,'prepared.json'));
    const summary={sourcePageCount:metadata.sourcePageCount,selectedPages:metadata.selectedPages,assets:metadata.assets.length};
    if(modes.length){
      const evidence=await json(join(out,'evidence-v02.json'));
      if(evidence.version!=='0.2'||JSON.stringify(evidence.pages.map(page=>page.pageNumber))!==JSON.stringify(metadata.selectedPages)){
        throw new Error('Invalid preparation evidence');
      }
      summary.evidenceV02=metadata.evidenceV02;
    }
    const scans=metadata.evidence?.scanLayouts;
    if(scans)summary.scans={layouts:scans.groups.length,pagesRead:scans.occurrences.length,unreadPages:scans.unreadPages};
    console.log(JSON.stringify(summary));
    return;
  }
  if(command==='pagination'){
    if(args.length>1||(args.length===1&&args[0]!=='--stage'))throw new Error(usage);
    await pagination(resolve(path),args.length===1);
    return;
  }
  if(command==='compose'){
    const [out,decision,...extra]=args;
    if(!out||extra.length)throw new Error(usage);
    const candidate=await assembleLayoutDraft({dir:resolve(path),out:resolve(out),...(decision?{decisionPath:resolve(decision)}:{})});
    console.log(JSON.stringify(candidate));
    return;
  }
  if(command==='local'){
    const [out,catalog,...selection]=args;
    if(!out||!catalog)throw new Error(usage);
    return local(path,out,catalog,pageSelection(selection));
  }
  if(args.length||!['generate','submit'].includes(command))throw new Error(usage);
  const dir=resolve(path);
  const prepared=await json(join(dir,'prepared.json'));
  if(!prepared.evidence)throw new Error('Run prepare with legacy evidence before generate or submit');
  if(!Array.isArray(prepared.assets)||prepared.assets.some(key=>typeof key!=='string'||!assetKey.test(key)))throw new Error('Invalid prepared asset list');
  const identityPath=join(dir,'identity.json');
  if(command==='generate'){
    const model=needed('PDF_IMPORT_MODEL'),key=needed('OPENAI_API_KEY');
    const pdf=await readFile(join(dir,'selected.pdf'));
    const fontReleases=process.env.PDF_IMPORT_FONT_CATALOG?await json(process.env.PDF_IMPORT_FONT_CATALOG):undefined;
    const templateId=randomUUID();
    const identity={templateId,docKey:'pdf-import-'+templateId,assets:Object.fromEntries(prepared.assets.map(key=>[key,randomUUID()]))};
    const marker=await open(identityPath,'wx',0o600);
    try{await marker.writeFile(JSON.stringify(identity,null,2)+'\n');}finally{await marker.close();}
    const result=await generateDraft({pdf,evidence:prepared.evidence,identity,model,key,fontReleases,receiptPath:join(dir,'api-receipt.json')});
    await save(join(dir,'draft.json'),result);
    console.log(JSON.stringify({docKey:identity.docKey,model}));
    return;
  }
  const url=new URL(needed('AUTHORING_URL'));
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw new Error('Use HTTPS or a loopback Authoring URL');
  if(url.username||url.password||url.search||url.hash||url.pathname!=='/')throw new Error('AUTHORING_URL must be a Service origin');
  const token=needed('AUTHORING_TOKEN');
  const identity=await json(identityPath);
  const result=importResult(await json(join(dir,'draft.json')),identity);
  const assets=prepared.assets.map(key=>({key,marker:identity.assets[key]}));
  const submissionPath=join(dir,'submission.json');
  let previous;
  try{previous=await json(submissionPath);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(previous){
    if(previous.origin!==url.origin)throw new Error('This work directory already belongs to a different Service');
    console.log(JSON.stringify(previous));
    return;
  }
  const submission=await submitDraft({url,token,result,manifest:{assets},readAsset:({key})=>readFile(join(dir,key+'.png'))});
  const checkpoint={...submission,origin:url.origin};
  await save(submissionPath,checkpoint);
  console.log(JSON.stringify(checkpoint));
}

main().catch(error=>{
  console.error(error.message);
  process.exitCode=1;
});
