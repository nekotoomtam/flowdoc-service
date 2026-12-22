import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {registerCompanySpaces} from '../trials/permission/company-spaces.mjs';

const firstId='73c02d7f-db42-43a4-8d71-147c177b953a';
const replacementId='41f4be1a-c293-41e0-a162-b672323417f6';
const base='/api/companies/test-workspace';
const scope=base+'/tag-scopes';
const emptyRules=['list','read','review','edit','versions','publish'].map(action=>({action,all:false,docs:[]}));
const result=(rows=[])=>({rows,rowCount:rows.length});

it('distinguishes name collisions and stale scopes without changing the replacement tag',async()=>{
 let tagId=firstId,shared=false,retry=false,inserted=0;
 const query=vi.fn(async statement=>{
  if(retry&&statement==='BEGIN')throw Object.assign(Error('Would retry'),{code:'40P01'});
  if(/^(BEGIN|COMMIT|ROLLBACK)$/.test(statement))return result();
  if(statement.includes('perm_company_owners'))return result([{account_id:'actor'}]);
  if(statement.includes('SELECT to_regclass'))return result([{relation:null}]);
  if(statement.includes('JOIN perm_owners')||statement.includes('FROM perm_owners')||statement.includes('FROM scope_bindings b JOIN scope_sets')||
     statement.includes('FROM scope_actions')||statement.includes('JOIN workspace_api_key_tags')||statement.includes('permission_audit_facts')||
     statement.includes('pg_advisory_xact_lock'))return result();
  if(statement.includes('SELECT pwa_account_id::text'))return result([{id:'actor',name:'owner'}]);
  if(statement.includes('SELECT FROM perm_tags')||statement.includes('SELECT pt_public_id'))return result([{public_id:tagId}]);
  if(statement.includes('INSERT INTO perm_tags')){inserted++;return result();}
  if(statement.includes('SELECT FROM perm_delegations')||
     statement.includes('SELECT FROM scope_bindings WHERE sb_issuer'))return result(shared?[{}]:[]);
  throw Error('Unexpected SQL in tag conflict fixture: '+statement);
 });
 const pool={query,connect:async()=>({query,release(){}})};
 const app=Fastify();
 vi.stubEnv('PERMISSION_DOCUMENT_SCOPES','1');
 try{
  await app.register(async server=>{
   server.decorateRequest('webDigest','owner-digest');
   registerCompanySpaces(server,pool);
  });
  const call=(method,url,payload)=>app.inject({method,url,payload});
  const initialResponse=await call('GET',scope+'?tag=matched');
  expect(initialResponse.statusCode,initialResponse.payload).toBe(200);
  const initial=initialResponse.json();
  expect(initial.revision).toMatch(/^[a-f0-9]{64}$/);
  const nameTaken=await call('PUT',scope,{name:'matched',create:true,revision:'stale',rules:emptyRules});
  expect(nameTaken.statusCode).toBe(409);
  expect(nameTaken.json()).toEqual({code:'TAG_NAME_TAKEN'});
  const legacyCollision=await call('POST',base+'/tags',{name:'matched',actions:[]});
  expect(legacyCollision.statusCode).toBe(409);
  expect(legacyCollision.json()).toEqual({code:'TAG_NAME_TAKEN'});
  expect(inserted).toBe(1);

  tagId=replacementId;
  const stale=await call('PUT',scope,{name:'matched',create:false,revision:initial.revision,rules:emptyRules});
  expect(stale.statusCode).toBe(409);
  expect(stale.json()).toEqual({code:'TAG_RULES_CHANGED'});
  shared=true;
  const sharedDelete=await call('DELETE',scope+'/matched');
  expect(sharedDelete.statusCode).toBe(409);
  expect(sharedDelete.json()).toEqual({code:'TAG_IN_USE'});

  const latest=await call('GET',scope+'?tag=matched').then(response=>response.json());
  const rules=emptyRules.map(rule=>rule.action==='read'?{...rule,all:true}:rule);
  const restricted=await call('PUT',scope,{name:'matched',create:false,revision:latest.revision,rules});
  expect(restricted.statusCode).toBe(409);
  expect(restricted.json()).toEqual({code:'TAG_SHARED_RESTRICTION'});
  retry=true;
  const delayed=await call('DELETE',scope+'/matched');
  expect(delayed.statusCode).toBe(409);
  expect(delayed.json()).toEqual({code:'TAG_WRITE_RETRY'});
 }finally{
  await app.close();
  vi.unstubAllEnvs();
 }
});
