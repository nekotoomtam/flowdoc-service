import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Pool} from 'pg';
import Fastify from 'fastify';
import {registerEzySuiteApi} from '../../dist/http/ezysuite-api.js';

const pool = new Pool({connectionString: process.env.PERMISSION_TRIAL_DATABASE_URL});
const local = name => new URL(name, import.meta.url);
const summaryPath = '/flowdoc/v1/template-catalog/summary';
const primaryCompany=process.env.FLOWDOC_TRIAL_PRIMARY_COMPANY??'A';
const secondaryCompany=process.env.FLOWDOC_TRIAL_SECONDARY_COMPANY??'B';
const app = Fastify();
const key = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');

async function workspace(company){
  const {rows:[value]}=await pool.query(
    'SELECT ws_id AS id FROM workspaces WHERE ws_legacy_workspace_key=$1',[company]);
  assert(value,'Expected a permission trial workspace');
  return value;
}

async function workspaceKey(workspaceId){
  const token='fwk_'+key();
  const {rows:[{id}]}=await pool.query(
    `INSERT INTO workspace_api_keys(wak_workspace_id,wak_name,wak_digest,wak_key_prefix)
     VALUES ($1,'API credential fixture',$2,$3) RETURNING wak_id AS id`,[workspaceId,digest(token),token.slice(0,12)]);
  return {token,id};
}

try {
  assert.match((await pool.query('SELECT current_database() AS db')).rows[0].db,/^permission_(?:api_auth|catalog_api)_[0-9]+$/);
  assert.equal((await pool.query("SELECT to_regclass('ezysuite_key_tags') IS NOT NULL AS ready")).rows[0].ready,true,'Migrate the permission lab first');
  await pool.query('INSERT INTO perm_company_spaces(pcs_company) VALUES ($1) ON CONFLICT DO NOTHING',[secondaryCompany]);
  const a = await workspace(primaryCompany), b = await workspace(secondaryCompany);
  const aKey = await workspaceKey(a.id), bKey = await workspaceKey(b.id);
  const emptySummary = {total:0,published:0,unpublished:0};
  const legacy = key();
  const {rows:[{id:legacyTag}]}=await pool.query(
    'INSERT INTO perm_tags(pt_provider,pt_tag) VALUES ($1,$2) RETURNING pt_public_id AS id',[primaryCompany,'Legacy credential '+randomUUID()]);
  await pool.query('INSERT INTO ezysuite_keys(ek_digest,ek_company) VALUES ($1,$2)',[digest(legacy),primaryCompany]);
  await pool.query('INSERT INTO ezysuite_key_tags(ekt_company,ekt_digest,ekt_tag_id) VALUES ($1,$2,$3)',[primaryCompany,digest(legacy),legacyTag]);
  await app.register(registerEzySuiteApi,{pool});
  const url = await app.listen({host:'127.0.0.1',port:0});
  assert.equal((await fetch(url+'/flowdoc/v1/docs/json')).status,404);
  assert.equal((await fetch(url+'/flowdoc/v1/context',{headers:{authorization:'Bearer '+aKey.token}})).status,404);
  const spec = JSON.parse(await readFile(local('./ezysuite.openapi.json'),'utf8'));
  assert.deepEqual(Object.keys(spec.paths), ['/flowdoc/v1/templates/search', summaryPath, '/flowdoc/v1/templates/{templateId}', '/flowdoc/v1/templates/{templateId}/versions', '/flowdoc/v1/templates/{templateId}/schema']);
  assert.equal(spec.paths[summaryPath].get.operationId, 'summarizeTemplateCatalog');
  for(const operation of Object.values(spec.paths).flatMap(methods=>Object.values(methods))){
    assert.deepEqual(operation.security,[{serviceToken:[]}]);
    assert.equal((operation.parameters??[]).some(parameter=>parameter.in==='header'),false);
  }
  async function check(label, token, status, expected, {workspaceId,extraHeaders={}}={}) {
    const headers = {...extraHeaders};
    if (token) headers.Authorization = 'Bearer '+token;
    const target = new URL(summaryPath,url);
    if(workspaceId)target.searchParams.set('workspaceId',workspaceId);
    const res = await fetch(target, {headers});
    assert.equal(res.status,status,label);
    const schema = spec.paths[summaryPath].get.responses[status].content['application/json'].schema;
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), [...schema.required].sort());
    assert.deepEqual(body, expected ?? {code:schema.properties.code.enum[0]}, label);
    assert.equal(res.headers.get('cache-control'),'no-store');
    console.log(label, status);
  }
  await check('A Workspace key accepted',aKey.token,200,emptySummary,{workspaceId:a.id});
  await check('B Workspace key accepted',bKey.token,200,emptySummary,{workspaceId:b.id});
  const sample='sample-document';
  for(const [method,route] of [
    ['POST','/flowdoc/v1/templates/search'],['GET',summaryPath],['GET','/flowdoc/v1/templates/'+sample],
    ['GET','/flowdoc/v1/templates/'+sample+'/versions'],['GET','/flowdoc/v1/templates/'+sample+'/schema']
  ]){
    const res=await fetch(url+route+'?workspaceId='+b.id,{method,
      headers:{authorization:'Bearer '+aKey.token,...(method==='POST'?{'content-type':'application/json'}:{})},
      ...(method==='POST'?{body:'{}'}:{})});
    assert.equal(res.status,403,method+' '+route);
    assert.deepEqual(await res.json(),{code:'WORKSPACE_MISMATCH'});
  }
  assert.equal((await fetch(url+'/flowdoc/v1/templates/'+sample+'/render',{
    method:'POST',headers:{authorization:'Bearer '+aKey.token,'content-type':'application/json'},body:'{}'
  })).status,404);
  await check('Legacy key rejected',legacy,401);
  await check('Legacy key with its assigned tag rejected',legacy,401,undefined,{extraHeaders:{'X-FlowDoc-Tag':legacyTag}});
  await check('Missing key rejected',null,401);
  await check('Unknown key rejected',key(),401);
  await pool.query('UPDATE workspace_api_keys SET wak_revoked_at=now() WHERE wak_id=$1',[aKey.id]);
  await check('Revoked key rejected',aKey.token,401);
} finally {
  await app.close();
  await pool.end();
}
