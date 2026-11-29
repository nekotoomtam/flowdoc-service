import {copyFile, mkdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import Fastify from 'fastify';
import {Pool} from 'pg';
import {registerEzySuiteApi} from '../dist/http/ezysuite-api.js';

const app = Fastify();
const pool = new Pool(); // Route registration and documentation require no database connection.
try {
  await app.register(registerEzySuiteApi, {pool, offlineExport:true});
  const response = await app.inject('/flowdoc/v1/docs/json');
  if (response.statusCode !== 200) throw Error('OpenAPI generation failed');
  const output = new URL('../trials/permission/ezysuite.openapi.json', import.meta.url);
  const json = JSON.stringify(response.json(), null, 2)+'\n';
  await writeFile(output, json);
  const folder = process.argv[2];
  if (folder) {
    const require = createRequire(import.meta.url);
    const assets = join(dirname(require.resolve('@fastify/swagger-ui')), 'static');
    await mkdir(folder, {recursive: true});
    for (const name of ['swagger-ui.css','swagger-ui-bundle.js']) {
      await copyFile(join(assets,name),join(folder,name));
    }
    await writeFile(join(folder,'openapi.json'),json);
    await writeFile(join(folder,'index.html'), `<!doctype html>
<html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FlowDoc · EzySuite API</title><link rel="stylesheet" href="./swagger-ui.css">
<style>body{margin:0;color:#173b32;font:16px system-ui,sans-serif}header{border-bottom:1px solid #ccdcd4;padding:16px 5%;display:flex;align-items:center;justify-content:space-between}a{color:#12624f}main{max-width:1160px;margin:auto}</style>
<header><strong>FlowDoc</strong><a href="./openapi.json" download>ดาวน์โหลด OpenAPI JSON</a></header>
<main id="api"></main><script src="./swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({dom_id:'#api',spec:${json.replaceAll('<','\\u003c')},validatorUrl:null,supportedSubmitMethods:[],displayOperationId:true,defaultModelsExpandDepth:-1});</script></html>`);
  }
} finally {
  await app.close();
  await pool.end();
}
