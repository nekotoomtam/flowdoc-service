export function registerCompanySpaces(app, pool) {
  app.get('/api/company-management',async(req)=>{
    const {rows}=await pool.query(`
      SELECT m.company,m.can_invite AS "canInvite",
        (SELECT json_object_agg(g.tag, ARRAY(
          SELECT t.action FROM perm_tag_actions t WHERE t.provider=g.company AND t.tag=g.tag ORDER BY t.action
        )) FROM perm_company_tag_managers g WHERE g.company=m.company AND g.account_id=m.account_id) AS "tagActions",
        ARRAY(SELECT json_build_object('login',person.login,'accepted',member.accepted_at IS NOT NULL,
          'tags',ARRAY(SELECT a.tag FROM perm_company_member_tags a
            WHERE a.company=member.company AND a.account_id=member.account_id ORDER BY a.tag))
          FROM perm_company_access member JOIN perm_web_accounts person USING(account_id)
          WHERE member.company=m.company ORDER BY member.accepted_at IS NULL,person.login) AS members,
        ARRAY(SELECT g.tag FROM perm_company_tag_managers g
          WHERE g.company=m.company AND g.account_id=m.account_id ORDER BY g.tag) AS tags
      FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
      WHERE w.key_digest=$1 AND m.accepted_at IS NOT NULL AND (m.can_invite OR EXISTS
        (SELECT FROM perm_company_tag_managers g WHERE g.company=m.company AND g.account_id=m.account_id))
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
    const {rows:[result]}=await pool.query(`
      WITH manager AS (
        SELECT 1 FROM perm_company_tag_managers g
        JOIN perm_company_access m USING(company,account_id) JOIN perm_web_accounts w USING(account_id)
        WHERE g.company=$1 AND g.tag=$2 AND w.key_digest=$3 AND m.accepted_at IS NOT NULL
        FOR SHARE OF g,m
      ), member AS (
        SELECT m.account_id FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
        WHERE m.company=$1 AND w.login=$4 AND m.accepted_at IS NOT NULL FOR SHARE OF m
      ), assigned AS (
        ${change}
      ) SELECT EXISTS(SELECT FROM manager) AS allowed, EXISTS(SELECT FROM member) AS found`,
      [company,tag,req.webDigest,login]);
    return reply.code(!result.allowed ? 403 : result.found ? 204 : 404).send();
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
        WHERE m.company=$1 AND w.key_digest=$2 AND m.can_invite AND m.accepted_at IS NOT NULL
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
