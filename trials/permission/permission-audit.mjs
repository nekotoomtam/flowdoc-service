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
  const {rows:[actor]}=await client.query(`SELECT pwa_account_id::text AS id,pwa_login AS name FROM perm_web_accounts WHERE pwa_key_digest=$1
    UNION ALL SELECT 'team:'||pk_provider||':'||pk_actor,pk_actor FROM perm_keys WHERE pk_digest=$1 LIMIT 1`,[actorDigest]);
  if(!actor)throw Error('Audit actor not found');
  const filters=['paf_company=$1'],values=[company];
  for(const [column,value] of [['paf_login',login],['paf_tag',tag],['paf_issuer',issuer],['paf_document_id',documentId]]){
    if(value!==null){values.push(value);filters.push(column+'=$'+values.length);}
  }
  if(action==='review-policy')filters.push("paf_kind='reviewPolicy'");
  const query=`SELECT DISTINCT paf_kind AS kind,paf_issuer AS issuer,paf_tag AS tag,paf_login AS login,
    paf_account_id AS account_id,paf_document_id AS document_id,paf_document_name AS document_name,
    paf_capability AS capability,paf_value AS value
    FROM permission_audit_facts WHERE `+filters.join(' AND ');
  // A deleted tag cascades to key memberships. Record their public identifiers
  // in the same audit transaction, even for a tag with no active permissions.
  const capture=async()=>{
    const {rows}=await client.query(query,values);
    if(action==='tag.delete'){
      const links=await client.query(`
        SELECT 'workspaceApiKeyTag' AS kind, t.pt_tag AS tag, t.pt_public_id AS "tagId", m.wakt_key_id AS "keyId"
        FROM perm_tags t JOIN workspace_api_key_tags m ON m.wakt_tag_id=t.pt_public_id
        WHERE t.pt_provider=$1 AND t.pt_tag=$2 ORDER BY m.wakt_key_id`,[company,tag]);
      rows.push(...links.rows);
    }
    return new Map(rows.map(row=>[JSON.stringify(row),row]));
  };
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
    await client.query(`INSERT INTO permission_audit_events(pae_company,pae_actor_id,pae_actor_name,pae_action,pae_subject,pae_before_rows,pae_after_rows,pae_member_names,pae_document_ids)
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
    const {rows:members}=await client.query('SELECT DISTINCT unnest(pae_member_names) AS name FROM permission_audit_events WHERE pae_company=$1 ORDER BY name',[company]);
    const {rows:docs}=await client.query(`SELECT DISTINCT ON (d->>'id') d->>'id' AS id,d->>'name' AS name
      FROM permission_audit_events e CROSS JOIN LATERAL jsonb_array_elements(e.pae_subject->'documents') d
      WHERE e.pae_company=$1 ORDER BY d->>'id',e.pae_id DESC`,[company]);
    return [200,{members:members.map(r=>r.name),docs}];
  });
  read('',async(client,company,req)=>{
    const {login,documentId,before}=req.query;
    if([login,documentId].some(v=>v!==undefined&&(typeof v!=='string'||v.length>160))||before!==undefined&&!/^\d{1,18}$/.test(before))return [400];
    const {rows}=await client.query(`SELECT pae_id AS id,pae_changed_at AS "changedAt",pae_actor_name AS actor,pae_action AS action,pae_subject AS subject,
      jsonb_array_length(pae_before_rows) AS removed,jsonb_array_length(pae_after_rows) AS added
      FROM permission_audit_events WHERE pae_company=$1 AND ($2::text IS NULL OR pae_member_names@>ARRAY[$2::text])
      AND ($3::text IS NULL OR pae_document_ids@>ARRAY[$3::text]) AND ($4::bigint IS NULL OR pae_id<$4)
      ORDER BY pae_id DESC LIMIT 26`,[company,login??null,documentId??null,before??null]);
    return [200,{events:rows.slice(0,25),next:rows.length>25?rows[24].id:null}];
  });
  read('/:event',async(client,company,req)=>{
    if(!/^\d{1,18}$/.test(req.params.event))return [404];
    const {rows:[event]}=await client.query(`SELECT pae_before_rows AS before,pae_after_rows AS after FROM permission_audit_events
      WHERE pae_company=$1 AND pae_id=$2`,[company,req.params.event]);
    return event?[200,event]:[404];
  });
}
