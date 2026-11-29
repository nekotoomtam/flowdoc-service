import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerEzySuiteContext(app: FastifyInstance, pool: Pool) {
  app.get('/flowdoc/v1/context', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const headers = request.raw.headersDistinct;
    const auth = headers.authorization;
    const token = auth?.length === 1 && /^Bearer ([A-Za-z0-9_-]{32,200})$/i.exec(auth[0] ?? '');
    if (!token) return reply.code(401).send({code: 'INVALID_CREDENTIAL'});
    const digest = createHash('sha256').update(token[1]!).digest('hex');
    const tags = headers['x-flowdoc-tag'];
    const tag = tags?.length === 1 ? tags[0] : undefined;
    const validTag = tag !== undefined && uuid.test(tag);

    // Resolve the key and its current allowlist in the same database snapshot.
    const result = await pool.query<{company: string; tag_id: string | null}>(`
      SELECT k.company, g.tag_id
      FROM ezysuite_keys k
      LEFT JOIN ezysuite_key_tags g
        ON g.company = k.company AND g.digest = k.digest AND g.tag_id = $2
      WHERE k.digest = $1
    `, [digest, validTag ? tag : null]);
    const context = result.rows[0];
    if (!context) return reply.code(401).send({code: 'INVALID_CREDENTIAL'});
    if (!validTag) return reply.code(400).send({code: 'INVALID_TAG_HEADER'});
    if (!context.tag_id) return reply.code(403).send({code: 'TAG_NOT_ALLOWED'});
    return {company: context.company, tagId: context.tag_id};
  });
}
