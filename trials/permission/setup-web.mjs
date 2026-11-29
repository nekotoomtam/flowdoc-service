import {randomBytes,createHash,scryptSync} from 'node:crypto';
import {writeFile,readFile} from 'node:fs/promises';
import {Pool} from 'pg';
import {migrate} from '../../dist/db/migrate.js';
import {transaction} from '../../dist/db/connection.js';

const pool=new Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
try {
  const db=await pool.query('select current_database() db');
  if(db.rows[0].db!=='permission_lab') throw Error('Dedicated permission_lab required');
  if(!(await migrate(pool)).ok) throw Error('Migration failed');
  await transaction(pool,async c=>{
    await c.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
    await c.query(`CREATE TABLE perm_web_accounts (
      login text PRIMARY KEY, salt text NOT NULL, verifier bytea NOT NULL,
      key_digest text UNIQUE NOT NULL REFERENCES perm_keys ON DELETE CASCADE);
      INSERT INTO perm_members VALUES ('P','Lead'),('P','May');
      INSERT INTO perm_tags VALUES ('P','reviewer'),('P','publisher');
      INSERT INTO perm_tag_actions VALUES ('P','reviewer','view'),('P','reviewer','review'),('P','publisher','publish');
      INSERT INTO perm_delegations VALUES ('A','P','view'),('A','P','review'),('A','P','publish');
      INSERT INTO perm_assignable_actions VALUES ('P','Lead','A','view'),('P','Lead','A','review');`);
    const personal=process.env.PERMISSION_PERSONAL_LIBRARY==="1";
    if(personal){
      await c.query("ALTER TABLE perm_web_accounts ADD COLUMN account_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()");
      await c.query(await readFile(new URL('./company-spaces.sql',import.meta.url),'utf8'));
      await c.query("INSERT INTO perm_members VALUES ('P','A'),('P','B')");
    }
    const impact=process.env.PERMISSION_IMPACT_DEMO==='1';
    if(impact) await c.query(await readFile(new URL('./impact-fixture.sql',import.meta.url),'utf8'));
    const credentials=[];
    for(const login of (personal?['A','B','May','Lead']:impact?['Owner','Lead','May']:['Lead','May'])){
      const password=randomBytes(16).toString('base64url');
      const salt=randomBytes(16).toString('hex');
      const digest=createHash('sha256').update(randomBytes(32)).digest('hex');
      await c.query("INSERT INTO perm_keys VALUES ($1,$2,'P','A',false)",[digest,login]);
      await c.query('INSERT INTO perm_web_accounts(login,salt,verifier,key_digest) VALUES ($1,$2,$3,$4)',[login,salt,scryptSync(password,salt,32),digest]);
      if(login==='Lead') await c.query('INSERT INTO perm_management_keys VALUES ($1,true,false)',[digest]);
      if(impact && login==='Owner') await c.query('INSERT INTO perm_management_keys VALUES ($1,false,true)',[digest]);
      if(impact && login!=='May'){
        for(const company of login==='Owner'?['A','B']:['A']) await c.query('INSERT INTO impact_visibility VALUES ($1,$2)',[digest,company]);
      }
      credentials.push(login+' '+password);
    }
    if(personal){
      await c.query("INSERT INTO perm_company_spaces VALUES ('A')");
      await c.query(`INSERT INTO perm_company_access(company,account_id,invited_by,accepted_at,can_invite)
        SELECT 'A',account_id,account_id,now(),true FROM perm_web_accounts WHERE login='A'`);
      await c.query(await readFile(new URL('./company-owners.sql',import.meta.url),'utf8'));
      await c.query(`INSERT INTO perm_tags VALUES ('A','reviewer'),('A','viewer');
        INSERT INTO perm_tag_actions VALUES ('A','reviewer','review'),('A','reviewer','view'),('A','viewer','view');
        INSERT INTO perm_company_tag_managers SELECT t.provider,w.account_id,t.tag
          FROM perm_web_accounts w CROSS JOIN perm_tags t
          WHERE w.login='A' AND t.provider='A' AND t.tag IN ('reviewer','viewer')`);
    }
    await writeFile(process.env.TRIAL_LOGIN_FILE,credentials.join('\n'),{flag:'wx',mode:0o600});
  });
} finally {await pool.end();}
