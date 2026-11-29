import assert from 'node:assert/strict';
import Fastify from 'fastify';
import pg from 'pg';
import {registerCompanyLibrary} from './company-library.mjs';
import {registerCompanySpaces} from './company-spaces.mjs';

// Uses the scoped version lab fixtures. Even changes made through routes here roll back.
assert.equal(process.env.PERMISSION_DOCUMENT_SCOPES,'1');
const pool=new pg.Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const client=await pool.connect(),app=Fastify({logger:false});
try{
  assert.equal((await client.query('SELECT current_database() AS db')).rows[0].db,'permission_may_versions');
  await client.query('BEGIN');
  for(const table of ['perm_company_member_tags','perm_company_tag_managers']){
    await client.query(`DELETE FROM ${table} membership USING perm_web_accounts a WHERE membership.account_id=a.account_id
      AND membership.company='A' AND a.login IN ('A','B')`);
  }
  await client.query("UPDATE perm_company_access m SET can_invite=false FROM perm_company_owners o WHERE (m.company,m.account_id)=(o.company,o.account_id) AND o.company='A'");
  const logins=(await client.query("SELECT login,key_digest FROM perm_web_accounts WHERE login IN ('A','B')")).rows;
  const keys=new Map(logins.map(row=>[row.login,row.key_digest]));
  let actor='A';
  app.addHook('onRequest',async req=>{req.webDigest=keys.get(actor);});
  registerCompanySpaces(app,client);
  registerCompanyLibrary(app,client);
  async function request(url,expected=200,method='GET'){
    const response=await app.inject({url,method});
    assert.equal(response.statusCode,expected,method+' '+url);
    return response.body?response.json():null;
  }
  const management=(await request('/api/company-management')).items.find(x=>x.company==='A');
  assert(management.isOwner&&management.canInvite&&management.canCreateTag);
  const owner=management.members.find(m=>m.login==='A');
  assert(owner.isOwner);assert.deepEqual(owner.tags,[]);assert(management.tags.includes('reviewer'));
  await request('/api/companies/A/members/May/tags/reviewer',204,'PUT');
  const list=(await request('/api/companies/A/catalog')).items;
  assert(list.length>0&&list.every(x=>x.canRead&&!x.readOnly&&Array.isArray(x.publishedVersions)));
  const id=list.find(x=>x.name==='ใบส่งของบริษัท A').templateId;
  const flight='/api/companies/A/drafts/'+id;
  assert.deepEqual(await request(flight+'/access'),{canRead:true,readOnly:false,canReview:true,canViewVersions:true});
  await request(flight+'/versions/1');
  assert((await request('/api/workspaces')).items.find(x=>x.company==='A').isOwner);
  actor='B';
  assert((await request('/api/workspaces')).items.some(x=>x.company!=='A'&&x.isOwner));
  await request(flight+'/access',404);await request(flight+'/versions/1',404);
  await request('/api/companies/A/members/May/tags/reviewer',403,'PUT');
  actor='A';
  await client.query(`UPDATE perm_owners SET trashed_at=now(),
    trashed_by=(SELECT account_id FROM perm_web_accounts WHERE login='A') WHERE template_id=$1 AND customer='A'`,[id]);
  await request(flight+'/access',404);await request(flight+'/versions/1',404);
  assert(!(await request('/api/companies/A/catalog')).items.some(x=>x.templateId===id));
  console.log('PASS owner without tags, delegated-manager flags or invitation grants; company and trash boundaries');
}finally{
  await client.query('ROLLBACK');client.release();await pool.end();await app.close();
}
