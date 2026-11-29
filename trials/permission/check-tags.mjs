import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

export async function checkTagManagement(pool,app,issueKey) {
  await pool.query(`
    INSERT INTO perm_members VALUES ('P','Lead');
    INSERT INTO perm_tags VALUES ('P','reviewer'), ('P','publisher');
    INSERT INTO perm_tag_actions VALUES ('P','reviewer','review'), ('P','publisher','publish');
    INSERT INTO perm_delegations VALUES ('A','P','review'), ('A','P','publish');
    INSERT INTO perm_assignable_actions VALUES ('P','Lead','A','view'), ('P','Lead','A','review');
    INSERT INTO perm_provider_tag_editor_actions VALUES ('P','Lead','view')
  `);
  const token=await issueKey('Lead','A',false);
  const ordinary=await issueKey('Lead','A',true);
  const otherCompany=await issueKey('Lead','B',false);
  async function enable(key,editTags) {
    const digest=createHash('sha256').update(key).digest('hex');
    await pool.query('INSERT INTO perm_management_keys VALUES ($1,true,$2)',[digest,editTags]);
  }
  await enable(token,true);
  await enable(otherCompany,false);
  async function put(path,status,credential=token) {
    const response=await app.inject({method:'PUT',url:'/management/'+path,
      headers:{authorization:'Bearer '+credential}});
    assert.equal(response.statusCode,status,path+' '+response.body);
  }
  const actions=async member=>(await pool.query(`
    SELECT DISTINCT g.pta_action AS action FROM perm_assignments a
    JOIN perm_tag_actions g ON (g.pta_provider,g.pta_tag)=(a.pas_provider,a.pas_tag)
    JOIN perm_delegations d ON (d.pd_provider,d.pd_customer,d.pd_action)=(a.pas_provider,a.pas_customer,g.pta_action)
    WHERE a.pas_provider='P' AND a.pas_customer='A' AND a.pas_actor=$1 ORDER BY g.pta_action`,[member])).rows.map(r=>r.action);
  await put('tags/reviewer/actions/view',204);
  await put('members/May/tags/reviewer',204);
  await put('members/May/tags/reviewer',204);
  assert.deepEqual(await actions('May'),['review','view']);
  await put('tags/reviewer/actions/publish',403);
  await put('members/Lead/tags/publisher',403);
  await put('members/May/tags/publisher',403);
  await put('members/Nid/tags/reviewer',403,ordinary);
  await put('members/May/tags/reviewer',403,otherCompany);
  assert.deepEqual(await actions('May'),['review','view']);
  assert.deepEqual(await actions('Lead'),[]);
  assert.deepEqual((await pool.query("SELECT pta_action AS action FROM perm_tag_actions WHERE pta_provider='P' AND pta_tag='reviewer' ORDER BY pta_action")).rows,
    [{action:'review'},{action:'view'}]);
  assert.deepEqual((await pool.query("SELECT pas_actor AS actor,pas_customer AS customer,pas_tag AS tag FROM perm_assignments WHERE pas_tag IN ('reviewer','publisher')")).rows,
    [{actor:'May',customer:'A',tag:'reviewer'}]);
  console.log('8 tag-management HTTP checks and persisted permissions verified');
}
