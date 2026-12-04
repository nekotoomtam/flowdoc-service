import {permissionAccounts} from './permission-identity.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import pg from 'pg';
import {registerCompanySpaces} from './company-spaces.mjs';

const pool=new pg.Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const app=Fastify();
try{
  const {rows:[db]}=await pool.query('SELECT current_database() AS name');
  assert.match(db.name,/^permission_audit_/);
  assert.equal(process.env.PERMISSION_DOCUMENT_SCOPES,'1');
  const {rows}=await pool.query(`SELECT login,key_digest FROM ${permissionAccounts} WHERE login IN ('A','May','B')`);
  const keys=new Map(rows.map(r=>[r.login,r.key_digest]));
  let actor='A';
  app.addHook('onRequest',async req=>{req.webDigest=keys.get(actor);});
  registerCompanySpaces(app,pool);
  const company='AuditInvite-'+randomUUID(),base='/api/companies/'+company;
  async function call(as,method,url,expected,payload){
    actor=as;const r=await app.inject({method,url,payload});assert.equal(r.statusCode,expected,r.body);return r;
  }
  await call('A','POST','/api/companies',201,{name:company});
  const send=(expected)=>call('A','POST',base+'/invitations',expected,{login:'May'});
  const pending=async()=> (await call('May','GET','/api/invitations',200)).json().items.find(row=>row.company===company).id;
  const accept=(who,id,expected)=>call(who,'POST','/api/invitations/'+id+'/accept',expected);
  const remove=(id,accepted,expected)=>call('A','DELETE',base+'/offboarding/members/May',expected,{membershipId:id,accepted});
  await send(201);await send(204);
  const first=await pending();
  await accept('B',first,404);
  await remove(first,false,204);await remove(first,false,404);
  await accept('May',first,404);
  await send(201);
  const second=await pending();assert.notEqual(second,first);
  await remove(first,false,409);
  await accept('May',second,204);await accept('May',second,204);await send(204);
  await remove(second,false,409);await remove(second,true,204);
  const history=(await call('A','GET',base+'/permission-history?login=May',200)).json().events.reverse();
  assert.deepEqual(history.map(e=>[e.action,e.actor,e.subject.login,e.subject.invitationId]),[
    ['invitation.create','A','May',first],['invitation.cancel','A','May',first],
    ['invitation.create','A','May',second],['invitation.accept','May','May',second],['member.offboard','A','May',second]
  ]);
  const states=[];
  for(const event of history){
    const d=(await call('A','GET',base+'/permission-history/'+event.id,200)).json();
    states.push([d.before.map(r=>r.value),d.after.map(r=>r.value)]);
  }
  assert.deepEqual(states,[[[],['pending']],[['pending'],[]],[[],['pending']],[['pending'],['active']],[['active'],[]]]);
  console.log('PASS invite, cancel, re-invite, accept, remove: accurate actors, invitation IDs, state transitions and no duplicate history on replay/stale/denial');
}finally{await app.close();await pool.end();}
