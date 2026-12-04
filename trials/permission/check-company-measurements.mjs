import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import Fastify from 'fastify';
import {registerCompanyMeasurements} from './company-measurements.mjs';
const definition=JSON.parse(await readFile(new URL('../../examples/row-groups-template.json',import.meta.url),'utf8'));
const sampleRequest=JSON.parse(await readFile(new URL('../../examples/row-groups-request.json',import.meta.url),'utf8'));
const url='/api/companies/test/drafts/'+definition.templateId+'/measurements';
let authorized=false;
const pool={connect:async()=>pool,release(){},async query(sql){
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql))return {};
  if(sql.includes('FROM perm_owners o'))return {rowCount:authorized?1:0,rows:authorized?[{revision:2,editable:true,doc_key:definition.docKey}]:[]};
  if(sql.includes('to_regclass'))return {rows:[{present:false}]};
  throw Error('Unexpected query');
}};
const app=Fastify();
registerCompanyMeasurements(app,pool);
try{
  const post=payload=>app.inject({method:'POST',url,payload});
  assert.equal((await post({definition})).statusCode,404);
  authorized=true;
  assert.equal((await post({definition:{...definition,docKey:'other'}})).statusCode,422);
  assert.equal((await post({definition,revision:1})).statusCode,409);
  for(const sample of [sampleRequest,undefined]){
    const result=await post({definition,sampleRequest:sample,revision:2});
    assert.equal(result.statusCode,200,result.body.slice(0,500));
    const {pages}=result.json();
    const tables=pages.flatMap(page=>{
      assert.ok(page.image.startsWith('data:image/png;base64,iVBOR'));
      for(const {ref,rect:[left,top,right,bottom]} of page.tables){
        assert.ok(ref.sectionId===definition.sections[0].id);
        assert.equal(definition.areaFormats[ref.formatId].fragment.nodes[ref.nodeId].type,'table');
        assert.ok(0<=left&&left<right&&right<=page.width);
        assert.ok(0<=top&&top<bottom&&bottom<=page.height);
      }
      return page.tables;
    });
    assert.ok(tables.length>0);
    console.log(sample?'explicit sample':'generated sample',pages.length,'pages',tables.length,'table fragments');
  }
}finally{await app.close();}

if(process.env.PERMISSION_MEASURE_DATABASE){
  const {Pool}=await import('pg');
  const {assemble}=await import('../../dist/templates/assembly.js');
  const {readRecord}=await import('../../dist/templates/storage.js');
  const {documentAccess}=await import('./company-library.mjs');
  const realPool=new Pool();
  const server=Fastify();
  try{
    const {rows}=await realPool.query(`SELECT DISTINCT sp.sp_company AS company,sp.sp_key_digest AS key_digest,sp.sp_template_id AS template_id
      FROM scope_paths sp JOIN perm_owners o ON o.po_template_id=sp.sp_template_id AND o.po_customer=sp.sp_company
      WHERE sp.sp_action='read' AND o.po_trashed_at IS NULL AND NOT EXISTS(
        SELECT FROM scope_paths e WHERE e.sp_key_digest=sp.sp_key_digest AND e.sp_company=sp.sp_company
          AND e.sp_template_id=sp.sp_template_id AND e.sp_action='edit')`);
    let target;
    for(const row of rows){
      const rights=await realPool.query(`SELECT ${documentAccess('edit','$3')} AS editable`,
        [row.key_digest,row.company,row.template_id]);
      if(!rights.rows[0].editable){target=row;break;}
    }
    assert.ok(target,'Test database needs a read-only company member');
    let digest=target.key_digest;
    server.addHook('onRequest',async request=>{request.webDigest=digest;});
    registerCompanyMeasurements(server,realPool);
    const record=await readRecord(realPool,target.template_id),saved=assemble(record,1);
    const path='/api/companies/'+encodeURIComponent(target.company)+'/drafts/'+target.template_id+'/measurements';
    const post=definition=>server.inject({method:'POST',url:path,payload:{definition,revision:record.revision}});
    assert.equal((await post({...saved,name:saved.name+' changed'})).statusCode,403);
    const result=await post(saved);
    assert.equal(result.statusCode,200,result.body.slice(0,500));
    digest='unrecognized-test-account';
    assert.equal((await post(saved)).statusCode,404);
    console.log('PostgreSQL read-only member: saved rendered, modified rejected, unauthorized rejected');
  }finally{await server.close();await realPool.end();}
}
