import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { createAuthoring } from '../../dist/authoring/service.js';
import { OperationError } from '../../dist/errors.js';

// Deliberately mounts only the two operations covered by the trial policy.
export function scopedEditor(pool) {
  const app = Fastify({logger: false});
  app.route({
    method: ['GET', 'PUT'], url: '/authoring/drafts/:id',
    schema: {params: {type: 'object', properties: {id: {type:'string', format:'uuid'}}}},
    async handler(req, reply) {
      const bearer = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '');
      if (!bearer) return reply.code(401).send();
      const digest = createHash('sha256').update(bearer[1]).digest('hex');
      const {rows: [key]} = await pool.query('SELECT actor FROM perm_keys WHERE digest=$1',[digest]);
      if (!key) return reply.code(401).send();
      const authorize = async (client, id, action) => {
        const result = await client.query(`
          SELECT t.doc_key FROM templates t
          JOIN perm_owners o ON o.template_id=t.id
          JOIN perm_keys k ON k.customer=o.customer
          JOIN perm_assignments a ON a.provider=k.provider AND a.actor=k.actor AND a.customer=k.customer
          JOIN perm_tag_actions g ON g.provider=a.provider AND g.tag=a.tag
          JOIN perm_delegations d ON d.provider=k.provider AND d.customer=k.customer AND d.action=g.action
          WHERE t.id=$1 AND k.digest=$2 AND k.actor=$3 AND g.action=$4
            AND (g.action='view' OR k.allow_edit)
          LIMIT 1 FOR SHARE OF o,k,a,g,d FOR UPDATE OF t`, [id,digest,key.actor,action]);
        if (!result.rowCount) throw new OperationError('TEMPLATE_NOT_FOUND','templateId','Draft not found');
        return result.rows[0];
      };
      const api = createAuthoring(pool,key.actor,{imagesEnabled:false,maxOutstanding:1},authorize);
      const r = req.method === 'PUT' ? await api.save(req.params.id,req.body) : await api.get(req.params.id);
      reply.header('Cache-Control','no-store');
      return reply.code(r.ok ? 200 : r.issues[0].code==='TEMPLATE_NOT_FOUND' ? 404 : r.issues[0].code==='STORAGE_FAILED' ? 503 : 422).send(r);
    }
  });
  return app;
}
