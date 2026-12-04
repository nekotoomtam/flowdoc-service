import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Pool} from 'pg';
import {migrateThrough,standalonePermissionBaseline} from './migrate-staged.mjs';
import {createAuthoring} from '../../dist/authoring/service.js';
import {checkTagManagement} from './check-tags.mjs';
import {scopedEditor} from './editor.mjs';

const url = new URL(process.env.PERMISSION_TRIAL_DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.match(url.pathname,/^\/permission_lab[0-9]*$/);
const pool = new Pool({connectionString:url.href});
const app = scopedEditor(pool);
try {
  assert.equal((await pool.query("SELECT to_regclass('public.templates') AS t")).rows[0].t,null,'use a fresh trial database');
  assert.equal((await migrateThrough(pool,standalonePermissionBaseline)).ok,true);
  await pool.query((await readFile(new URL('./schema.sql',import.meta.url),'utf8')).replace('REFERENCES templates(id)','REFERENCES templates'));
  await pool.query(await readFile(new URL('../../migrations/038_permission_principal_columns.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../../migrations/041_permission_tag_ownership_columns.sql',import.meta.url),'utf8'));
  const legacy = createAuthoring(pool,'fixture-owner',{maxOutstanding:1,imagesEnabled:false});
  const docs = {};
  for(const company of ['A','B','unassigned']){
    const created=await legacy.create({name:'Shared title',docKey:company,idempotencyKey:company});
    assert.equal(created.ok,true);
    docs[company]=created.value.templateId;
    if(company!=='unassigned') await pool.query('INSERT INTO perm_owners VALUES ($1,$2)',[docs[company],company]);
  }
  await pool.query(`
    INSERT INTO perm_members VALUES ('P','May'),('P','Nid');
    INSERT INTO perm_tags VALUES ('P','reader'),('P','editor');
    INSERT INTO perm_tag_actions VALUES ('P','reader','view'),('P','editor','view'),('P','editor','edit');
    INSERT INTO perm_delegations VALUES ('A','P','view'),('B','P','view'),('B','P','edit');
    INSERT INTO perm_assignments VALUES ('P','May','A','reader'),('P','May','B','editor'),('P','Nid','B','reader');
  `);
  async function key(actor,company,edit){
    const token=randomBytes(32).toString('hex');
    await pool.query('INSERT INTO perm_keys VALUES ($1,$2,$3,$4,$5)',[createHash('sha256').update(token).digest('hex'),actor,'P',company,edit]);
    return token;
  }
  await checkTagManagement(pool,app,key);
  const mayA=await key('May','A',true),mayB=await key('May','B',true),nidB=await key('Nid','B',true);
  const readonlyB=await key('May','B',false);
  const def=JSON.parse(await readFile(new URL('../../examples/area-document-template.json',import.meta.url)));
  async function check(token,company,method,expected){
    const res=await app.inject({url:'/authoring/drafts/'+docs[company],method,
      headers:{authorization:'Bearer '+token,'x-company':'B','x-user':'May'},
      ...(method==='PUT'?{payload:{expectedRevision:0,idempotencyKey:'save',definition:{...def,templateId:docs[company],docKey:company}}}:{})});
    assert.equal(res.statusCode,expected,res.body);
  }
  await check(mayA,'A','GET',200);
  await check(mayA,'A','PUT',404);
  await check(mayA,'B','GET',404);
  await check(mayB,'unassigned','GET',404);
  await check(nidB,'B','GET',200);
  await check(nidB,'B','PUT',404);
  await check(readonlyB,'B','PUT',404);
  await check(mayB,'B','PUT',200);
  await pool.query("DELETE FROM perm_delegations WHERE pd_customer='B' AND pd_action='edit'");
  await check(mayB,'B','PUT',404);
  await check(mayB,'B','GET',200);
  await check(mayA,'A','GET',200);
  await pool.query("DELETE FROM perm_members WHERE pm_actor='May'");
  await check(mayB,'B','GET',401);
  await check(nidB,'B','GET',200);
  console.log('13 HTTP checks passed against PostgreSQL');
}finally{await app.close();await pool.end();}
