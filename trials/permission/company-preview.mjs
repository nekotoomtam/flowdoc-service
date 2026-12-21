import {execFile,spawn} from 'node:child_process';
import {access,readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {rendererIdentity} from '../../dist/fonts/snapshot.js';
import {dirname,isAbsolute,resolve,join} from 'node:path';
import {validateTemplate} from '@flowdoc/core';
import {readReferences,verifyReferences} from '../../dist/fonts/retention.js';
import {resolveFontReadiness} from '../../dist/fonts/readiness.js';
import {RowPreview} from '../../dist/authoring/rowPreview.js';
import {SavedPreview} from '../../dist/authoring/savedPreview.js';
import {createAuthoring} from '../../dist/authoring/service.js';
import {OperationError} from '../../dist/errors.js';
import {documentAccess} from './company-library.mjs';
import {ownerQuery} from './scope-editor.mjs';

const notFound=()=>new OperationError('TEMPLATE_NOT_FOUND','templateId','Draft unavailable');
const lifetime=5*60*1000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const inspect=promisify(execFile);
const bundledWorker=process.env.FLOWDOC_COMPANY_PREVIEW_WORKER;
let bundledProbe;
function bundledWorkerReady(){
  if(process.platform!=='linux'||process.arch!=='x64'||!isAbsolute(bundledWorker))return false;
  bundledProbe??=Promise.all([
    access(bundledWorker),
    access(join(dirname(bundledWorker),'preview-watermark-runtime.cjs')),
    readFile(join(dirname(bundledWorker),'vendor.json'),'utf8'),
  ]).then(([, , manifest])=>JSON.parse(manifest).sha256===rendererIdentity.sha256).catch(()=>false);
  return bundledProbe;
}
let probe;
async function rendererImage(){
  const name=process.env.FLOWDOC_COMPANY_PREVIEW_IMAGE||'flowdoc-company-preview:local';
  if(probe?.name===name&&probe.until>Date.now())return probe.result;
  const result=inspect('docker',['image','inspect',name,'--format','{{json .}}'],{windowsHide:true,timeout:5000})
    .then(({stdout})=>{
      const image=JSON.parse(stdout);
      return image.Config?.Labels?.['org.flowdoc.preview.core-sha256']===rendererIdentity.sha256?image.Id:null;
    }).catch(()=>null);
  probe={name,until:Date.now()+10000,result};return result;
}
export async function companyPreviewReady(){
  return bundledWorker?bundledWorkerReady():Boolean(await rendererImage());
}
function fontDirectory(){
  return resolve(process.env.FLOWDOC_COMPANY_PREVIEW_FONTS||join(process.env.FONT_STORAGE_DIR||'staging/fonts','assets'));
}
function rendererEnv(){
  return {
    PATH:process.env.PATH,
    PYTHON_EXECUTABLE:process.env.PYTHON_EXECUTABLE,
    FLOWDOC_PREVIEW_FONT_DIR:fontDirectory(),
    FLOWDOC_SECTION_BACKGROUND_DIR:process.env.FLOWDOC_SECTION_BACKGROUND_DIR,
  };
}
async function render(input){
  if(bundledWorker){
    if(!await bundledWorkerReady())throw Error('Renderer unavailable');
    return runRenderer(process.execPath,[bundledWorker],input,rendererEnv());
  }
  const fonts=fontDirectory();
  const image=await rendererImage();
  if(!image)throw Error('Renderer unavailable');
  const args=['run','--pull=never','--rm','-i','--network=none','--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--tmpfs','/tmp:rw,noexec,nosuid,size=384m','--memory=1g','--cpus=2','--pids-limit=96'];
  if(input.snapshot.bindings.length){
    args.push('--mount','type=bind,readonly,src='+fonts+',dst=/fonts',
      '-e','FLOWDOC_PREVIEW_FONT_DIR=/fonts');
  }
  if(process.env.FLOWDOC_SECTION_BACKGROUND_DIR){
    args.push('--mount','type=bind,readonly,src='+resolve(process.env.FLOWDOC_SECTION_BACKGROUND_DIR)+',dst=/backgrounds',
      '-e','FLOWDOC_SECTION_BACKGROUND_DIR=/backgrounds');
  }
  return runRenderer('docker',[...args,image],input);
}
function runRenderer(command,args,input,env){
  return new Promise((yes,no)=>{
    const child=execFile(command,args,{env,windowsHide:true,timeout:110000,maxBuffer:48*1024*1024},(error,stdout)=>{
      if(error)return no(error);
      try{yes(JSON.parse(stdout));}catch(error){no(error);}
    });
    child.stdin.on('error',no);
    child.stdin.end(JSON.stringify(input));
  });
}
// Only the verified Linux worker handles row windows. Its glyph helper
// inherits this per-request process group. Keep the slot until stdio closes.
function renderWindow(input,signal){
  signal.throwIfAborted();
  const payload=JSON.stringify(input);
  return new Promise((yes,no)=>{
    const child=spawn(process.execPath,[bundledWorker],{
      env:rendererEnv(),detached:true,stdio:['pipe','pipe','ignore'],
    });
    let failure,size=0;
    const chunks=[];
    function stop(error){
      if(failure)return;
      failure=error;
      chunks.length=0;
      if(child.pid>1&&child.exitCode===null&&child.signalCode===null){
        try{process.kill(-child.pid,'SIGKILL');}
        catch(e){if(e.code!=='ESRCH')child.kill('SIGKILL');}
      }
    }
    const abort=()=>stop(signal.reason);
    const timer=setTimeout(()=>stop(Error('Window renderer timed out')),110000);
    signal.addEventListener('abort',abort,{once:true});
    child.on('error',stop);
    child.stdin.on('error',stop);
    child.stdout.on('error',stop);
    child.stdout.on('data',chunk=>{
      if(failure)return;
      size+=chunk.length;
      if(size>48*1024*1024)return stop(Error('Window renderer output too large'));
      chunks.push(chunk);
    });
    child.once('close',code=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      if(failure)return no(failure);
      if(code!==0)return no(Error('Window renderer failed'));
      try{yes(JSON.parse(Buffer.concat(chunks,size).toString('utf8')));}catch(e){no(e);}
    });
    child.stdin.end(payload);
  });
}
const previewReaders=new WeakMap();
const previewSources=new WeakMap();
export const previewSource=pool=>previewSources.get(pool);
function browserFonts(snapshot){
  if(!snapshot||snapshot.legacy.length||!snapshot.bindings.length)return;
  return [...new Map(snapshot.bindings.map(({releaseId,weight,style,faceId,sha256})=>
    [faceId,{releaseId,weight,style,faceId,sha256}])).values()];
}

