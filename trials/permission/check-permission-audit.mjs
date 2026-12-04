import {permissionAccounts} from './permission-identity.mjs';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import pg from 'pg';
import {beginPermissionAudit,registerPermissionAudit} from './permission-audit.mjs';

// Run on a migrated copy of the A/May permission trial database.
const pool=new pg.Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const client=await pool.connect();
const app=Fastify();
try{
  const {rows:[db]}=await client.query('SELECT current_database() AS name');
  assert.match(db.name,/^permission_audit_/);
  const {rows:[owner]}=await client.query(`SELECT w.key_digest,o.pco_company AS company FROM perm_company_owners o JOIN ${permissionAccounts} w ON w.account_id=o.pco_account_id
    WHERE o.pco_company='A'`);
  const {rows:[target]}=await client.query(`SELECT o.po_template_id AS id,t.tpl_name AS name FROM perm_owners o JOIN templates t ON t.tpl_id=o.po_template_id WHERE o.po_customer=$1 LIMIT 1`,[owner.company]);
  const {rows:[other]}=await client.query(`SELECT key_digest FROM ${permissionAccounts} WHERE login='May'`);
  let digest=owner.key_digest;
  app.addHook('onRequest',async req=>{req.webDigest=digest;});
  registerPermissionAudit(app,pool);
  const endpoint='/api/companies/'+encodeURIComponent(owner.company)+'/permission-history';
  const before=(await app.inject({url:endpoint})).json();
  assert(Array.isArray(before.events));
  await client.query('BEGIN');
  const audit=await beginPermissionAudit(client,{company:owner.company,actorDigest:digest,action:'review-policy',documentId:target.id});
  await client.query('UPDATE perm_owners SET po_review_required=NOT po_review_required WHERE po_template_id=$1',[target.id]);
  await audit.record();
  const {rows:[event]}=await client.query('SELECT pae_id,pae_action,pae_actor_name,pae_before_rows,pae_after_rows FROM permission_audit_events WHERE pae_company=$1 ORDER BY pae_id DESC LIMIT 1',[owner.company]);
  assert.equal(event.pae_action,'review-policy');
  assert.equal(event.pae_actor_name,'A');
  assert.equal(event.pae_before_rows[0].document_name,target.name);
  assert.notEqual(event.pae_before_rows[0].value,event.pae_after_rows[0].value);
  await client.query('ROLLBACK');
  assert.deepEqual((await app.inject({url:endpoint})).json(),before);
  assert.equal((await app.inject({url:endpoint+'/'+event.pae_id})).statusCode,404);
  digest=other.key_digest;
  for(const suffix of ['', '/filters','/'+event.pae_id])assert.equal((await app.inject({url:endpoint+suffix})).statusCode,403);
  console.log('PASS read authorization, in-transaction historical snapshot and rollback');
}finally{
  await client.query('ROLLBACK');client.release();await app.close();await pool.end();
}
