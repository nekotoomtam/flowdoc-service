import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createAuthoring} from '../../dist/authoring/service.js';
import {publishCurrent} from '../../dist/templates/publish.js';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import Fastify from 'fastify';
import {migrate} from '../../dist/db/migrate.js';
import {registerEzySuiteContext} from '../../dist/http/ezysuite-context.js';

const pool = new Pool({connectionString: process.env.FLOWDOC_CATALOG_DATABASE_URL});
const app = Fastify();
const digest = key => createHash('sha256').update(key).digest('hex');
const root = '/flowdoc/v1';
const summaryPath = root+'/template-catalog/summary';
const listPath = root+'/templates';
try {
  const {rows:[database]} = await pool.query('SELECT current_database() AS name');
  assert.match(database.name,/^permission_catalog_api_[0-9]+$/);
  assert.equal((await migrate(pool)).ok,true);
  const key = randomBytes(32).toString('base64url');
  const {rows:[fixture]} = await pool.query(`
    SELECT p.pt_public_id AS tag, p.pt_workspace_id AS workspace, d.sad_template_id AS id
    FROM perm_tags p
    JOIN scope_bindings s ON (s.sb_company,s.sb_issuer,s.sb_tag)=(p.pt_provider,p.pt_provider,p.pt_tag)
    JOIN scope_allowed_docs d ON (d.sad_company,d.sad_id)=(s.sb_company,s.sb_scope_id)
    WHERE p.pt_provider='A' AND s.sb_action='render' AND p.pt_tag LIKE 'API%'
    LIMIT 1`);
  assert(fixture,'Expected a copy of the A company permission trial');
  await pool.query("INSERT INTO ezysuite_keys(ek_digest,ek_company) VALUES ($1,'A')",[digest(key)]);
  await pool.query("INSERT INTO ezysuite_key_tags(ekt_company,ekt_digest,ekt_tag_id) VALUES ('A',$1,$2)",[digest(key),fixture.tag]);
  registerEzySuiteContext(app,pool);
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const headers={authorization:'Bearer '+key,'x-flowdoc-tag':fixture.tag};
  async function get(url,status=200,head=headers){
    const result=await fetch(origin+url,{headers:head});
    assert.equal(result.status,status,url+' → '+result.status);
    return result.json();
  }
  const summary=await get(summaryPath+'?include=statusCounts,categoryCounts');
  assert.equal(summary.statusCounts.total,1);
  assert.equal(summary.categoryCounts.reduce((sum,item)=>sum+item.count,0),1);
  assert.deepEqual(Object.keys(await get(summaryPath+'?include=statusCounts')).sort(),['asOf','statusCounts']);
  assert.equal((await get(summaryPath+'?include=missing',400)).code,'INVALID_QUERY');
  assert.equal((await get(summaryPath,400)).code,'INVALID_QUERY');
  assert.equal((await get(summaryPath+'?include=statusCounts&q=anything',400)).code,'INVALID_QUERY');
  const old=await get(listPath);
  assert.deepEqual(Object.keys(old),['items']);
  assert.equal(old.items[0].templateId,fixture.id);
  const page=await get(listPath+'?limit=1');
  assert.equal(page.items[0].templateId,fixture.id);
  assert.equal(page.items[0].apiVersion,1);
  assert.equal(page.nextCursor,null);
  assert.deepEqual(await get(listPath+'?limit=1&q=nonexistent-'+randomUUID()),{items:[],nextCursor:null});
  assert.equal((await get(listPath+'?limit=0',400)).code,'INVALID_QUERY');
  assert.equal((await get(listPath+'?limit=1&status=bogus',400)).code,'INVALID_QUERY');
  assert.equal((await get(summaryPath+'?include=statusCounts&workspaceId='+randomUUID(),403)).code,'TAG_NOT_ALLOWED');
  await pool.query('DELETE FROM ezysuite_key_tags WHERE ekt_digest=$1',[digest(key)]);
  assert.equal((await get(summaryPath+'?include=statusCounts',403)).code,'TAG_NOT_ALLOWED');
  console.log('Catalog Summary, filters, pagination contract and revoked tag passed.');

  const runId=randomUUID().slice(0,8);
  const source=JSON.parse(await readFile('examples/area-template.json','utf8'));
  const {rows:[actor]}=await pool.query("SELECT pwa_account_id AS id FROM perm_web_accounts WHERE pwa_login='A'");
  const authoring=createAuthoring(pool,'company:A:'+actor.id,{maxOutstanding:1,imagesEnabled:false});
  const billing='billing-'+runId;
  await pool.query("INSERT INTO template_catalog_categories(tcc_workspace_id,tcc_id,tcc_name) VALUES ($1,$2,'Billing')",[fixture.workspace,billing]);
  async function makeDraft(label,category=null){
    const definition={...structuredClone(source),docKey:'editor-draft-catalog-'+runId+'-'+label,name:'Catalog QA '+label,examples:[]};
    const created=await authoring.createInitial({definition,expectedRevision:0,idempotencyKey:'catalog-'+runId+'-'+label});
    assert(created.ok,JSON.stringify(created.issues));
    const row=created.value;
    await pool.query("INSERT INTO perm_owners(po_customer,po_template_id) VALUES ('A',$1)",[row.templateId]);
    if(category!==null)await pool.query('UPDATE templates SET tpl_catalog_category_id=$2 WHERE tpl_id=$1',[row.templateId,category]);
    return row;
  }
  const draft=await makeDraft('draft',billing);
  const published=await makeDraft('published',billing);
  const changed=await makeDraft('changed');
  const blocked=await makeDraft('blocked');
  for(const row of [published,changed,blocked]){
    const result=await publishCurrent(pool,{templateId:row.templateId,requestId:'catalog-'+runId});
    assert(result.ok,JSON.stringify(result.issues));
    assert.equal((await pool.query('SELECT tv_source_draft_revision FROM template_versions WHERE tv_id=$1',[result.value.versionId])).rows[0].tv_source_draft_revision,row.revision);
  }
  const edited=await authoring.save(changed.templateId,{definition:{...changed.definition,name:'Catalog QA changed v2'},expectedRevision:changed.revision,idempotencyKey:'update-'+runId});
  assert(edited.ok,JSON.stringify(edited.issues));
  const revisionCheck=(await pool.query('SELECT tc_catalog_check AS status,tc_catalog_checked_revision AS revision FROM template_current WHERE tc_template_id=$1',[changed.templateId])).rows[0];
  if(edited.value.fontReadiness.status==='incomplete'){
    assert.notEqual(revisionCheck.revision,edited.value.revision);
  }else{
    assert.deepEqual(revisionCheck,{status:edited.value.fontReadiness.status,revision:edited.value.revision});
  }
  // Model a persisted explicit blocking finding on this same saved revision.
  await pool.query("UPDATE template_current SET tc_catalog_check='blocked',tc_catalog_checked_revision=tc_revision WHERE tc_template_id=$1",[blocked.templateId]);

  const syntheticIds=[draft,published,changed,blocked].map(r=>r.templateId);
  await pool.query("UPDATE templates SET tpl_updated_at='2026-11-29T00:00:00.123456Z' WHERE tpl_id=ANY($1::text[])",[syntheticIds]);
  async function grant(company,ids,actions){
    const label='catalog-check-'+runId+'-'+randomUUID().slice(0,8);
    const {rows:[tag]}=await pool.query('INSERT INTO perm_tags(pt_provider,pt_tag) VALUES ($1,$2) RETURNING pt_public_id AS id',[company,label]);
    const {rows:[scope]}=await pool.query('INSERT INTO scope_sets(ss_company,ss_all_docs) VALUES ($1,false) RETURNING ss_id AS id',[company]);
    for(const id of ids)await pool.query('INSERT INTO scope_documents(sd_scope_id,sd_company,sd_template_id) VALUES ($1,$2,$3)',[scope.id,company,id]);
    for(const action of actions){
      await pool.query(`INSERT INTO perm_tag_actions(pta_provider,pta_tag,pta_action)
        SELECT $1,$2,sa_legacy_action FROM scope_actions WHERE sa_action=$3 ON CONFLICT DO NOTHING`,[company,label,action]);
      await pool.query('INSERT INTO scope_bindings(sb_company,sb_issuer,sb_tag,sb_action,sb_scope_id) VALUES ($1,$1,$2,$3,$4)',[company,label,action,scope.id]);
    }
    const token=randomBytes(32).toString('base64url');
    await pool.query('INSERT INTO ezysuite_keys(ek_digest,ek_company) VALUES ($1,$2)',[digest(token),company]);
    await pool.query('INSERT INTO ezysuite_key_tags(ekt_company,ekt_digest,ekt_tag_id) VALUES ($1,$2,$3)',[company,digest(token),tag.id]);
    return {token,scope:scope.id,headers:{authorization:'Bearer '+token,'x-flowdoc-tag':tag.id}};
  }

  const full=await grant('A',syntheticIds,['list','read','versions']);
  const listOnly=await grant('A',syntheticIds,['list']);
  await pool.query("INSERT INTO perm_company_spaces(pcs_company) VALUES ('B') ON CONFLICT DO NOTHING");
  const other=await grant('B',[],['list']);
  const foreign=(await get(root+'/context',200,other.headers)).workspaceId;
  assert.notEqual(foreign,fixture.workspace);
  const empty=await get(summaryPath+'?include=statusCounts,categoryCounts',200,other.headers);
  assert.deepEqual(empty.statusCounts,{total:0,published:0,changed:0,needsFix:0,draft:0,unknown:0});
  assert.deepEqual(empty.categoryCounts,[]);
  assert.deepEqual(await get(listPath+'?limit=3',200,other.headers),{items:[],nextCursor:null});
  assert.equal((await get(summaryPath+'?include=statusCounts&workspaceId='+foreign,403,full.headers)).code,'TAG_NOT_ALLOWED');

  const fullSummary=async()=>get(summaryPath+'?include=statusCounts,categoryCounts',200,full.headers);
  const initial=await fullSummary();
  assert.deepEqual(initial.statusCounts,{total:4,published:1,changed:1,needsFix:1,draft:1,unknown:0});
  assert.deepEqual(initial.categoryCounts,[{categoryId:billing,name:'Billing',count:2},{categoryId:null,name:null,count:2}]);
  assert.equal(new Date(initial.asOf).toISOString(),initial.asOf);
  assert.deepEqual((await get(summaryPath+'?include=categoryCounts',200,listOnly.headers)).categoryCounts,initial.categoryCounts);
  assert.equal((await get(summaryPath+'?include=statusCounts&include=categoryCounts',400,full.headers)).code,'INVALID_QUERY');

  const typePage=await get(listPath+'?q=Catalog%20QA&categoryId='+billing+'&status=published&limit=25',200,full.headers);
  assert.deepEqual(typePage.items.map(row=>[row.templateId,row.apiVersion]),[[published.templateId,1]]);
  const hiddenVersion=await get(listPath+'?status=changed&limit=1',200,listOnly.headers);
  assert.equal(hiddenVersion.items[0].templateId,changed.templateId);
  assert.equal(hiddenVersion.items[0].canViewVersions,false);
  assert.equal(Object.hasOwn(hiddenVersion.items[0],'apiVersion'),false);
  assert.equal((await get(listPath+'?categoryId=unassigned&limit=25',200,full.headers)).items.length,2);
  assert.deepEqual((await fullSummary()).statusCounts,initial.statusCounts);

  const legacyPage=await get(listPath,200,listOnly.headers);
  assert.deepEqual(legacyPage.items.map(x=>x.name),[...legacyPage.items.map(x=>x.name)].sort());
  assert.deepEqual(Object.keys(legacyPage.items[0]).sort(),['canRead','canViewVersions','docKey','name','templateId']);
  for(const sort of ['name:asc','updatedAt:desc']){
    const base=listPath+'?limit=2&sort='+encodeURIComponent(sort);
    const first=await get(base,200,full.headers);
    assert(first.nextCursor);
    const cursor='&cursor='+encodeURIComponent(first.nextCursor);
    const second=await get(base+cursor,200,full.headers);
    assert.equal(second.nextCursor,null);
    assert.deepEqual([...first.items,...second.items].map(row=>row.templateId).sort(),[...syntheticIds].sort());
    assert.equal((await get(base+cursor+'&q=changed',400,full.headers)).code,'INVALID_CURSOR');
    assert.equal((await get(base+cursor,400,listOnly.headers)).code,'INVALID_CURSOR');
  }
  const base=listPath+'?limit=1';
  const beforeRevoke=await get(base,200,full.headers);
  const all=await get(listPath+'?limit=25',200,full.headers);
  await pool.query('DELETE FROM scope_documents WHERE sd_scope_id=$1 AND sd_template_id=$2',[full.scope,all.items[1].templateId]);
  const remaining=await get(base+'&cursor='+encodeURIComponent(beforeRevoke.nextCursor),200,full.headers);
  assert.equal(remaining.items[0].templateId,all.items[2].templateId);
  assert.equal((await fullSummary()).statusCounts.total,3);
  await pool.query('DELETE FROM ezysuite_key_tags WHERE ekt_digest=$1',[digest(full.token)]);
  assert.equal((await get(base+'&cursor='+encodeURIComponent(beforeRevoke.nextCursor),403,full.headers)).code,'TAG_NOT_ALLOWED');
  console.log('Two workspaces, summary aggregation, draft-publish provenance, list-only visibility, tied pagination and revocation passed.');
} finally {
  await app.close();
  await pool.end();
}
