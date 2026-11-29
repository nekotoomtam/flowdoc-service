import {ownerQuery} from './scope-editor.mjs';

const noop={record:async()=>{}};

// Take both snapshots in the caller's write transaction. Persist only changed
// permission facts, never document contents, credentials or request bodies.
export async function beginPermissionAudit(client,{company,actorDigest,action,login=null,tag=null,issuer=null,documentId=null}){
  if(process.env.PERMISSION_DOCUMENT_SCOPES!=='1'){
    const {rows:[schema]}=await client.query("SELECT to_regclass('permission_audit_events') IS NOT NULL AS installed");
    if(!schema.installed)return noop;
  }
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['permission-audit:'+company]);
  const {rows:[actor]}=await client.query(`SELECT account_id::text AS id,login AS name FROM perm_web_accounts WHERE key_digest=$1
    UNION ALL SELECT 'team:'||provider||':'||actor,actor FROM perm_keys WHERE digest=$1 LIMIT 1`,[actorDigest]);
  if(!actor)throw Error('Audit actor not found');
  const filters=['company=$1'],values=[company];
  for(const [column,value] of [['login',login],['tag',tag],['issuer',issuer],['document_id',documentId]]){
    if(value!==null){values.push(value);filters.push(column+'=$'+values.length);}
  }
  if(action==='review-policy')filters.push("kind='reviewPolicy'");
  const query='SELECT DISTINCT kind,issuer,tag,login,account_id,document_id,document_name,capability,value FROM permission_audit_facts WHERE '+filters.join(' AND ');
  const capture=async()=>new Map((await client.query(query,values)).rows.map(row=>[JSON.stringify(row),row]));
  const before=await capture();
  return {async record({invitationId}={}){
    const after=await capture();
    const removed=[...before].filter(([key])=>!after.has(key)).map(([,row])=>row);
    const added=[...after].filter(([key])=>!before.has(key)).map(([,row])=>row);
    const changed=[...removed,...added];
    if(!changed.length)return;
    const memberNames=[...new Set([login,...changed.map(r=>r.login)].filter(Boolean))].sort();
    const documents=[...new Map(changed.filter(r=>r.document_id).map(r=>[r.document_id,r.document_name]))];
    const subject={login,tag,issuer,documents:documents.map(([id,name])=>({id,name}))};
    if(invitationId)subject.invitationId=invitationId;
    await client.query(`INSERT INTO permission_audit_events(company,actor_id,actor_name,action,subject,before_rows,after_rows,member_names,document_ids)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[company,actor.id,actor.name,action,subject,JSON.stringify(removed),JSON.stringify(added),memberNames,documents.map(([id])=>id)]);
  }};
}

export function registerPermissionAudit(app,pool){
  const base='/api/companies/:company/permission-history';
  function read(path,handler){
    app.get(base+path,async(req,reply)=>{
      const company=req.params.company;
      const client=await pool.connect();
      try{
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        if(!(await client.query(ownerQuery,[company,req.webDigest])).rowCount){
          await client.query('ROLLBACK');return reply.code(403).send();
        }
        const [status,body]=await handler(client,company,req);
        await client.query('COMMIT');return reply.code(status).send(body);
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    });
  }
  read('/filters',async(client,company)=>{
    const {rows:members}=await client.query('SELECT DISTINCT unnest(member_names) AS name FROM permission_audit_events WHERE company=$1 ORDER BY name',[company]);
    const {rows:docs}=await client.query(`SELECT DISTINCT ON (d->>'id') d->>'id' AS id,d->>'name' AS name
      FROM permission_audit_events e CROSS JOIN LATERAL jsonb_array_elements(subject->'documents') d
      WHERE company=$1 ORDER BY d->>'id',e.id DESC`,[company]);
    return [200,{members:members.map(r=>r.name),docs}];
  });
  read('',async(client,company,req)=>{
    const {login,documentId,before}=req.query;
    if([login,documentId].some(v=>v!==undefined&&(typeof v!=='string'||v.length>160))||before!==undefined&&!/^\d{1,18}$/.test(before))return [400];
    const {rows}=await client.query(`SELECT id,changed_at AS "changedAt",actor_name AS actor,action,subject,
      jsonb_array_length(before_rows) AS removed,jsonb_array_length(after_rows) AS added
      FROM permission_audit_events WHERE company=$1 AND ($2::text IS NULL OR member_names@>ARRAY[$2::text])
      AND ($3::text IS NULL OR document_ids@>ARRAY[$3::text]) AND ($4::bigint IS NULL OR id<$4)
      ORDER BY id DESC LIMIT 26`,[company,login??null,documentId??null,before??null]);
    return [200,{events:rows.slice(0,25),next:rows.length>25?rows[24].id:null}];
  });
  read('/:event',async(client,company,req)=>{
    if(!/^\d{1,18}$/.test(req.params.event))return [404];
    const {rows:[event]}=await client.query(`SELECT before_rows AS before,after_rows AS after FROM permission_audit_events
      WHERE company=$1 AND id=$2`,[company,req.params.event]);
    return event?[200,event]:[404];
  });
}
