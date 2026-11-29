import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';
import {registerEzySuiteContext} from './ezysuite-context.js';

export async function registerEzySuiteApi(app: FastifyInstance, options: {pool: Pool; offlineExport?: boolean}) {
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {title: 'FlowDoc · EzySuite API', version: '0.1.0-trial',
        description: 'คู่มือ API สำหรับเรียกจากระบบหลังบ้านของ EzySuite ในชุดทดลอง'},
      components: {securitySchemes: {serviceToken: {type: 'http', scheme: 'bearer',
        description: 'กุญแจของระบบลูกค้า ส่งผ่าน Authorization header'}}}
    }
  });
  if (options.offlineExport) await app.register(swaggerUi, {
    routePrefix: '/flowdoc/v1/docs',
    staticCSP: true,
    uiConfig: {supportedSubmitMethods: [], validatorUrl: null, docExpansion: 'list',
      displayOperationId: true, defaultModelsExpandDepth: -1}
  });
  registerEzySuiteContext(app, options.pool);
}
