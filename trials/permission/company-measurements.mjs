import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {resolve as resolvePath} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateTemplate,prepareGeneration,composeDocument} from '@flowdoc/core';
import {documentAccess} from './company-library.mjs';
import {rendererIdentity} from '../../dist/fonts/snapshot.js';
import {resolveFontReadiness} from '../../dist/fonts/readiness.js';
import {transaction} from '../../dist/db/connection.js';
import {assemble} from '../../dist/templates/assembly.js';
import {readRecord} from '../../dist/templates/storage.js';
import {readReferences,verifyReferences,fontTuples,tupleKey} from '../../dist/fonts/retention.js';

const root=fileURLToPath(new URL('../../',import.meta.url));
const worker=new URL('./measurement-render.mjs',import.meta.url);
const extractor=fileURLToPath(new URL('./measurement-pages.py',import.meta.url));

function sampleFor(definition){
  // One record per declared section and format makes authored tables visible.
  const images=Object.create(null),sampleImageId=randomUUID();
  function values(schema){
    const fields=Object.create(null);
    for(const [key,f] of Object.entries(schema.fields)){
      if(f.computed||f.formula)continue;
      if(f.default!==undefined){fields[key]=f.default;continue;}
      switch(f.type){
        case 'area':fields[key]=Object.values(definition.areaFormats??{}).filter(a=>a.ownerAreaId===f.areaId)
          .map(a=>({format:a.key,data:values(a.inputSchema)}));break;
        case 'array':fields[key]=[values(f.items)];break;
        case 'number':fields[key]=1;break;
        case 'date':fields[key]='2026-01-01';break;
        case 'link':fields[key]={type:'url',value:'https://example.com'};break;
        case 'image':
          if(f.required){
            fields[key]=sampleImageId;
            images[sampleImageId]='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4//8/AwAI/AL+hc2rNAAAAABJRU5ErkJggg==';
          }
          break;
        case 'string':fields[key]=f.label||key;break;
      }
    }
    return fields;
  }
  const sample={data:values(definition.globalSchema),sections:definition.sections.map((s,i)=>({
    sectionKey:s.sectionKey,instanceKey:'Sample'+(i+1),data:values(s.inputSchema),
    ...(s.header?{header:values(s.header.inputSchema)}:{}),...(s.footer?{footer:values(s.footer.inputSchema)}:{})}))};
  return {sample,images};
}
function run(program,args,input){
  return new Promise((resolve,reject)=>{
    const child=execFile(program,args,{cwd:root,windowsHide:true,maxBuffer:64*1024*1024,timeout:120000},
      (error,stdout)=>error?reject(Error('Runtime unavailable')):resolve(stdout));
    child.stdin.on('error',()=>{});
    child.stdin.end(input);
  });
}
const runtimeImage=()=>process.env.FLOWDOC_COMPANY_PREVIEW_IMAGE||(process.platform==='win32'?'flowdoc-company-preview:local':'');
const python=()=>process.env.PERMISSION_MEASURE_PYTHON??'python';
let probe,probeUntil=0;
export function companyMeasurementsAvailable(){
  if(probe&&Date.now()<probeUntil)return probe;
  probeUntil=Date.now()+60000;
  const image=runtimeImage();
  const args=['--input-type=module','-e',"import {rendererIdentity} from './dist/fonts/snapshot.js'; process.stdout.write(rendererIdentity.sha256)"];
  const runtime=image?run('docker',['run','--pull=never','--rm','--network','none','--entrypoint','node',image,...args]):run(process.execPath,args);
  probe=Promise.all([runtime,run(python(),['-c','import pymupdf'])]).then(([hash])=>hash===rendererIdentity.sha256,()=>false);
  return probe;
}
export async function measureCompanyDocument(document,images,snapshot){
  const source=await readFile(worker,'utf8');
  const image=runtimeImage();
  const args=['--input-type=module','-e',source];
  let program=process.execPath;
  if(image){
    program='docker';
    const options=['run','--pull=never','--rm','-i','--network','none','--memory','1g','--pids-limit','128'];
    if(snapshot.bindings.length){
      const fontDir=resolvePath(process.env.FONT_STORAGE_DIR??'staging/fonts');
      options.push('--mount','type=bind,readonly,src='+fontDir+',dst=/company-fonts','-e','FONT_STORAGE_DIR=/company-fonts');
    }
    args.unshift(...options,'--entrypoint','node',image);
  }
  const rendered=await run(program,args,JSON.stringify({document,images,snapshot}));
  return JSON.parse(await run(python(),[extractor],rendered));
}

