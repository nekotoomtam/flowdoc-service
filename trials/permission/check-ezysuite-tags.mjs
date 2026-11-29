import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Pool} from 'pg';
import {createServer} from '../../dist/http/server.js';

const pool = new Pool({connectionString: process.env.PERMISSION_TRIAL_DATABASE_URL});
const local = name => new URL(name, import.meta.url);
const path = '/flowdoc/v1/context';
const app = createServer({pool, outputs: {}, isReady: () => true});
const key = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
try {
  assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, 'permission_lab');
  await pool.query(await readFile(local('./ezysuite-tags.sql'), 'utf8'));
  await pool.query("INSERT INTO perm_company_spaces VALUES ('B')");
  await pool.query("INSERT INTO perm_tags(provider,tag) VALUES ('B','reviewer')");
  const tagId = async (company, name) => (await pool.query(
    'SELECT public_id FROM perm_tags WHERE provider=$1 AND tag=$2', [company,name])).rows[0].public_id;
  const a = key(), b = key();
  const reviewer = await tagId('A','reviewer'), viewer = await tagId('A','viewer'), other = await tagId('B','reviewer');
  await pool.query('INSERT INTO ezysuite_keys VALUES ($1,$2), ($3,$4)', [digest(a),'A',digest(b),'B']);
  const grant = (company, token, tag) => pool.query('INSERT INTO ezysuite_key_tags VALUES ($1,$2,$3)', [company,digest(token),tag]);
  await grant('A', a, reviewer);
  await grant('B', b, other);
  await assert.rejects(grant('A',a,other), {code:'23503'});
  const url = await app.listen({host:'127.0.0.1',port:0});
  assert.equal((await fetch(url+'/flowdoc/v1/docs/json')).status,404);
  const spec = JSON.parse(await readFile(local('./ezysuite.openapi.json'),'utf8'));
  assert.deepEqual(Object.keys(spec.paths), [path, '/flowdoc/v1/templates', '/flowdoc/v1/templates/{templateId}', '/flowdoc/v1/templates/{templateId}/versions', '/flowdoc/v1/templates/{templateId}/schema', '/flowdoc/v1/templates/{templateId}/render']);
  assert.equal(spec.paths[path].get.operationId, 'getIntegrationContext');
  async function check(label, token, tag, status, expected) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer '+token;
    if (tag) headers['X-FlowDoc-Tag'] = tag;
    const res = await fetch(url+path, {headers});
    assert.equal(res.status,status,label);
    const schema = spec.paths[path].get.responses[status].content['application/json'].schema;
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), [...schema.required].sort());
    assert.deepEqual(body, expected ?? {code:schema.properties.code.enum[0]}, label);
    assert.equal(res.headers.get('cache-control'),'no-store');
    console.log(label, status);
  }
  const ws = async key => (await pool.query('SELECT workspace_id FROM workspaces WHERE legacy_workspace_key=$1',[key])).rows[0].workspace_id;
  await check('A approved',a,reviewer,200,{company:'A',workspaceId:await ws('A'),tagId:reviewer});
  await check('B positive control',b,other,200,{company:'B',workspaceId:await ws('B'),tagId:other});
  await check('A using B tag',a,other,403);
  await check('A unassigned tag',a,viewer,403);
  await check('unknown tag',a,randomUUID(),403);
  await check('missing tag',a,null,400);
  await check('malformed tag',a,'broken',400);
  await check('multiple tags',a,reviewer+','+other,400);
  await check('UUID only',null,reviewer,401);
  await check('unknown key',key(),reviewer,401);
  await pool.query('DELETE FROM ezysuite_key_tags WHERE digest=$1',[digest(a)]);
  await check('revoked grant',a,reviewer,403);
  await pool.query("DELETE FROM perm_tags WHERE provider='B' AND tag='reviewer'");
  await check('deleted tag',b,other,403);
} finally {
  await app.close();
  await pool.end();
}
