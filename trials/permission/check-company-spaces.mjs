import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const origin='http://127.0.0.1:'+process.env.PERMISSION_TRIAL_PORT;
const passwords=new Map((await readFile(process.env.TRIAL_LOGIN_FILE,'utf8')).split('\n').map(line=>line.split(' ')));
const server=spawn(process.execPath,['trials/permission/web-server.mjs'],{stdio:'inherit'});
const sessions=new Map();
async function call(who,method,path,status,body){
  const response=await fetch(origin+path,{method,headers:{origin,cookie:sessions.get(who)??'','content-type': 'application/json'},
    body:body===undefined ? (method==='POST'||method==='PUT'?'{}':undefined) : JSON.stringify(body)});
  const content=await response.text();
  assert.equal(response.status,status,method+' '+path+' '+content);
  if(path==='/login') sessions.set(who,response.headers.get('set-cookie').split(';')[0]);
  return content && JSON.parse(content);
}

try {
  for(let n=0;;n++){
    if(server.exitCode!==null) throw Error('Service exited');
    try {await fetch(origin+'/api/workspaces');break;}catch(e){if(n===50) throw e;await delay(100);}
  }
  for(const login of ['A','May','B','Lead']) await call(login,'POST','/login',204,{login,password:passwords.get(login)});
  const spaces=async()=> (await call('May','GET','/api/workspaces',200)).items;
  const personal=[{kind:'personal'}];
  assert.deepEqual(await spaces(),personal);
  const definition=JSON.parse(await readFile('examples/area-template.json','utf8'));
  definition.docKey='editor-draft-may-private';
  const created=(await call('May','POST','/api/editor-phase1/drafts',201,{definition,expectedRevision:0,idempotencyKey:'may-personal'})).value;
  const path='/api/editor-phase1/drafts/'+created.templateId;
  const before=(await call('May','GET',path,200)).value;
  await call('B','POST','/api/companies/A/invitations',403,{login:'May'});
  await call('A','POST','/api/companies/A/invitations',201,{login:'May'});
  await call('A','POST','/api/companies/A/invitations',204,{login:'May'});
  const [invite]=(await call('May','GET','/api/invitations',200)).items;
  assert.equal(invite.company,'A');
  assert.deepEqual(await spaces(),personal);
  assert.deepEqual((await call('B','GET','/api/invitations',200)).items,[]);
  await call('B','POST','/api/invitations/'+invite.id+'/accept',404);
  await call('May','POST','/api/invitations/'+invite.id+'/accept',204);
  await call('May','POST','/api/invitations/'+invite.id+'/accept',204);
  assert.deepEqual((await call('May','GET','/api/invitations',200)).items,[]);
  assert.deepEqual(await spaces(),[...personal,{kind:'company',company:'A',actions:[]}]);
  await call('May','PUT','/management/members/May/tags/reviewer',403);
  await call('Lead','PUT','/management/members/May/tags/reviewer',204);
  await call('May','POST','/logout',204);
  await call('May','POST','/login',204,{login:'May',password:passwords.get('May')});
  assert.deepEqual(await spaces(),[...personal,{kind:'company',company:'A',actions:['review','view']}]);
  assert.deepEqual((await call('May','GET',path,200)).value,before);
  assert.deepEqual((await call('May','GET','/api/editor-phase1/catalog',200)).items.map(x=>x.templateId),[created.templateId]);
  await call('A','GET',path,404);
  console.log('PASS: invitation pending, accepted, tag granted, relogin, private draft unchanged, cross-account checks');
} finally {server.kill();}
