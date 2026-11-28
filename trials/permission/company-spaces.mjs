export function registerCompanySpaces(app, pool) {
  app.get('/api/workspaces', async req => {
    const {rows} = await pool.query(`
      SELECT m.company, ARRAY(
        SELECT DISTINCT d.action FROM perm_assignments a
        JOIN perm_tag_actions t USING (provider,tag)
        JOIN perm_delegations d USING (customer,provider,action)
        WHERE a.provider=k.provider AND a.actor=k.actor AND a.customer=m.company
        ORDER BY d.action
      ) AS actions
      FROM perm_web_accounts w JOIN perm_keys k ON k.digest=w.key_digest
      JOIN perm_company_access m USING (account_id)
      WHERE w.key_digest=$1 AND m.accepted_at IS NOT NULL ORDER BY m.company`, [req.webDigest]);
    return {items:[{kind:'personal'}, ...rows.map(row => ({kind:'company', ...row}))]};
  });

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
