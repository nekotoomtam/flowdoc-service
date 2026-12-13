import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type {FastifyInstance} from 'fastify';
import type {Pool} from 'pg';
import {registerEzySuiteContext} from './ezysuite-context.js';
import type {WorkspaceBrowserConfig} from './workspace-mode.js';

export async function registerEzySuiteApi(app: FastifyInstance, options: {pool: Pool; offlineExport?: boolean; workspace?: WorkspaceBrowserConfig}) {
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {title: 'FlowDoc API', version: '0.1.0-trial',
        description: 'คู่มือ API สำหรับเรียกจากระบบหลังบ้านขององค์กร ในชุดทดลอง'},
      components: {securitySchemes: {serviceToken: {type: 'http', scheme: 'bearer',
        description: 'กุญแจ API ของพื้นที่ทำงาน (Workspace API Key) ส่งผ่าน Authorization ในรูปแบบ Bearer <API_KEY>'}}}
    }
  });
  if (options.offlineExport) await app.register(swaggerUi, {
    routePrefix: '/flowdoc/v1/docs',
    staticCSP: true,
    uiConfig: {supportedSubmitMethods: [], validatorUrl: null, docExpansion: 'list',
      displayOperationId: true, defaultModelsExpandDepth: -1}
  });
  registerEzySuiteContext(app, options.pool);
  if(options.workspace?.embed?.length) {
    const {registerEditorEmbed}=await import('./editor-embed.js');
    await app.register(registerEditorEmbed,{pool:options.pool,workspace:options.workspace});
  }
}
