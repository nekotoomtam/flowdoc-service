import {permissionAccounts} from './permission-identity.mjs';
import {Pool} from 'pg';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createAuthoring} from '../../dist/authoring/service.js';

const pool=new Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
try {
  assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db,'permission_lab');
  if(process.argv.includes('--verify')){
    const {rows}=await pool.query(`SELECT o.po_customer,w.login,r.pdr_revision AS revision FROM perm_draft_reviews r
      JOIN perm_owners o ON o.po_template_id=r.pdr_template_id JOIN ${permissionAccounts} w ON w.account_id=r.pdr_reviewer`);
    assert.deepEqual(rows,Array.from({length:2},()=>({customer:'A',login:'May',revision:1})));
    console.log('PostgreSQL: two distinct company drafts reviewed by May at revision 1');
  }else{
    const definition=JSON.parse(await readFile('examples/area-template.json','utf8'));
    for(const [suffix,name] of [['one','ใบส่งของบริษัท A'],['two','ใบส่งของเพิ่มเติม']]){
      definition.name=name;definition.docKey='editor-draft-company-a-'+suffix;
      const result=await createAuthoring(pool,'company:A',{imagesEnabled:false,maxOutstanding:1})
        .createInitial({definition,expectedRevision:0,idempotencyKey:'company-review-check-'+suffix});
      assert.ok(result.ok);
      await pool.query('INSERT INTO perm_owners(po_template_id,po_customer) VALUES ($1,$2)',[result.value.templateId,'A']);
    }
  }
}finally{await pool.end();}
