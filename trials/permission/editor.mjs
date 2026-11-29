import Fastify from 'fastify';
import { registerTagManagement, bearerDigest } from './tag-management.mjs';
import { createAuthoring } from '../../dist/authoring/service.js';
import { OperationError } from '../../dist/errors.js';

// Isolated service entry point.
export function scopedEditor(pool) {
  const app = Fastify({logger: false});
  registerTagManagement(app, pool);
  app.route({
    method: ['GET', 'PUT'], url: '/authoring/drafts/:id',
    schema: {params: {type: 'object', properties: {id: {type:'string', format:'uuid'}}}},
    async handler(req, reply) {
      const digest = bearerDigest(req);
      if (!digest) return reply.code(401).send();
      const {rows: [key]} = await pool.query('SELECT pk_actor AS actor FROM perm_keys WHERE pk_digest=$1',[digest]);
      if (!key) return reply.code(401).send();
      const authorize = async (client, id, action) => {
        const result = await client.query(`
          SELECT t.tpl_doc_key AS doc_key FROM templates t
          JOIN perm_owners o ON o.po_template_id=t.tpl_id
          JOIN perm_keys k ON k.pk_customer=o.po_customer
          JOIN perm_assignments a ON a.pas_provider=k.pk_provider AND a.pas_actor=k.pk_actor AND a.pas_customer=k.pk_customer
          JOIN perm_tag_actions g ON g.pta_provider=a.pas_provider AND g.pta_tag=a.pas_tag
          JOIN perm_delegations d ON d.pd_provider=k.pk_provider AND d.pd_customer=k.pk_customer AND d.pd_action=g.pta_action
          WHERE t.tpl_id=$1 AND k.pk_digest=$2 AND k.pk_actor=$3 AND g.pta_action=$4
            AND (g.pta_action='view' OR k.pk_allow_edit)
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
