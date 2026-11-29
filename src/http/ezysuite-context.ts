import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function errorResponse(description: string, code: string) {
  return {description, type: 'object', additionalProperties: false, required: ['code'],
    properties: {code: {type: 'string', enum: [code]}}};
}

const contextSchema = {
  operationId: 'getIntegrationContext',
  tags: ['สิทธิ์การเชื่อมต่อ'],
  summary: 'ตรวจสิทธิ์ใช้แท็กของบริษัท',
  description: 'ตรวจว่ากุญแจบริษัทใช้แท็กนี้ได้ ณ เวลาที่เรียก การทำงานกับโครงเอกสารต้องตรวจสิทธิ์รายโครงอีกครั้ง',
  security: [{serviceToken: []}],
  headers: {type: 'object', required: ['x-flowdoc-tag'],
    properties: {'x-flowdoc-tag': {type: 'string', format: 'uuid', description: 'UUID ของแท็กที่มอบให้กุญแจนี้'}}},
  response: {
    200: {description: 'กุญแจใช้แท็กนี้ได้', type: 'object', additionalProperties: false,
      required: ['company', 'tagId'], properties: {company: {type: 'string'}, tagId: {type: 'string', format: 'uuid'}}},
    400: errorResponse('ต้องส่ง UUID ของแท็กหนึ่งรายการ', 'INVALID_TAG_HEADER'),
    401: errorResponse('ไม่พบกุญแจที่ใช้ยืนยันระบบลูกค้า', 'INVALID_CREDENTIAL'),
    403: errorResponse('กุญแจนี้ใช้แท็กที่ระบุไม่ได้', 'TAG_NOT_ALLOWED')
  }
};

export function registerEzySuiteContext(app: FastifyInstance, pool: Pool) {
  // Authenticate before reporting malformed tag headers, including duplicate raw headers.
  app.get('/flowdoc/v1/context', {schema: contextSchema, attachValidation: true}, async (request, reply) => {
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
