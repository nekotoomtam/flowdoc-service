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
    SELECT DISTINCT g.action FROM perm_assignments a
    JOIN perm_tag_actions g USING(provider,tag)
    JOIN perm_delegations d USING(provider,customer,action)
    WHERE a.provider='P' AND a.customer='A' AND a.actor=$1 ORDER BY g.action`,[member])).rows.map(r=>r.action);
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
  assert.deepEqual((await pool.query("SELECT action FROM perm_tag_actions WHERE provider='P' AND tag='reviewer' ORDER BY action")).rows,
    [{action:'review'},{action:'view'}]);
  assert.deepEqual((await pool.query("SELECT actor,customer,tag FROM perm_assignments WHERE tag IN ('reviewer','publisher')")).rows,
    [{actor:'May',customer:'A',tag:'reviewer'}]);
  console.log('8 tag-management HTTP checks and persisted permissions verified');
}
