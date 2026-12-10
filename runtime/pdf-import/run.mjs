import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {open,readFile,rename,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateDraft,importResult,submitDraft} from './import.mjs';
import {interpretPaginationResponse,readPreparedPagination,stagePaginationRequest} from './pagination-evidence.mjs';
import {assembleLayoutDraft} from './layout-assembly.mjs';

const usage = `PDF Import operator tool
  node runtime/pdf-import/run.mjs prepare SOURCE.pdf WORK_DIR [--pages 1,3,4] [--evidence-v02 | --layout-evidence-only]
  node runtime/pdf-import/run.mjs pagination WORK_DIR [--stage]
  node runtime/pdf-import/run.mjs compose WORK_DIR DRAFT_DIR [DECISION.json]
  node runtime/pdf-import/run.mjs generate WORK_DIR
  node runtime/pdf-import/run.mjs submit WORK_DIR

Use a new private WORK_DIR for prepare. Omit --pages to select all pages (up to 30).
Prepare requires Poppler and Python with runtime/pdf-import/requirements.txt.
Image-only pages use OpenCV and Tesseract during prepare when available.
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
  const response=await fetch('https://api.openai.com/v1/responses',{
    method:'POST',redirect:'error',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:request,signal:AbortSignal.timeout(90_000),
  });
  if(!response.ok)throw new Error('Pagination API failed with HTTP '+response.status);
  const answer=await response.json();
  const parts=answer.output?.flatMap(item=>item.content??[])??[];
  if(answer.status!=='completed'||parts.some(item=>item.type==='refusal'))throw new Error('Pagination API did not complete');
  const text=parts.filter(item=>item.type==='output_text').map(item=>item.text).join('\n');
  const decision=interpretPaginationResponse(context,JSON.parse(text));
  await save(output,{...decision,model:context.request.model,sourceDocumentId:evidence.documentId,requestSha256,
    requestBytes:context.requestBytes,usage:answer.usage,requestId:response.headers.get('x-request-id')});
  console.log(JSON.stringify({status:decision.status,requestBytes:context.requestBytes}));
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
