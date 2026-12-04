import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import Fastify from 'fastify';
import {Pool} from 'pg';
import {registerRemoval} from './impact.mjs';

const pool=new Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const app=Fastify();
registerRemoval(app,pool);
try{
  assert.match((await pool.query('select current_database() db')).rows[0].db,/^permission_lab(?:_impact_[a-z0-9]+)?$/);
  await pool.query('CREATE TABLE templates(id text PRIMARY KEY)');
  await pool.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../../migrations/038_permission_principal_columns.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../../migrations/041_permission_tag_ownership_columns.sql',import.meta.url),'utf8'));
  await pool.query(`CREATE TABLE impact_visibility(digest text REFERENCES perm_keys ON DELETE CASCADE,customer text,PRIMARY KEY(digest,customer));
    CREATE TABLE impact_history(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,changed_at timestamptz DEFAULT now(),provider text,actor text,tag text,action text,impact jsonb);
    INSERT INTO perm_members VALUES ('P','LeadA'),('P','Owner'),('P','May'),('P','Nid');
    INSERT INTO perm_tags VALUES ('P','reviewer'),('P','backup');
    INSERT INTO perm_tag_actions VALUES ('P','reviewer','view'),('P','reviewer','review'),('P','backup','review');
    INSERT INTO perm_delegations VALUES ('A','P','review'),('B','P','review'),('A','P','view'),('B','P','view');
    INSERT INTO perm_assignments VALUES ('P','May','A','reviewer'),('P','May','A','backup'),('P','Nid','B','reviewer');
    INSERT INTO perm_provider_tag_editor_actions VALUES ('P','Owner','review')`);
  async function login(actor,global){
    const token=randomBytes(32).toString('hex'),digest=createHash('sha256').update(token).digest('hex');
    await pool.query("INSERT INTO perm_keys VALUES ($1,$2,'P','A',false)",[digest,actor]);
    await pool.query('INSERT INTO perm_management_keys VALUES ($1,true,$2)',[digest,global]);
    for(const scope of global?['A','B']:['A'])await pool.query('INSERT INTO impact_visibility VALUES ($1,$2)',[digest,scope]);
    return token;
  }
  const lead=await login('LeadA',false),owner=await login('Owner',true);
  const call=(token,mode,payload)=>app.inject({method:'POST',url:'/impact/reviewer/review/'+mode,headers:{authorization:'Bearer '+token},payload});
  const limited=(await call(lead,'preview')).json();
  assert.deepEqual(limited,{impact:[{customer:'A',actor:'May',before:['backup','reviewer'],after:['backup']}],canApply:false});
  assert.equal((await call(lead,'apply')).statusCode,403);
  const full=(await call(owner,'preview')).json();
  assert.deepEqual(full.impact,[...limited.impact,{customer:'B',actor:'Nid',before:['reviewer'],after:[]}]);
  const actual=async()=> (await pool.query(`SELECT a.pas_customer AS customer,a.pas_actor AS actor,g.pta_action AS action FROM perm_assignments a
    JOIN perm_tag_actions g ON (g.pta_provider,g.pta_tag)=(a.pas_provider,a.pas_tag)
    JOIN perm_delegations d ON (d.pd_provider,d.pd_customer,d.pd_action)=(a.pas_provider,a.pas_customer,g.pta_action)
    GROUP BY a.pas_customer,a.pas_actor,g.pta_action ORDER BY 1,2,3`)).rows;
  assert.equal((await actual()).length,4);
  await pool.query("DELETE FROM perm_assignments WHERE pas_tag='backup'");
  assert.equal((await call(owner,'apply',{version:full.version})).statusCode,409);
  await pool.query("INSERT INTO perm_assignments VALUES ('P','May','A','backup')");
  assert.equal((await call(owner,'history')).json().length,0);
  const fresh=(await call(owner,'preview')).json();
  assert.equal((await call(owner,'apply',{version:fresh.version})).statusCode,200);
  const rights=await actual();
  assert.deepEqual(rights,[{customer:'A',actor:'May',action:'review'},{customer:'A',actor:'May',action:'view'},{customer:'B',actor:'Nid',action:'view'}]);
  assert.equal((await call(lead,'history')).statusCode,403);
  const history=(await call(owner,'history')).json();
  assert.equal(history.length,1);assert.equal(history[0].actor,'Owner');
  assert.deepEqual((await pool.query('SELECT impact FROM impact_history')).rows[0].impact,fresh.impact);
  console.log(JSON.stringify({limited,preview:fresh.impact,actual:rights,history},null,2));
}finally{await app.close();await pool.end();}
