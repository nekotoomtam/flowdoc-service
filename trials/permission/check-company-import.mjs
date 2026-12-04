import {permissionAccounts} from './permission-identity.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {copyFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import Fastify from 'fastify';
import {Pool} from 'pg';
import {registerCompanyLibrary} from './company-library.mjs';

// This replay accepts the exact PDF and measured assets used for a saved model answer.
const fixture=resolve(process.argv[2]);
const source=await readFile(join(fixture,'selected.pdf'));
const pool=new Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const app=Fastify({logger:false});
try{
  assert.match((await pool.query('SELECT current_database() db')).rows[0].db,/^permission_import_offline_/);
  const accounts=new Map((await pool.query(`SELECT login,key_digest FROM ${permissionAccounts} WHERE login IN ('A','May')`)).rows.map(r=>[r.login,r.key_digest]));
  assert.equal(accounts.size,2);
  app.addHook('onRequest',async req=>{req.webDigest=accounts.get(req.headers['x-test-account']);});
  let generated=0;
  registerCompanyLibrary(app,pool,{companyImportOptions:{
    workerReady:async()=>true,
    async generateDraft(prepared){
      generated++;
      assert.deepEqual(await readFile(join(prepared,'selected.pdf')),source);
      const identity=JSON.parse(await readFile(join(fixture,'identity.json'),'utf8'));
      for(const k of Object.keys(identity.assets))assert.deepEqual(await readFile(join(prepared,k+'.png')),await readFile(join(fixture,k+'.png')));
      for(const name of ['identity.json','draft.json'])await copyFile(join(fixture,name),join(prepared,name));
    },
  }});
  const route='/api/companies/A/pdf-import/'+randomUUID();
  const call=(method,url,who='A',file)=>app.inject({method,url,headers:{'x-test-account':who,...(file?{'content-type':'application/pdf','x-selected-pages':'1'}:{})},payload:file});
  assert.equal((await call('POST',route,'May',source)).statusCode,403);
  assert.equal((await call('POST',route,'A',source)).statusCode,202);
  assert.equal((await call('POST',route,'A',source)).statusCode,200);
  assert.equal((await call('POST',route,'A',Buffer.concat([source,Buffer.from('1')]))).statusCode,409);
  let state;
  for(let i=0;i<600;i++){
    state=(await call('GET',route)).json();
    if(['ready','stopped','failed'].includes(state.stage))break;
    await delay(100);
  }
  assert.equal(state.stage,'ready',JSON.stringify(state));assert.equal(generated,1);
  const draft='/api/companies/A/drafts/'+state.templateId;
  const current=(await call('GET',draft)).json().value;
  assert.equal(current.revision,1);
  assert.deepEqual(current.definition.examples,[]);
  const temp=draft+'/temporary-data';
  assert.equal((await call('GET',temp,'May')).statusCode,403);
  const sample=(await call('GET',temp)).json();
  assert.equal(sample.importSample.docKey,current.docKey);
  assert(Object.keys(sample.importImages).length>0);


  const catalog=(await call('GET','/api/companies/A/catalog')).json();
  assert(catalog.items.some(item=>item.templateId===state.templateId));
  const privateValues=new Set(),definition=JSON.stringify(current.definition);
  JSON.stringify(sample.importSample.sections,(_key,value)=>{
    if(typeof value==='string'&&value.length>=8&&!definition.includes(value))privateValues.add(value);
    return value;
  });
  assert(privateValues.size>0);
  const {rows:[stored]}=await pool.query('SELECT c.tc_payload::text AS payload,o.po_customer AS customer FROM template_current c JOIN perm_owners o ON o.po_template_id=c.tc_template_id WHERE c.tc_template_id=$1',[state.templateId]);
  assert.equal(stored.customer,'A');for(const value of privateValues)assert(!stored.payload.includes(value));
  assert.equal((await call('DELETE',temp)).statusCode,204);
  assert.deepEqual((await call('GET',temp)).json(),{});
  assert.equal((await call('GET',draft)).json().value.revision,1);
  const stoppedRoute='/api/companies/A/pdf-import/'+randomUUID();
  assert.equal((await call('POST',stoppedRoute,'A',source)).statusCode,202);
  assert.equal((await call('DELETE',stoppedRoute)).statusCode,202);
  for(let i=0;i<100;i++){
    if((await call('GET',stoppedRoute)).json().stage==='stopped')break;
    await delay(30);
  }
  assert.equal((await call('GET',stoppedRoute)).json().stage,'stopped');assert.equal(generated,1);
  console.log(JSON.stringify({status:'PASS',templateId:state.templateId,name:current.name,revision:current.revision,temporaryImageCount:Object.keys(sample.importImages).length,modelCalls:0,checks:['prepare actual PDF','exact extracted assets','saved model answer','compose and persist','company catalog','owner-only temporary sample and deletion','retry and conflict','cancellation']}));
}finally{await app.close();await pool.end();}
