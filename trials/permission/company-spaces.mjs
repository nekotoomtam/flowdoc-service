import {registerDocumentAccessSummary,verifyDirectRemoval} from './document-access-summary.mjs';
import {registerDocumentTrash} from './document-trash.mjs';
import {registerScopeEditor} from './scope-editor.mjs';
import {transaction} from '../../dist/db/connection.js';

export function registerCompanySpaces(app, pool) {
  function cleanName(value){
    if(typeof value!=='string')return '';
    const name=value.trim().normalize('NFC');
    return name.length<=80 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._&()'-]*$/u.test(name)?name:'';
  }
  const scoped=process.env.PERMISSION_DOCUMENT_SCOPES==='1';
  if(scoped){registerDocumentAccessSummary(app,pool);registerScopeEditor(app,pool,cleanName);registerDocumentTrash(app,pool);}
  app.post('/api/companies',async(req,reply)=>{
    const company=cleanName(req.body?.name);
    if(!company)return reply.code(400).send();
    const result=await transaction(pool,async c=>{
      const {rows:[account]}=await c.query('SELECT account_id FROM perm_web_accounts WHERE key_digest=$1',[req.webDigest]);
      if(!account)return 401;
      const args=[company,account.account_id];
      const created=await c.query(`INSERT INTO perm_company_spaces(company)
        SELECT $1 WHERE NOT EXISTS (SELECT provider FROM perm_members WHERE provider=$1
          UNION ALL SELECT provider FROM perm_tags WHERE provider=$1
          UNION ALL SELECT customer FROM perm_delegations WHERE customer=$1 OR provider=$1
          UNION ALL SELECT customer FROM perm_owners WHERE customer=$1)
        ON CONFLICT DO NOTHING RETURNING company`,[company]);
      if(!created.rowCount)return 409;
      await c.query('INSERT INTO perm_company_access(company,account_id,invited_by,accepted_at,can_invite) VALUES ($1,$2,$2,now(),true)',args);
      await c.query('INSERT INTO perm_company_owners VALUES ($1,$2)',args);
      await c.query("INSERT INTO perm_tags VALUES ($1,'viewer')",[company]);
      await c.query("INSERT INTO perm_tag_actions VALUES ($1,'viewer','view')",[company]);
      if(!scoped)await c.query("INSERT INTO perm_company_member_tags VALUES ($1,$2,'viewer')",args);
      await c.query("INSERT INTO perm_company_tag_managers VALUES ($1,$2,'viewer')",args);
      return 201;
    });
    return reply.code(result).send(result===201?{company}:undefined);
  });
  app.post('/api/companies/:company/tags',async(req,reply)=>{
    const tag=cleanName(req.body?.name),actions=req.body?.actions;
    if(!tag||!Array.isArray(actions)||actions.some(a=>!['view','review'].includes(a)))return reply.code(400).send();
    const result=await transaction(pool,async c=>{
      const company=req.params.company;
      const {rows:[owner]}=await c.query(`SELECT account_id FROM perm_company_owners JOIN perm_web_accounts USING(account_id)
        WHERE company=$1 AND key_digest=$2 FOR SHARE`,[company,req.webDigest]);
      if(!owner)return 403;
      const created=await c.query('INSERT INTO perm_tags VALUES ($1,$2) ON CONFLICT DO NOTHING',[company,tag]);
      if(!created.rowCount)return 409;
      await c.query('INSERT INTO perm_tag_actions SELECT $1,$2,unnest($3::text[])',[company,tag,[...new Set(actions)]]);
      await c.query('INSERT INTO perm_company_tag_managers VALUES ($1,$2,$3)',[company,owner.account_id,tag]);
      return 201;
    });
    return reply.code(result).send();
  });
  app.get('/api/company-management',async(req)=>{
    const {rows}=await pool.query(`
      WITH managers AS (
        SELECT m.company,m.account_id,m.can_invite,o.account_id IS NOT NULL AS is_owner
        FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
        LEFT JOIN perm_company_owners o USING(company,account_id)
        WHERE w.key_digest=$1 AND m.accepted_at IS NOT NULL
      ), manageable_tags AS (
        SELECT m.company,t.tag FROM managers m JOIN perm_tags t ON t.provider=m.company
        WHERE m.is_owner OR EXISTS (SELECT FROM perm_company_tag_managers g
          WHERE g.company=m.company AND g.account_id=m.account_id AND g.tag=t.tag)
      )
      SELECT ${scoped} AS "documentScopes",m.company,m.is_owner AS "isOwner",
        (m.is_owner OR m.can_invite) AS "canInvite",m.is_owner AS "canCreateTag",
        (SELECT json_object_agg(g.tag, ARRAY(
          ${scoped ? 'SELECT b.action FROM scope_bindings b WHERE b.company=g.company AND b.issuer=g.company AND b.tag=g.tag ORDER BY b.action' : 'SELECT t.action FROM perm_tag_actions t WHERE t.provider=g.company AND t.tag=g.tag ORDER BY t.action'}
        )) FROM manageable_tags g WHERE g.company=m.company) AS "tagActions",
        ARRAY(SELECT json_build_object('login',person.login,'accepted',member.accepted_at IS NOT NULL,
          'isOwner',owner.account_id IS NOT NULL,
          'tags',ARRAY(SELECT a.tag FROM perm_company_member_tags a
            WHERE a.company=member.company AND a.account_id=member.account_id ORDER BY a.tag))
          FROM perm_company_access member JOIN perm_web_accounts person USING(account_id)
          LEFT JOIN perm_company_owners owner USING(company,account_id)
          WHERE member.company=m.company ORDER BY member.accepted_at IS NULL,person.login) AS members,
        ARRAY(SELECT g.tag FROM manageable_tags g WHERE g.company=m.company ORDER BY g.tag) AS tags
      FROM managers m WHERE m.is_owner OR m.can_invite OR EXISTS
        (SELECT FROM manageable_tags g WHERE g.company=m.company)
      ORDER BY m.company`,[req.webDigest]);
    return {items:rows};
  });
  app.get('/api/workspaces', async req => {
    const {rows} = await pool.query(`
      WITH sources AS (
        SELECT company,kind,issuer,tag,action FROM perm_workspace_action_sources WHERE key_digest=$1
      ), companies AS (
        SELECT m.company FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
        WHERE w.key_digest=$1 AND m.accepted_at IS NOT NULL
        UNION SELECT company FROM sources
      )
      SELECT c.company,
        ${scoped ? `EXISTS (SELECT FROM perm_company_owners o JOIN perm_company_access m USING(company,account_id)
          JOIN perm_web_accounts w USING(account_id) WHERE o.company=c.company AND w.key_digest=$1
          AND m.accepted_at IS NOT NULL) AS "isOwner",` : ''}
        ARRAY(SELECT DISTINCT action FROM sources WHERE company=c.company ORDER BY action) AS actions,
        ARRAY(SELECT json_build_object('action',action,'kind',kind,'issuer',issuer,'tag',tag)
              FROM sources WHERE company=c.company ORDER BY action,kind,issuer,tag) AS sources
      FROM companies c ORDER BY c.company`, [req.webDigest]);
    return {items:[{kind:'personal'}, ...rows.map(row => ({kind:'company', ...row}))]};
  });

  app.route({method:['PUT','DELETE'],url:'/api/companies/:company/members/:login/tags/:tag',handler:async (req, reply) => {
    const {company,login,tag}=req.params;
    const change=req.method==='DELETE'
      ? 'DELETE FROM perm_company_member_tags USING member,manager WHERE company=$1 AND perm_company_member_tags.account_id=member.account_id AND tag=$2'
      : 'INSERT INTO perm_company_member_tags(company,account_id,tag) SELECT $1,member.account_id,$2 FROM member CROSS JOIN manager ON CONFLICT DO NOTHING';
    const changeTag=async client=>{
      const {rows:[result]}=await client.query(`
      WITH manager AS (
        SELECT 1 FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
        JOIN perm_tags t ON t.provider=m.company AND t.tag=$2
        WHERE m.company=$1 AND w.key_digest=$3 AND m.accepted_at IS NOT NULL AND
          (EXISTS (SELECT FROM perm_company_owners o WHERE o.company=m.company AND o.account_id=m.account_id FOR SHARE)
           OR EXISTS (SELECT FROM perm_company_tag_managers g WHERE g.company=m.company AND g.account_id=m.account_id AND g.tag=t.tag FOR SHARE))
        FOR SHARE OF m,t
      ), member AS (
        SELECT m.account_id FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
        WHERE m.company=$1 AND w.login=$4 AND m.accepted_at IS NOT NULL FOR SHARE OF m
      ), assigned AS (
        ${change}
      ) SELECT EXISTS(SELECT FROM manager) AS allowed, EXISTS(SELECT FROM member) AS found`,
      [company,tag,req.webDigest,login]);
      return !result.allowed?403:result.found?204:404;
    };
    if(req.method!=='DELETE'||req.body===undefined||req.body===null)return reply.code(await changeTag(pool)).send();
    if(!scoped)return reply.code(400).send();
    try{
      const status=await transaction(pool,async client=>{
        const valid=await verifyDirectRemoval(client,req);
        return valid===200?changeTag(client):valid;
      });
      return reply.code(status).send();
    }catch(error){
      if(error.code==='40001'||error.code==='40P01')return reply.code(409).send();
      throw error;
    }
  }});

  app.get('/api/invitations', async req => {
    const {rows} = await pool.query(`
      SELECT m.invitation_id AS id, m.company FROM perm_company_access m
      JOIN perm_web_accounts w USING (account_id)
      WHERE w.key_digest=$1 AND m.accepted_at IS NULL ORDER BY m.company`, [req.webDigest]);
    return {items:rows};
  });

  app.post('/api/companies/:company/invitations', async (req, reply) => {
    const login = req.body?.login;
    if (typeof login !== 'string' || !login.trim()) return reply.code(400).send();
    const {rows:[result]} = await pool.query(`
      WITH inviter AS (
        SELECT w.account_id FROM perm_company_access m JOIN perm_web_accounts w USING (account_id)
        WHERE m.company=$1 AND w.key_digest=$2 AND m.accepted_at IS NOT NULL
          AND (m.can_invite OR EXISTS (SELECT FROM perm_company_owners o WHERE o.company=m.company AND o.account_id=m.account_id FOR SHARE))
        FOR SHARE OF m
      ), invitee AS (
        SELECT account_id FROM perm_web_accounts WHERE login=$3
      ), added AS (
        INSERT INTO perm_company_access(company,account_id,invited_by)
        SELECT $1, invitee.account_id, inviter.account_id FROM inviter CROSS JOIN invitee
        ON CONFLICT (company,account_id) DO NOTHING RETURNING invitation_id
      ) SELECT EXISTS(SELECT FROM inviter) AS allowed, EXISTS(SELECT FROM invitee) AS found,
               EXISTS(SELECT FROM added) AS created`, [req.params.company,req.webDigest,login]);
    return reply.code(!result.allowed ? 403 : !result.found ? 404 : result.created ? 201 : 204).send();
  });

  app.post('/api/invitations/:id/accept', async (req, reply) => {
    const {rowCount} = await pool.query(`
      UPDATE perm_company_access m SET accepted_at=COALESCE(m.accepted_at,now())
      FROM perm_web_accounts w WHERE w.key_digest=$1 AND w.account_id=m.account_id
      AND m.invitation_id::text=$2`, [req.webDigest,req.params.id]);
    return reply.code(rowCount ? 204 : 404).send();
  });
}