export function registerCompanyMeasurements(app,pool,readSample=async()=>({})){
  let active=0;
  app.post('/api/companies/:company/drafts/:id/measurements',{
    schema:{params:{type:'object',properties:{id:{type:'string',format:'uuid'}}}},
  },async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const {company,id}=req.params;
    const {definition,revision,sampleRequest}=req.body??{};
    let admitted=false;
    try{
      const admission=await transaction(pool,async client=>{
        const access=await client.query(`SELECT t.tpl_doc_key AS doc_key,c.tc_revision AS revision,${documentAccess('edit','$3')} AS editable
          FROM perm_owners o JOIN templates t ON t.tpl_id=o.po_template_id JOIN template_current c ON c.tc_template_id=o.po_template_id
          WHERE o.po_customer=$2 AND t.tpl_id=$3 AND o.po_trashed_at IS NULL AND ${documentAccess('read','$3')}
          FOR SHARE OF o,c,t`,[req.webDigest,company,id]);
        if(!access.rowCount)return {status:404};
        const current=access.rows[0];
        if(revision!==undefined&&revision!==current.revision)return {status:409};
        if(definition?.templateId!==id||definition.docKey!==current.doc_key)return {status:422};
        if(active>=2)return {status:429};
        active++;admitted=true;
        const template=validateTemplate(definition);
        if(!template.ok)return {status:422,error:template};
        const fingerprint=template.value.fingerprint;
        let retained=await readReferences(client,id,current.revision);
        if(!current.editable||definition.schemaVersion===2||retained){
          const saved=validateTemplate(assemble(await readRecord(client,id),1));
          if(!saved.ok)return {status:503};
          if(!current.editable&&saved.value.fingerprint!==fingerprint)return {status:403};
          verifyReferences(saved.value.definition,saved.value.fingerprint,retained);
          if(retained&&fingerprint!==retained.definitionFingerprint){
            // Retired faces are eligible only when retained by this exact saved
            // revision and still present in its verified selection.
            const allowed=new Set(fontTuples(saved.value.definition).map(tupleKey));
            retained={...retained,definitionFingerprint:fingerprint,bindings:retained.bindings.filter(f=>allowed.has(tupleKey(f)))};
          }
        }
        const fonts=await resolveFontReadiness(client,definition,fingerprint,retained,undefined,undefined,{deferFiles:true});
        return fonts.snapshot?{template:template.value,snapshot:fonts.snapshot}:{status:422,error:{code:'SAMPLE_FONT_UNAVAILABLE'}};
      });
      if(admission.status)return reply.code(admission.status).send(admission.error);
      const temporary=await readSample(company,req.webDigest,id);
      const sample=sampleRequest??temporary?.importSample??definition.examples?.[0]?.request;
      const fallback=sample?undefined:sampleFor(definition);
      const data=sample??fallback.sample;
      const images={...fallback?.images,...temporary?.importImages};
      const input={...data,docKey:definition.docKey,version:definition.version};
      const prepared=prepareGeneration(admission.template,input);
      if(!prepared.ok)return reply.code(422).send(prepared);
      const doc=composeDocument(admission.template,prepared.value);
      if(!doc.ok)return reply.code(422).send(doc);
      const scopes=[doc.value,...doc.value.sections.flatMap(s=>[s.header,s.footer]).filter(Boolean)];
      for(const scope of scopes)for(const n of Object.values(scope.nodes)){
        if(n.type==='image'&&n.props.resourceId&&!Object.hasOwn(images,n.props.resourceId))
          return reply.code(422).send({code:'SAMPLE_IMAGE_UNAVAILABLE'});
      }
      return await measureCompanyDocument(doc.value,images,admission.snapshot);
    }catch{return reply.code(503).send({code:'MEASUREMENT_UNAVAILABLE'});}
    finally{if(admitted)active--;}
  });
}
