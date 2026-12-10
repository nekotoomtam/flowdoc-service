import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';
import {registerEzySuiteContext} from './ezysuite-context.js';
import type {PublishedPdfDependencies} from './render-published-pdf.js';

export async function registerEzySuiteApi(app: FastifyInstance, options: {pool: Pool; offlineExport?: boolean; pdf?: PublishedPdfDependencies}) {
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {title: 'FlowDoc API', version: '0.1.0-trial',
        description: 'คู่มือ API สำหรับเรียกจากระบบหลังบ้านขององค์กร ในชุดทดลอง'},
      components: {securitySchemes: {serviceToken: {type: 'http', scheme: 'bearer',
        description: 'กุญแจ API ของพื้นที่ทำงาน (Workspace API Key) ส่งผ่าน Authorization ในรูปแบบ Bearer <API_KEY> กุญแจแบบเดิมต้องส่ง X-FlowDoc-Tag เพิ่ม'}}}
    }
  });
  if (options.offlineExport) await app.register(swaggerUi, {
    routePrefix: '/flowdoc/v1/docs',
    staticCSP: true,
    uiConfig: {supportedSubmitMethods: [], validatorUrl: null, docExpansion: 'list',
      displayOperationId: true, defaultModelsExpandDepth: -1}
  });
  registerEzySuiteContext(app, options.pool, options.pdf);
}
