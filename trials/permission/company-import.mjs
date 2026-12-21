import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createAuthoring,createInitialInTransaction} from '../../dist/authoring/service.js';
import {transaction} from '../../dist/db/connection.js';
import {importResult} from '../../runtime/pdf-import/import.mjs';
import {readPreparedPagination,requestPaginationDecision,stagePaginationRequest} from '../../runtime/pdf-import/pagination-evidence.mjs';
import {assembleLayoutDraft} from '../../runtime/pdf-import/layout-assembly.mjs';
import {bindScannedForm,matchLocalForm} from '../../runtime/pdf-import/local-form.mjs';
import {planRegionalOcr} from '../../runtime/pdf-import/local-region.mjs';
import {ownerQuery} from './scope-editor.mjs';

const exec=promisify(execFile);
const runtime=fileURLToPath(new URL('../../runtime/pdf-import/',import.meta.url));
const pdfLimit=20*1024*1024;
const ttl=30*60*1000;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const readJson=async path=>JSON.parse(await readFile(path,'utf8'));
const owns=async(pool,company,digest)=>(await pool.query(ownerQuery,[company,digest])).rowCount>0;
const probes=new Map();
const layoutReviewEnabled=()=>process.env.PDF_IMPORT_LAYOUT_REVIEW==='1';