// A saved text edit inherits the immutable style bindings of its checked
// base. This authorizes a tentative first page only, never a render or export.
export async function prefixFonts(client,id,definition,tree){
  if(!bundledWorker||!await bundledWorkerReady())return;
  const refs=await readReferences(client,id,tree.base);
  verifyReferences(definition,tree.baseFingerprint,refs);
  const {snapshot}=await resolveFontReadiness(client,definition,tree.baseFingerprint,refs,undefined,undefined,{deferFiles:true});
  const workerFonts=browserFonts(snapshot);
  if(workerFonts)return {workerFonts,engineVersion:rendererIdentity.version};
}
export async function readForPreview(service,id,{pool,principal}){
  const read=previewReaders.get(pool);
  if(!read||!bundledWorker||!await bundledWorkerReady())return service.getEditorResponse(id);
  return read(service,id,principal);
}
// Both Workspace and embedded previews use the same renderer capacity.
let active=0;
export function registerCompanyPreview(app,pool,clearSample,personalIdentity,scoped){
  const companyBase='/api/companies/:company/drafts/:id',runs=new Map();
  let cacheBytes=0;
  // At most one of the two renderer slots may wait between a personal
  // Editor read and Preview. Do not retain the Editor response in the timer.
  let pending;
  function release(close=true){
    if(!pending)return;
    clearTimeout(pending.timer);
    if(close)pending.session.close();
    pending=undefined;
    active--;
  }
  function park(session,id,principal,{revision,fingerprint}){
    const timer=setTimeout(release,5000);
    timer.unref();
    pending={session,id,principal,revision,fingerprint,timer,until:Date.now()+5000};
  }
  const prepare=async(service,id,principal)=>{
    if(active)return service.getEditorResponse(id);
    active++;
    const session=new SavedPreview(rendererEnv());
    try{
      const result=await service.getEditorResponse(id,session);
      if(result.ok&&session.waiting&&result.value?.rowFingerprint&&result.value.fontReadiness?.status==='ready')
        park(session,id,principal,result.value);
      return result;
    }finally{
      if(pending?.session!==session){session.close();active--;}
    }
  };
  if(!scoped)previewReaders.set(pool,prepare);
  app.addHook('onClose',async()=>{
    if(previewReaders.get(pool)===prepare)previewReaders.delete(pool);
    release();
  });
  const scope=req=>scoped?scoped.scope(req):JSON.stringify([req.webDigest,req.params.company,req.params.id]);
  const drop=id=>{const entry=runs.get(id);if(entry){cacheBytes-=entry.size;runs.delete(id);clearTimeout(entry.timer);}};
  app.addHook('onClose',async()=>{for(const key of runs.keys())drop(key);});
  const canStart=async req=>(await pool.query(ownerQuery,[req.params.company,req.webDigest])).rowCount>0;
  const grant=(req,action)=>async client=>{
    const {rows:[doc]}=await client.query(`SELECT t.tpl_doc_key AS doc_key FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id
      WHERE o.po_customer=$2 AND o.po_trashed_at IS NULL AND t.tpl_id=$3 AND ${documentAccess(action,'$3')} FOR SHARE OF o,t`,
      [req.webDigest,req.params.company,req.params.id]);
    if(!doc)throw notFound();
    return doc;
  };
  async function permitted(req,action,authenticated){
    if(scoped)return scoped.canRead(req);
    const {company,id}=req.params;
    if(id==='unsaved')return company!==undefined&&canStart(req);
    if(!uuid.test(req.params.id))return false;
    if(company===undefined){
      const user=authenticated??await personalIdentity?.(req);
      return !!user&&(await pool.query('SELECT 1 FROM authoring_templates WHERE at_principal=$1 AND at_template_id=$2',[user.principal,id])).rowCount>0;
    }
    try{await grant(req,action)(pool);return true;}catch(error){if(error.code==='TEMPLATE_NOT_FOUND')return false;throw error;}
  }
  function retain(req,id,action,assets){
    if(!assets?.length)return;
    const files=new Map(assets.map(a=>[a.id,{type:a.type,bytes:Buffer.from(a.bytes,'base64')}]));
    const size=[...files.values()].reduce((n,f)=>n+f.bytes.length,0);
    while(runs.size&&(runs.size>=48||cacheBytes+size>64*1024*1024))drop(runs.keys().next().value);
    const timer=setTimeout(()=>drop(id),lifetime);timer.unref();
    runs.set(id,{scope:scope(req),action,files,size,timer});cacheBytes+=size;
  }
  async function serveAsset(req,reply){
    const entry=runs.get(req.params.run),file=entry?.files.get(req.params.asset);
    if(!file||entry.scope!==scope(req)||!await permitted(req,entry.action))return reply.code(404).send();
    return reply.header('Cache-Control','no-store').type(file.type).send(file.bytes);
  }
  if(!scoped)app.delete(companyBase+'/temporary-data',async(req,reply)=>{
    if(!await permitted(req,'read'))return reply.code(404).send();
    for(const [id,entry] of runs)if(entry.scope===scope(req))drop(id);
    await clearSample?.(req.params.company,req.webDigest,req.params.id);
    return reply.code(204).send();
  });
  // At most one entry per active personal saved preview. A hint conveys
  // only a page number, never layout data or permission to start a job.
  const views=new Map(),rows=new RowPreview();
  if(!scoped)previewSources.set(pool,rows.source);
  app.addHook('onClose',async()=>{
    if(previewSource(pool)===rows.source)previewSources.delete(pool);
    rows.close();
  });
  const viewportEnabled=()=>process.env.FLOWDOC_PERSONAL_LAYOUT_SLICES==='1'&&process.env.FLOWDOC_PERSONAL_VIEWPORT==='1';
  const viewKey=(req,run)=>JSON.stringify([scope(req),run]);
  if(!scoped&&personalIdentity)app.post('/api/editor-phase1/drafts/:id/preview-view',{bodyLimit:512},async(req,reply)=>{
    const {run,page,sequence,expectedRevision,fingerprint}=req.body??{};
    if(!viewportEnabled()||typeof run!=='string'||!uuid.test(run)||!Number.isSafeInteger(sequence)||sequence<1)
      return reply.code(404).send();
    const key=viewKey(req,run),entry=views.get(key);
    if(entry&&entry.revision===expectedRevision&&entry.fingerprint===fingerprint){
      const user=await personalIdentity(req);
      if(user?.principal===entry.principal&&await permitted(req,'read',user)&&views.get(key)===entry)
        entry.session.view(page,sequence);
    }
    // Finished, unknown and obsolete jobs are indistinguishable.
    return reply.code(204).send();
  });
  function renderRequest(operation){
    const working=operation==='working-preview',action=working?'edit':'read';
    return async function handlePreview(req,reply){
      // Only full saved previews can reuse a validated template. All other
      // operations keep their existing single-command renderer contract.
      if(scoped||operation!=='preview'||req.body?.firstPage===true||req.params.id==='unsaved'||
        !bundledWorker||!await bundledWorkerReady())return handle(req,reply);
      let session,personal;
      if(pending&&req.params.company===undefined&&pending.id===req.params.id){
        personal=await personalIdentity?.(req);
        if(!personal)return reply.code(401).send();
        // Another request or expiry can win during the identity lookup.
        if(pending?.id===req.params.id&&pending.principal===personal.principal){
          if(pending.revision===req.body?.expectedRevision&&pending.fingerprint===req.body?.fingerprint&&
             pending.until>Date.now()&&pending.session.waiting)session=pending.session;
          release(!session);
        }
      }
      if(active>=2&&pending)release();
      if(active>=2)return reply.code(429).send({error:'lab_busy'});
      active++;
      session??=new SavedPreview(rendererEnv());
      let key,windowJob;
      const close=()=>{
        windowJob?.abort();
        if(key&&views.get(key)?.session===session)views.delete(key);
        session.close();
      };
      reply.raw.once('close',close);
      try{
        if(reply.raw.destroyed)return;
        const hint=req.body?.view;
        if(hint&&viewportEnabled()&&req.params.company===undefined&&typeof hint.run==='string'&&uuid.test(hint.run)){
          personal??=await personalIdentity?.(req);
          if(!personal)return reply.code(401).send();
          if(reply.raw.destroyed)return;
          key=viewKey(req,hint.run);
          if(views.has(key))return reply.code(409).send();
          if(session.view(hint.page,0))views.set(key,{session,principal:personal.principal,
            revision:req.body.expectedRevision,fingerprint:req.body.fingerprint});
        }
        const {expectedRevision:revision,fingerprint,trial}=req.body??{};
        if(key&&hint.window===true&&typeof fingerprint==='string'&&fingerprint.startsWith('rows-v1:')){
          reply.header('Cache-Control','no-store');
          if(!uuid.test(req.params.id)||!session.requestedPage||req.body.trialPatch)return reply.code(412).send();
          windowJob=new AbortController();
          try{
            const result=await rows.window(pool,{principal:personal.principal,id:req.params.id,revision,
              fingerprint,trial,page:session.requestedPage},job=>renderWindow(job,windowJob.signal),()=>session.cancelled);
            if(windowJob.signal.aborted)return reply.hijack();
            if(!result)return reply.code(412).send({error:'full_read_required'});
            return {...result,engineVersion:rendererIdentity.version};
          }catch(error){
            if(windowJob.signal.aborted)return reply.hijack();
            if(error.code==='STALE_CURRENT')return reply.code(409).send({error:'STALE_CURRENT'});
            return reply.code(503).send({error:'renderer_unavailable'});
          }
        }
        return await handle(req,reply,session,true,personal);
      }finally{
        reply.raw.off('close',close);
        close();
        active--;
      }
    };
    async function handle(req,reply,session,allowHead=true,authenticated){
      const {company}=req.params,body=req.body??{};
      let draft,head,id=req.params.id;
      if(scoped){
        const result=await scoped.loadDraft(req);
        if(!result)return reply.code(404).send({error:'draft_unavailable'});
        if(!result.ok)return reply.code(result.issues[0]?.code==='TEMPLATE_NOT_FOUND'?404:503).send(result);
        draft=result.value;
        id=draft.templateId;
        if(Object.hasOwn(body,'definition')||Object.hasOwn(body,'trialPatch'))return reply.code(422).send({error:'saved_draft_required'});
      }else if(id==='unsaved'){
        if(!working||!await canStart(req))return reply.code(404).send();
        if(!uuid.test(body.definition?.templateId)||typeof body.definition?.docKey!=='string')return reply.code(422).send({error:'invalid_definition'});
        draft={templateId:body.definition.templateId,docKey:body.definition.docKey,revision:0,fingerprint:'',definition:body.definition};
      }else{
        if(!uuid.test(id))return reply.code(404).send();
        const personal=company===undefined?authenticated??await personalIdentity?.(req):undefined;
        if(company===undefined&&!personal)return reply.code(401).send();
        const principal=personal?.principal??'company:'+company+':'+req.webDigest;
        const service=createAuthoring(pool,principal,{imagesEnabled:false,maxOutstanding:1},personal?undefined:grant(req,action));
        if(allowHead&&operation==='preview'&&body.firstPage===true){
          head=await service.previewHead(id);
          if(!head.ok)return reply.code(head.issues[0]?.code==='TEMPLATE_NOT_FOUND'?404:503).send(head);
        }
        const result=head?.value?head:session?await service.savedPreview(id,session)
          :await service.get(id,operation==='preview'&&body.firstPage!==true);
        if(!result.ok){
          if(result.issues[0]?.code==='STALE_CURRENT')return reply.code(409).send({error:'STALE_CURRENT'});
          return reply.code(result.issues[0]?.code==='TEMPLATE_NOT_FOUND'?404:503).send(result);
        }
        draft=result.value;
      }
      if(body.expectedRevision!==draft.revision||(id!=='unsaved'&&body.fingerprint!==draft.fingerprint))
        return reply.code(409).send({error:'STALE_CURRENT'});
      if(body.trialPatch)return reply.code(409).send({error:'trial_base_unavailable'});
      if(!body.trial?.data||typeof body.trial.data!=='object'||Array.isArray(body.trial.data)||
        !Array.isArray(body.trial.images)||!Array.isArray(body.trial.sections))return reply.code(422).send({error:'invalid_trial'});
      const savedDefinition=session?draft.fontSource:head?.value?.fontSource??draft.definition;
      if(working){
        if(body.definition?.templateId!==draft.templateId||body.definition.docKey!==draft.docKey)return reply.code(422).send({error:'invalid_definition'});
        draft={...draft,definition:body.definition};
      }
      // A saved session has the full draft in the renderer. A head receipt
      // alone never authorizes layout. Never accept the client's hash.
      let fingerprint=draft.fingerprint;
      if(!head?.value&&(scoped||operation!=='preview'||draft.state!=='ready'||!savedDefinition||typeof fingerprint!=='string'||!fingerprint)){
        const validation=validateTemplate(draft.definition);
        if(!validation.ok)return reply.code(422).send({issues:validation.issues.map(({code,path})=>({code,path}))});
        fingerprint=validation.value.fingerprint;
      }
      let refs=null;
      if(id!=='unsaved'){
        refs=await readReferences(pool,id,draft.revision);
        try{verifyReferences(savedDefinition,draft.fingerprint,refs);}
        catch{return reply.code(422).send({error:'font_not_ready'});}
        if(refs&&working)refs={...refs,definitionFingerprint:fingerprint};
      }
      const {snapshot}=await resolveFontReadiness(pool,working?draft.definition:savedDefinition,fingerprint,refs,undefined,undefined,{deferFiles:true});
      if(!snapshot)return reply.code(422).send({error:'font_not_ready'});
      let allocated=false;
      try{
        let importLayout;
        if(!scoped&&company!==undefined&&id!=='unsaved'&&(!working||fingerprint===draft.fingerprint)){
          const {rows:[entry]}=await pool.query('SELECT layout_json FROM draft_import_layouts WHERE template_id=$1 AND definition_fingerprint=$2',
            [id,draft.fingerprint]);
          importLayout=entry?.layout_json;
        }
        const workerFonts=operation==='preview'?browserFonts(snapshot):undefined;
        // Optional handshake for a saved, authorized draft. It grants no render
        // or export capability. The full request repeats all access checks.
        if(!scoped&&body.firstPage===true&&workerFonts&&!importLayout){
          reply.header('Cache-Control','no-store');
          return {firstPage:true,engineVersion:rendererIdentity.version,workerFonts,
            revision:draft.revision,fingerprint:draft.fingerprint};
        }
        // Imported layouts or unavailable worker bindings need the original
        // full-render path. Never pass the style projection to the renderer.
        if(head?.value)return handle(req,reply,undefined,false);
        if(!session){
          if(active>=2&&pending)release();
          if(active>=2)return reply.code(429).send({error:'lab_busy'});
          active++;
          allocated=true;
        }
        const output=session
          ?await session.layout(draft.revision,fingerprint,body.trial,snapshot,importLayout,
            company===undefined&&!importLayout&&process.env.FLOWDOC_PERSONAL_LAYOUT_SLICES==='1',
            viewportEnabled()&&process.env.FLOWDOC_PERSONAL_PAGE_WINDOW==='1'&&body.view?.window===true)
          :await render({operation,draft,body,snapshot,importLayout});
        reply.header('Cache-Control','no-store');
        if(scoped&&!await scoped.canRead(req))return reply.code(404).send({error:'draft_unavailable'});
        if(output.status!==200)return reply.code(output.status).send(output.body);
        if(operation==='export')return reply.header('X-FlowDoc-Warnings',output.warningCount).type(output.mediaType).send(Buffer.from(output.bytes,'base64'));
        retain(req,output.body.previewId,action,output.assets);
        if(scoped){
          const {workerFonts,...preview}=output.body;
          return preview;
        }
        if(workerFonts)return {...output.body,workerFonts};
        return output.body;
      }catch{return reply.code(503).send({error:'renderer_unavailable'});}
      finally{if(allocated)active--;}
    }
  }
  function registerPreviewRoutes(base,operations){
    app.get(base+'/preview-runs/:run/assets/:asset',serveAsset);
    for(const operation of operations)app.post(base+'/'+operation,{bodyLimit:8*1024*1024},renderRequest(operation));
  }
  if(scoped)registerPreviewRoutes(scoped.base??'/api/editor/embed/drafts/:draftId',['preview']);
  else{
    registerPreviewRoutes(companyBase,['preview','working-preview','export']);
    if(personalIdentity)registerPreviewRoutes('/api/editor-phase1/drafts/:id',['preview','export']);
  }
}
