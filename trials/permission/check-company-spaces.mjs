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
    body:body===undefined ? (['POST','PUT','DELETE'].includes(method)?'{}':undefined) : JSON.stringify(body)});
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
  const first=await spaces();
  assert.match(first[0].workspaceId,/^[0-9a-f-]{36}$/);
  const personal=[{kind:'personal',workspaceId:first[0].workspaceId}];
  assert.deepEqual(await spaces(),personal);
  const teamTag='/management/members/May/tags/reviewer';
  const directTag='/api/companies/A/members/May/tags/reviewer';
  const source=(kind,issuer)=>({kind,issuer,tag:'reviewer'});
  const team=source('team','P'), direct=source('direct','A');
  async function verifyGrants(...grants){
    const actions=['review','view'];
    assert.deepEqual(await spaces(),[...personal,{kind:'company',company:'A',workspaceId:(await spaces()).find(s=>s.company==='A').workspaceId,displayName:'A',canReadGuide:false,actions,
      sources:actions.flatMap(action=>grants.map(grant=>({action,...grant})))}]);
  }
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
  await call('Lead','PUT',teamTag,204);
  await verifyGrants(team);
  await call('A','PUT',directTag,404);
  await call('Lead','DELETE',teamTag,204);
  assert.deepEqual(await spaces(),personal);
  await call('Lead','PUT',teamTag,204);
  await call('May','POST','/api/invitations/'+invite.id+'/accept',204);
  await call('May','POST','/api/invitations/'+invite.id+'/accept',204);
  assert.deepEqual((await call('May','GET','/api/invitations',200)).items,[]);
  await verifyGrants(team);
  await call('May','PUT','/management/members/May/tags/reviewer',403);
  await call('Lead','PUT','/management/members/May/tags/reviewer',204);
  await call('May','PUT',directTag,403);
  await call('A','PUT',directTag,204);
  await verifyGrants(direct,team);
  await call('May','DELETE',teamTag,403);
  await call('Lead','DELETE',teamTag,204);
  await verifyGrants(direct);
  await call('May','POST','/logout',204);
  await call('May','POST','/login',204,{login:'May',password:passwords.get('May')});
  await verifyGrants(direct);
  assert.deepEqual((await call('May','GET',path,200)).value,before);
  assert.deepEqual((await call('May','GET','/api/editor-phase1/catalog',200)).items.map(x=>x.templateId),[created.templateId]);
  await call('A','GET',path,404);
  console.log('PASS: P only, direct + P in one company, direct only after team revocation and relogin; personal draft unchanged');
} finally {server.kill();}
