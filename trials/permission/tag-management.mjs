import {createHash} from 'node:crypto';
import {transaction} from '../../dist/db/connection.js';

export function bearerDigest(req) {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '');
  return match && createHash('sha256').update(match[1]).digest('hex');
}

export function registerTagManagement(app, pool, identify = bearerDigest) {
  function route(url, capability, change, method='PUT') {
    app.route({method,url,handler:async (req, reply) => {
      const digest = identify(req);
      if (!digest) return reply.code(401).send();
      const status = await transaction(pool, async client => {
        const {rows:[key]} = await client.query(
          'SELECT provider, actor, customer FROM perm_keys WHERE digest=$1 FOR SHARE',[digest]);
        if (!key) return 401;
        const {rows:[management]} = await client.query(
          'SELECT assign_tags, edit_provider_tags FROM perm_management_keys WHERE digest=$1 FOR SHARE',[digest]);
        if (!management?.[capability]) return 403;
        // Both operations serialize on the same tag before inspecting its actions.
        const tag = await client.query(
          'SELECT 1 FROM perm_tags WHERE provider=$1 AND tag=$2 FOR UPDATE',[key.provider,req.params.tag]);
        if (!tag.rowCount) return 404;
        return change(client,key,req.params,req.method);
      });
      return reply.code(status).send();
    }});
  }

  route('/management/members/:member/tags/:tag','assign_tags',async (client,key,{member,tag},method) => {
    const target = await client.query(
      'SELECT 1 FROM perm_members WHERE provider=$1 AND actor=$2 FOR SHARE',[key.provider,member]);
    if (!target.rowCount) return 404;
    const actions = await client.query(
      'SELECT action FROM perm_tag_actions WHERE provider=$1 AND tag=$2',[key.provider,tag]);
    const allowed = await client.query(
      'SELECT action FROM perm_assignable_actions WHERE provider=$1 AND actor=$2 AND customer=$3 FOR SHARE',
      [key.provider,key.actor,key.customer]);
    const ceiling = new Set(allowed.rows.map(row=>row.action));
    if (!actions.rowCount || actions.rows.some(row=>!ceiling.has(row.action))) return 403;
    const statement=method==='DELETE'
      ? 'DELETE FROM perm_assignments WHERE provider=$1 AND actor=$2 AND customer=$3 AND tag=$4'
      : 'INSERT INTO perm_assignments(provider,actor,customer,tag) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING';
    await client.query(statement,
      [key.provider,member,key.customer,tag]);
    return 204;
  },['PUT','DELETE']);

  route('/management/tags/:tag/actions/:action','edit_provider_tags',async (client,key,{tag,action}) => {
    const grant = await client.query(
      'SELECT 1 FROM perm_provider_tag_editor_actions WHERE provider=$1 AND actor=$2 AND action=$3 FOR SHARE',
      [key.provider,key.actor,action]);
    if (!grant.rowCount) return 403;
    await client.query('INSERT INTO perm_tag_actions(provider,tag,action) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [key.provider,tag,action]);
    return 204;
  });
}