async function runtimeReady(evidenceV02=layoutReviewEnabled()){
  if(!evidenceV02&&(!process.env.PDF_IMPORT_MODEL?.trim()||!process.env.OPENAI_API_KEY?.trim()))return false;
  const cached=probes.get(evidenceV02);
  if(cached&&Date.now()<cached.expires)return cached.result;
  const result=(async()=>{
    const python=process.env.PDF_IMPORT_PYTHON||'python';
    const extra=evidenceV02?',shapely':'';
    const tools=evidenceV02?['pdftohtml','pdfunite','pdfseparate']:['pdftohtml','pdftoppm','pdfunite','pdfseparate'];
    await exec(python,['-B','-c',`import pdfplumber,pymupdf,PIL,shutil,sys${extra}; assert all(shutil.which(p) for p in sys.argv[1:])`,...tools],{timeout:15000,windowsHide:true});
    if(!evidenceV02&&process.env.PDF_IMPORT_FONT_CATALOG)await readJson(process.env.PDF_IMPORT_FONT_CATALOG);
    return true;
  })().catch(()=>false);
  probes.set(evidenceV02,{expires:Date.now()+30000,result});
  return result;
}
export async function companyImportAvailable(pool,company,digest){
  return await owns(pool,company,digest)&&await runtimeReady();
}
async function prepare(directory,pages,signal,evidenceV02,localForm){
  await exec(process.env.PDF_IMPORT_PYTHON||'python',['-B',join(runtime,'prepare.py'),join(directory,'upload.pdf'),join(directory,'prepared'),
    '--pages',pages,...(evidenceV02?['--layout-evidence-only']:[]),...(localForm?['--local-form']:[])],
    {signal,timeout:600000,windowsHide:true});
}
async function generate(prepared,signal){
  await exec(process.execPath,[join(runtime,'run.mjs'),'generate',prepared],{signal,timeout:330000,windowsHide:true});
}
async function temporarySample(prepared,identity,sampleRequest,checkImageBudget=false){
  const markers=new Set();
  JSON.stringify(sampleRequest,(_key,value)=>{if(typeof value==='string')markers.add(value);return value;});
  const importImages={};
  let total=0;
  for(const [key,id] of Object.entries(identity.assets)){
    if(!/^asset[1-9]\d*$/.test(key)||!markers.has(id))continue;
    const bytes=await readFile(join(prepared,key+'.png'));
    total+=bytes.length;
    // Match the Preview renderer's limits before persisting a local form.
    if(checkImageBudget&&(bytes.length>1048576||total>2097152))return null;
    importImages[id]=bytes.toString('base64');
  }
  return {importSample:sampleRequest,importImages};
}
export function registerCompanyImport(app,pool,{evidenceV02=layoutReviewEnabled(),prepareDocument=prepare,
  generateDraft=generate,composeDraft,paginationDecision,workerReady=()=>runtimeReady(evidenceV02)}={}){
  const jobs=new Map(),samples=new Map();
  const localCatalogPath=evidenceV02?process.env.PDF_IMPORT_FORM_CATALOG?.trim():undefined;
  let active=false;
  const base='/api/companies/:company/pdf-import/:jobId';
  const sampleRoute='/api/companies/:company/drafts/:id/temporary-data';
  const available=async(company,digest)=>await owns(pool,company,digest)&&await workerReady();
  app.addContentTypeParser('application/pdf',{parseAs:'buffer',bodyLimit:pdfLimit},(_req,body,done)=>done(null,body));
  function update(job,stage,detail){
    const now=Date.now();
    job.status={stage,detail,updatedAt:now,stageStartedAt:job.status?.stage===stage?job.status.stageStartedAt:now};
  }
  function expire(map,key,value){
    map.set(key,value);
    const reference=new WeakRef(value);
    setTimeout(()=>{if(map.get(key)===reference.deref())map.delete(key);},ttl).unref();
  }
  async function run(job,jobKey,file,pages){
    let dir;
    const signal=job.controller.signal;
    const selectedPages=pages.split(',').map(Number);
    const sendReview=(code,pageNumbers)=>{job.status={stage:'review',code,pageNumbers};};
    try{
      dir=await mkdtemp(join(tmpdir(),'flowdoc-company-import-'));
      await writeFile(join(dir,'upload.pdf'),file,{mode:0o600});
      const prepared=join(dir,'prepared');
      let draftDir=prepared,layout,local;
      await prepareDocument(dir,pages,signal,evidenceV02,Boolean(localCatalogPath));
      signal.throwIfAborted();
      if(!await owns(pool,job.company,job.digest))throw Error('access');
      if(evidenceV02){
        const documentId=createHash('sha256').update(file).digest('hex');
        const {evidence,sourcePageCount}=await readPreparedPagination(prepared,{documentId,selectedPages});
        signal.throwIfAborted();
        if(localCatalogPath){
          const metadata=await readJson(join(prepared,'prepared.json'));
          let matched;
          try{matched=matchLocalForm(metadata,await readJson(localCatalogPath));}
          catch{
            signal.throwIfAborted();
            return sendReview('draft-composition-unavailable',selectedPages);
          }
          signal.throwIfAborted();
          if(matched.status==='matched'){
            update(job,'generate','local-compose');
            try{
              const regional=planRegionalOcr(matched);
              if(regional.length)return sendReview('layout-needs-review',selectedPages.filter(page=>
                regional.some(region=>region.sourcePage===page)));
              local=bindScannedForm(matched,metadata.assets);
            }catch{return sendReview('layout-needs-review',selectedPages);}
            if(local.reviewRegions.length)return sendReview('layout-needs-review',selectedPages.filter(page=>
              local.reviewRegions.some(region=>region.sourcePage===page)));
          }else{
            const scanned=evidence.pages.filter(page=>page.sourceType!=='pdf_native').map(page=>page.pageNumber);
            if(scanned.length||matched.status==='ambiguous')
              return sendReview('layout-needs-review',matched.pageNumbers??(scanned.length?scanned:selectedPages));
          }
        }
        if(!local){
          const model=process.env.PDF_IMPORT_MODEL?.trim();
          const key=process.env.OPENAI_API_KEY?.trim();
          const decide=paginationDecision??(model&&key?((context,{signal})=>requestPaginationDecision(context,{key,signal})):undefined);
          const context=stagePaginationRequest(evidence,{model:model??'layout-review',sourcePageCount});
          if(context.status==='review')return sendReview('layout-evidence-insufficient',selectedPages);
          const covered=new Set(context.sourcePagesWithRecords);
          const flagged=new Set(context.reviewTables.map(table=>table.pageNumber));
          const reviewPages=selectedPages.filter(page=>!covered.has(page)||flagged.has(page));
          if(reviewPages.length)return sendReview('layout-needs-review',reviewPages);
          if(!composeDraft&&!decide)return sendReview('draft-composition-unavailable',selectedPages);
          if(composeDraft){
            update(job,'generate','local-compose');
            await composeDraft({prepared,evidence,signal});
          }else{
            const unsupported=evidence.pages.filter(page=>page.sourceType!=='pdf_native').map(page=>page.pageNumber);
            if(unsupported.length)return sendReview('layout-needs-review',unsupported);
            update(job,'generate','waiting');
            const decision=await decide(context,{evidence,signal});
            signal.throwIfAborted();
            update(job,'generate','assemble');
            draftDir=join(dir,'assembled');
            const result=await assembleLayoutDraft({dir:prepared,out:draftDir,decision,embedTableAnchor:false});
            if(result.status!=='preview')return sendReview('layout-needs-review',result.pageNumbers??selectedPages);
            const report=await readJson(join(draftDir,'compile-report.json'));
            const measured=({pageSize,strokes,tableBoxPt,tableNodeId,headingNodeId,anchors,form,sectionDefinitionId})=>
              ({pageSize,strokes,tableBoxPt,tableNodeId,headingNodeId,anchors,form,sectionDefinitionId});
            layout=report.pages?{pages:report.pages.map(measured)}:measured(report);
          }
        }
      }else{
        update(job,'generate','waiting');
        await generateDraft(prepared,signal);
      }
      signal.throwIfAborted();
      update(job,'validate','schema');
      const draft=local?.draft??await readJson(join(draftDir,'draft.json'));
      const identity=local?.identity??(layout?{templateId:draft.definition.templateId,docKey:draft.definition.docKey,assets:draft.assetBindings}:
        await readJson(join(draftDir,'identity.json')));
      const {definition,sampleRequest}=importResult(draft,identity);
      const authoring=createAuthoring(pool,'company-import:'+job.company,{maxOutstanding:1,imagesEnabled:false});
      const checked=await authoring.validate({definition,sampleRequest},signal);
      if(!checked.ok||!checked.value.composed){
        if(local)return sendReview('layout-needs-review',selectedPages);
        throw Error('invalid');
      }
      const sample=await temporarySample(draftDir,identity,sampleRequest,Boolean(local));
      if(!sample)return sendReview('layout-needs-review',selectedPages);
      signal.throwIfAborted();
      update(job,'validate','saving');
      const saved=await transaction(pool,async client=>{
        const {rows:[owner]}=await client.query(ownerQuery+' FOR SHARE OF o,m',[job.company,job.digest]);
        if(!owner)throw Error('access');
        const value=await createInitialInTransaction(client,'company:'+job.company+':'+owner.account_id,{
          idempotencyKey:'pdf-import-'+job.id,expectedRevision:0,
          definition:{...definition,docKey:'editor-draft-'+job.id,examples:[]},
        });
        await client.query('INSERT INTO perm_owners(po_template_id,po_customer) VALUES ($1,$2)',[value.templateId,job.company]);
        if(layout)await client.query('INSERT INTO draft_import_layouts(template_id,definition_fingerprint,layout_json) VALUES ($1,$2,$3)',
          [value.templateId,value.fingerprint,JSON.stringify(layout.pages?layout:{...layout,sectionDefinitionId:definition.sections[0].id})]);
        return value;
      });
      sample.importSample={...sample.importSample,docKey:saved.docKey};
      expire(samples,JSON.stringify([job.company,job.digest,saved.templateId]),sample);
      job.status={stage:'ready',templateId:saved.templateId};
    }catch{
      const at=job.status.stage;
      job.status=signal.aborted?{stage:'stopped'}:{stage:'failed',at,reason:({
        prepare:'อ่าน PDF หรือหน้าที่เลือกไม่ได้',generate:'สร้างโครงจาก PDF ไม่สำเร็จ',validate:'ตรวจสอบหรือบันทึกโครงเอกสารไม่สำเร็จ',
      })[at]};
    }finally{
      try{if(dir)await rm(dir,{recursive:true,force:true,maxRetries:3});}
      finally{active=false;expire(jobs,jobKey,job);}
    }
  }
  const key=req=>JSON.stringify([req.params.company,req.webDigest,req.params.jobId]);
  app.post(base,{bodyLimit:pdfLimit},async(req,reply)=>{
    const {jobId:id,company}=req.params,digest=req.webDigest;
    if(!await owns(pool,company,digest))return reply.code(403).send({});
    const pages=req.headers['x-selected-pages'];
    if(!uuid.test(id)||typeof pages!=='string'||!/^\d{1,8}(,\d{1,8}){0,29}$/.test(pages)||pages.split(',').some(p=>p[0]==='0')||new Set(pages.split(',')).size!==pages.split(',').length)return reply.code(400).send({reason:'เลือกหน้าที่ถูกต้องสูงสุด 30 หน้า'});
    if(!Buffer.isBuffer(req.body)||!req.body.subarray(0,5).equals(Buffer.from('%PDF-')))return reply.code(400).send({reason:'กรุณาเลือกไฟล์ PDF'});
    const fingerprint=createHash('sha256').update(pages+'|').update(req.body).digest('hex');
    const jobKey=key(req);
    if(!await workerReady())return reply.code(503).send({reason:'ระบบนำเข้า PDF ยังไม่พร้อม'});
    const previous=jobs.get(jobKey);
    if(previous)return previous.fingerprint===fingerprint?previous.status:reply.code(409).send({});
    if(active)return reply.code(409).send({stage:'busy',reason:'มีงานนำเข้ากำลังทำอยู่'});
    const job={id,company,digest,fingerprint,controller:new AbortController()};
    update(job,'prepare','extract');
    jobs.set(jobKey,job);active=true;
    void run(job,jobKey,req.body,pages).catch(error=>app.log.error({code:error.code},'Import cleanup failed'));
    return reply.code(202).send(job.status);
  });
  for(const method of ['GET','DELETE'])app.route({method,url:base,async handler(req,reply){
    if(!await owns(pool,req.params.company,req.webDigest))return reply.code(403).send({});
    const job=jobs.get(key(req));
    if(!job)return reply.code(404).send({});
    if(method==='GET')return job.status;
    if(!['prepare','generate','validate'].includes(job.status.stage)||job.status.detail==='saving')return reply.code(409).send({});
    job.controller.abort();
    return reply.code(202).send({requested:true});
  }});
  app.get(sampleRoute,async(req,reply)=>{
    const {company,id}=req.params;
    if(!await owns(pool,company,req.webDigest))return reply.code(403).send({});
    if(!(await pool.query('SELECT FROM perm_owners WHERE po_customer=$1 AND po_template_id=$2 AND po_trashed_at IS NULL',[company,id])).rowCount)return reply.code(404).send({});
    return samples.get(JSON.stringify([company,req.webDigest,id]))??{};
  });
  function clearSample(company,digest,id){
    samples.delete(JSON.stringify([company,digest,id]));
  }
  async function readSample(company,digest,id){
    const sample=samples.get(JSON.stringify([company,digest,id]));
    if(!sample||!await owns(pool,company,digest))return {};
    const live=await pool.query('SELECT FROM perm_owners WHERE po_customer=$1 AND po_template_id=$2 AND po_trashed_at IS NULL',[company,id]);
    return live.rowCount?sample:{};
  }
  return {available,readSample,clearSample,mode:evidenceV02?'layout-review':undefined};
}
