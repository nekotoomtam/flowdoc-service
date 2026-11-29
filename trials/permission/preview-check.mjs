import {permissionAccounts} from './permission-identity.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import Fastify from 'fastify';
import pg from 'pg';
import {registerCompanyLibrary} from './company-library.mjs';
import {companyPreviewReady} from './company-preview.mjs';

const pool=new pg.Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const app=Fastify();
try{
  // Run on the isolated company fixture, with May's direct edit grant changed to read.
  const keys=new Map((await pool.query(`SELECT login,key_digest FROM ${permissionAccounts} WHERE login IN ('A','May')`)).rows.map(r=>[r.login,r.key_digest]));
  let user='A';
  app.addHook('onRequest',async(req,reply)=>{if(!keys.has(user))return reply.code(401).send();req.webDigest=keys.get(user);});
  registerCompanyLibrary(app,pool);
  const doc=(await pool.query("SELECT t.tpl_id AS id FROM templates t JOIN scope_paths s ON s.sp_template_id=t.tpl_id WHERE t.tpl_doc_key LIKE 'editor-draft-company-a-one%' AND s.sp_company='A' AND s.sp_key_digest=$1 AND s.sp_action='read' LIMIT 1",[keys.get('May')])).rows[0];
  assert.ok(doc,'The fixture must grant May read on the company A draft.');
  const url='/api/companies/A/drafts/'+doc.id;
  const get=await app.inject({url});
  assert.equal(get.statusCode,200,get.body);
  const {value:draft}=get.json();
  assert.equal(await companyPreviewReady(),true);
  const img='0bc4b182-64b1-4a07-aa29-eb0a2eff1879',caption='Excel line 23';
  const trial={data:{},sections:[{sectionKey:'S0002',instanceKey:'I0001',data:{details:[{format:'evidence',data:{photo:img,caption}}]}}],
    images:[{id:img,bytes:(await readFile(new URL('../../examples/page-system-image.png',import.meta.url))).toString('base64')}],blanks:[]};
  const payload={expectedRevision:draft.revision,fingerprint:draft.fingerprint,trial};
  const post=(suffix,body=payload)=>app.inject({url:url+suffix,method:'POST',payload:body});
  user='anonymous';assert.equal((await post('/preview')).statusCode,401);
  user='May';
  const saved=await post('/preview');
  assert.equal(saved.statusCode,200,saved.body.slice(0,500));
  const original=saved.json();
  const find=(response,value)=>response.pages.flatMap(page=>page.lines).find(line=>line.text===value);
  assert.ok(find(original,caption)?.edit,'Rendered field must carry the paper editing binding');
  assert.ok(original.pageCount>=1);assert.equal(original.renderPath,'engine-layout');
  const imageId=original.pages.flatMap(p=>p.sampleImages)[0]?.assetId??original.pages.flatMap(p=>p.sampleImages)[0]?.resourceId;
  const images=original.pages.flatMap(p=>p.sampleImages);
  const id=imageId??images[0]?.imageId;
  assert.ok(id,JSON.stringify(images[0]));
  const asset=url+'/preview-runs/'+original.previewId+'/assets/'+id;
  assert.equal((await app.inject({url:asset})).statusCode,200);
  assert.equal((await post('/working-preview',{...payload,definition:draft.definition})).statusCode,404);
  assert.equal((await post('/preview',{...payload,expectedRevision:draft.revision+1})).statusCode,409);
  user='A';
  assert.equal((await app.inject({url:asset})).statusCode,404);
  const edited=structuredClone(payload);
  edited.definition=structuredClone(draft.definition);
  edited.definition.styles.body.fontSize={unit:'pt',value:18};
  edited.trial.sections[0].data.details[0].data.caption='Edited on paper';
  const working=await post('/working-preview',edited);
  assert.equal(working.statusCode,200,working.body.slice(0,500));
  const revised=find(working.json(),'Edited on paper');
  assert.ok(revised?.edit);assert.equal(revised.fontSizePt,18);
  assert.deepEqual((await app.inject({url})).json().value.definition,draft.definition);
  for(const [format,magic] of [['pdf','%PDF-'],['docx','PK']]){
    const file=await post('/export',{...payload,format,trial:edited.trial});
    assert.equal(file.statusCode,200,file.body.slice(0,400));
    assert.equal(file.rawPayload.subarray(0,magic.length).toString(),magic);
    console.log(format,file.rawPayload.length,'bytes',file.headers['content-type']);
  }
  user='May';assert.equal((await app.inject({url:url+'/temporary-data',method:'DELETE'})).statusCode,204);
  assert.equal((await app.inject({url:asset})).statusCode,404);
  console.log('PASS saved/working rendering, editable paper caption, image scope and clear, stale/readonly denial, PDF and DOCX');
}finally{await app.close();await pool.end();}
