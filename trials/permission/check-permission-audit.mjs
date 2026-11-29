import assert from 'node:assert/strict';
import Fastify from 'fastify';
import pg from 'pg';
import {beginPermissionAudit,registerPermissionAudit} from './permission-audit.mjs';

// Run after review-policy.sql and permission-audit.sql on a copy of the A/May trial DB.
const pool=new pg.Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const client=await pool.connect();
const app=Fastify();
try{
  const {rows:[db]}=await client.query('SELECT current_database() AS name');
  assert.match(db.name,/^permission_audit_/);
  const {rows:[owner]}=await client.query(`SELECT w.key_digest,o.company FROM perm_company_owners o JOIN perm_web_accounts w USING(account_id)
    WHERE o.company='A'`);
  const {rows:[target]}=await client.query(`SELECT o.template_id AS id,t.name FROM perm_owners o JOIN templates t ON t.id=o.template_id WHERE o.customer=$1 LIMIT 1`,[owner.company]);
  const {rows:[other]}=await client.query("SELECT key_digest FROM perm_web_accounts WHERE login='May'");
  let digest=owner.key_digest;
  app.addHook('onRequest',async req=>{req.webDigest=digest;});
  registerPermissionAudit(app,pool);
  const endpoint='/api/companies/'+encodeURIComponent(owner.company)+'/permission-history';
  const before=(await app.inject({url:endpoint})).json();
  assert(Array.isArray(before.events));
  await client.query('BEGIN');
  const audit=await beginPermissionAudit(client,{company:owner.company,actorDigest:digest,action:'review-policy',documentId:target.id});
  await client.query('UPDATE perm_owners SET review_required=NOT review_required WHERE template_id=$1',[target.id]);
  await audit.record();
  const {rows:[event]}=await client.query('SELECT * FROM permission_audit_events WHERE company=$1 ORDER BY id DESC LIMIT 1',[owner.company]);
  assert.equal(event.action,'review-policy');
  assert.equal(event.actor_name,'A');
  assert.equal(event.before_rows[0].document_name,target.name);
  assert.notEqual(event.before_rows[0].value,event.after_rows[0].value);
  await client.query('ROLLBACK');
  assert.deepEqual((await app.inject({url:endpoint})).json(),before);
  assert.equal((await app.inject({url:endpoint+'/'+event.id})).statusCode,404);
  digest=other.key_digest;
  for(const suffix of ['', '/filters','/'+event.id])assert.equal((await app.inject({url:endpoint+suffix})).statusCode,403);
  console.log('PASS read authorization, in-transaction historical snapshot and rollback');
}finally{
  await client.query('ROLLBACK');client.release();await app.close();await pool.end();
}
