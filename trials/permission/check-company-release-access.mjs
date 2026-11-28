import assert from 'node:assert/strict';
import Fastify from 'fastify';
import pg from 'pg';
import {companyConsumer,companyTaskResolver,registerCompanyReleases} from './company-releases.mjs';

const pool=new pg.Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const app=Fastify();
try{
  assert.equal((await pool.query('SELECT current_database() db')).rows[0].db,'permission_may_versions');
  const {rows:[doc]}=await pool.query(`SELECT o.template_id AS id,t.doc_key FROM perm_owners o JOIN templates t ON t.id=o.template_id
    WHERE o.customer='A' AND o.trashed_at IS NULL AND EXISTS(SELECT FROM template_versions v WHERE v.template_id=t.id)
    AND NOT EXISTS(SELECT FROM scope_paths sp JOIN perm_web_accounts w USING(key_digest)
      WHERE w.login IN ('May','B') AND sp.company=o.customer AND sp.template_id=o.template_id AND sp.action='publish') LIMIT 1`);
  const {rows}=await pool.query("SELECT login,key_digest FROM perm_web_accounts WHERE login IN ('A','May','B')");
  const keys=new Map(rows.map(row=>[row.login,row.key_digest]));
  let login='May';
  app.addHook('onRequest',async req=>{req.webDigest=keys.get(login);});
  registerCompanyReleases(app,pool);
  const endpoint='/api/companies/A/drafts/'+doc.id;
  const body={revision:1,fingerprint:'stale',latest:0,requestId:crypto.randomUUID()};
  for(const [method,path,payload] of [['GET','/baseline'],['POST','/publish-baseline',body],['PUT','/baseline',{version:1,pinned:null,latest:1}]]){
    for(const actor of ['May','B']){
      login=actor;
      assert.equal((await app.inject({method,url:endpoint+path,payload})).statusCode,403);
    }
  }
  login='A';
  const state=await app.inject({url:endpoint+'/baseline'});
  assert.equal(state.statusCode,200);
  assert.deepEqual(state.json().consumer,companyConsumer('A'));
  for(const [method,path,payload] of [['POST','/publish-baseline',body],['PUT','/baseline',{version:1,pinned:null,latest:2147483647}]]){
    assert.equal((await app.inject({method,url:endpoint+path,payload})).statusCode,409);
  }
  const token=crypto.randomUUID();
  const resolveA=companyTaskResolver(pool,'A',token,[doc.doc_key]);
  assert.equal(await resolveA('Bearer '+crypto.randomUUID()),null);
  const identity=await resolveA('Bearer '+token);
  assert.equal(identity.ownerKey,state.json().consumer.ownerKey);
  assert(identity.docKeys.includes(doc.doc_key));
  assert(!(await companyTaskResolver(pool,'B',token,[doc.doc_key])('Bearer '+token)).docKeys.includes(doc.doc_key));
  assert.deepEqual((await companyTaskResolver(pool,'A',token,[])('Bearer '+token)).docKeys,[]);
  console.log('PASS ungranted release and pin denied, stale writes rejected, task credentials isolated by company');
}finally{await app.close();await pool.end();}
