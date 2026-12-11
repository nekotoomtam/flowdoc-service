import type {FastifyInstance, FastifyRequest, FastifyReply} from 'fastify';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod/v4';

import {transaction} from '../db/connection.js';
import {companyConsumer, documentBaseline} from '../templates/baseline.js';

import {publicInputFields} from '../templates/public-input-fields.js';
import type {TemplateDefinition} from '@flowdoc/core';

import {workspaceApiKeyDigest} from './workspace-api-credential.js';
import {catalogErrorResponse,catalogSearchInput,catalogSearchQuery,apiScopeRows,searchCatalog,
  summarizeCatalog,summaryResponse,validateSummaryQuery} from './ezysuite-catalog.js';

function errorResponse(description: string, code: string) {
  return {description, type: 'object', additionalProperties: false, required: ['code'],
    properties: {code: {type: 'string', enum: [code]}}};
}

const accessSchema = {
  querystring: {type:'object', properties:{workspaceId:{type:'string',format:'uuid',description:'รหัสพื้นที่ทำงานที่คาดไว้ เมื่อส่งมาต้องตรงกับพื้นที่ทำงานของกุญแจ API'}}},
  security: [{serviceToken: []}],
  response: {
    401: errorResponse('กุญแจ API ไม่ถูกต้องหรือถูกเพิกถอน', 'INVALID_CREDENTIAL'),
    403: errorResponse('พื้นที่ทำงานไม่ตรงกับกุญแจ API', 'WORKSPACE_MISMATCH')
  }
};

const catalogUnavailable=errorResponse('ไม่สามารถอ่านคลังโครงเอกสารได้','CATALOG_UNAVAILABLE');

const catalogTags=['โครงเอกสาร'];

const {$schema:searchBodyDialect,...searchBodySchema}=z.toJSONSchema(catalogSearchInput,{target:'draft-7',io:'input'});
const searchSchema={
  ...accessSchema,operationId:'searchTemplates',tags:catalogTags,
  summary:'ค้นหาโครงเอกสาร',
  'x-overview':'ค้นหาโครงตามสิทธิ์ของการเชื่อมต่อและโหลดผลลัพธ์ทีละหน้า',
  description:'ค้นหาบางส่วนของชื่อหรือรหัสโครง กรองตามการมีรุ่นเผยแพร่ และเรียงจากโครงที่อัปเดตล่าสุด ส่ง cursor จาก nextCursor พร้อมตัวกรองและ limit เดิมเพื่ออ่านหน้าถัดไป',
  body:{...searchBodySchema,example:{q:'invoice',isPublished:true,limit:25}},
  response:{...accessSchema.response,400:catalogErrorResponse,503:catalogUnavailable,200:{
    description:'ผลการค้นหาและ cursor สำหรับหน้าถัดไป',type:'object',additionalProperties:false,required:['items','nextCursor'],
    properties:{
      items:{type:'array',items:{type:'object',additionalProperties:false,required:['templateId','docKey','name','isPublished'],
        properties:{
          templateId:{type:'string'},docKey:{type:'string'},name:{type:'string'},
          isPublished:{type:'boolean',description:'เป็นจริงเมื่อโครงมีรุ่นเผยแพร่อย่างน้อยหนึ่งรุ่น'}
        }}},
      nextCursor:{type:'string',nullable:true,description:'ค่า null หมายถึงอ่านครบแล้ว'}
    },
    example:{items:[{templateId:'3918cf27-f39a-4988-94d8-813300214abe',docKey:'invoice-standard',name:'ใบแจ้งหนี้',isPublished:true}],nextCursor:null}
  }}
};

const summarySchema={
  ...accessSchema,operationId:'summarizeTemplateCatalog',tags:catalogTags,
  summary:'ดูภาพรวมคลังโครงเอกสาร',
  'x-overview':'ใช้แสดงจำนวนโครงเอกสารตามขอบเขตสิทธิ์ของการเชื่อมต่อ',
  description:'คืนจำนวนโครงทั้งหมด โครงที่มีรุ่นเผยแพร่ และโครงที่ยังไม่มีรุ่นเผยแพร่ ตามสิทธิ์ดูรายการของกุญแจ API',
  response:{...accessSchema.response,400:catalogErrorResponse,503:catalogUnavailable,200:summaryResponse}
};

const detailSchema = {
  ...accessSchema,
  tags: catalogTags,
  operationId: 'getTemplate',
  'x-overview': 'ใช้ยืนยันว่าเลือกเอกสารถูกใบ และตรวจเลขแก้ไขของร่างเมื่อเปิดหน้ารายละเอียด',
  summary: 'ดูรายละเอียดโครงเอกสาร',
  description: 'นำ templateId จากรายการโครงมาแทน <templateId> ใน URL ต้องมีสิทธิ์เปิดอ่านใบนี้ คำตอบแสดงชื่อ รหัสโครง และเลขแก้ไขของร่างปัจจุบัน (0 เมื่อยังไม่มีร่าง)',
  params: {type: 'object', required: ['templateId'], properties: {templateId: {
    type: 'string', description: 'รหัสจาก items[].templateId ของ API ดูรายการโครงเอกสาร'}}},
  response: {...accessSchema.response,
    200: {description: 'รายละเอียดโครงที่เปิดอ่านได้', type: 'object',
      required: ['templateId','docKey','name','draftRevision'],
      properties: {templateId: {type:'string'}, docKey: {type:'string'}, name: {type:'string'}, draftRevision: {type:'integer', minimum:0}},
      example: {templateId:'3918cf27-f39a-4988-94d8-813300214abe', docKey:'delivery-note', name:'ใบส่งของ', draftRevision:1}},
    403: {description:'ข้อมูลการเชื่อมต่อไม่ตรงกับกุญแจ API หรือขาดสิทธิ์อ่านรายละเอียดโครง', type:'object', required:['code'],
      properties:{code:{type:'string',enum:['WORKSPACE_MISMATCH','TEMPLATE_READ_DENIED']}}},
    404: errorResponse('ไม่พบโครงในขอบเขตสิทธิ์ของการเชื่อมต่อ', 'TEMPLATE_NOT_FOUND')
  }
};

const versionNumber = {type:'integer', minimum:1, nullable:true};
const versionsSchema = {
  ...detailSchema,
  operationId:'listTemplateVersions',
  'x-overview': 'ดูรายการรุ่นที่เผยแพร่และรุ่นที่พื้นที่ทำงานใช้อ่านรูปแบบข้อมูล',
  summary:'ดูรุ่นที่เผยแพร่',
  description:'ใช้ templateId จากรายการโครง ต้องมีสิทธิ์ดูรุ่นที่เผยแพร่ของใบนี้ versions เรียงจากใหม่ไปเก่า latestPublishedVersion คือรุ่นล่าสุด ส่วน apiVersion คือรุ่นเผยแพร่ที่ใช้อ่าน Schema ของพื้นที่ทำงาน ใช้รุ่นที่บริษัทปักไว้หรือรุ่นเผยแพร่ล่าสุด หากยังไม่เผยแพร่จะได้รายการว่างและเลขรุ่นเป็น null',
  response:{...detailSchema.response,
    200:{description:'รุ่นที่เผยแพร่และรุ่นที่ API ใช้',type:'object',
      required:['templateId','versions','latestPublishedVersion','pinnedVersion','apiVersion'],
      properties:{templateId:{type:'string'}, versions:{type:'array',items:{type:'integer',minimum:1}},
        latestPublishedVersion:versionNumber, pinnedVersion:{...versionNumber,description:'รุ่นที่บริษัทปักไว้ หรือ null'}, apiVersion:versionNumber},
      example:{templateId:'3918cf27-f39a-4988-94d8-813300214abe',versions:[2,1],latestPublishedVersion:2,pinnedVersion:1,apiVersion:1}},
    403:{description:'ข้อมูลการเชื่อมต่อไม่ตรงกับกุญแจ API หรือขาดสิทธิ์ดูรุ่นของโครง',type:'object',required:['code'],
      properties:{code:{type:'string',enum:['WORKSPACE_MISMATCH','TEMPLATE_VERSIONS_DENIED']}}}
  }
};

const inputFieldList={type:'array',items:{type:'object',additionalProperties:true}};
const schemaOperation = {
  ...detailSchema,
  operationId:'getTemplateInputSchema',
  summary:'ดูรูปแบบข้อมูลสำหรับออกเอกสาร',
  'x-overview':'ใช้เมื่อระบบของคุณต้องอ่านโครงสร้างตัวแปร เช่น สร้างช่องกรอกเอง หรือเช็กว่าข้อมูลที่จับคู่ไว้ยังตรงกับรุ่นที่บริษัทเลือก',
  description:'ใช้ templateId จากรายการโครงและสิทธิ์อ่าน Schema ผลลัพธ์อ้างอิงรุ่นที่เผยแพร่อยู่ตาม apiVersion แม้มีร่างใหม่ โครงที่มีเพียงร่างจะตอบ NO_PUBLISHED_VERSION อ่าน key, type และ required เพื่อกรอกค่าใน data หรือ sections ตาม sectionKey แต่ละ section ใช้ instanceKey ไม่ซ้ำกัน สำหรับ array ให้ใช้ items เป็นช่องของแต่ละแถว และ area ให้ส่งรายการ {format,data} ตาม formats ที่ระบุ',
  response:{...detailSchema.response,
    200:{description:'ช่องรับข้อมูลของรุ่นที่ใช้จริง แยกตามตำแหน่งในคำขอ',type:'object',
      required:['templateId','apiVersion','data','sections'],
      properties:{templateId:{type:'string'},apiVersion:{type:'integer',minimum:1,description:'รุ่นเผยแพร่ที่ใช้สร้าง Schema'},data:inputFieldList,
        sections:{type:'array',items:{type:'object',required:['sectionKey','data'],properties:{
          sectionKey:{type:'string'},data:inputFieldList,header:inputFieldList,footer:inputFieldList}}}},
      example:{templateId:'3918cf27-f39a-4988-94d8-813300214abe',apiVersion:1,
        data:[{key:'customerName',type:'string',required:true}],sections:[{sectionKey:'main',data:[]}]}},
    403:{description:'ข้อมูลการเชื่อมต่อไม่ตรงกับกุญแจ API หรือขาดสิทธิ์ดูรูปแบบข้อมูลของโครง',type:'object',required:['code'],
      properties:{code:{type:'string',enum:['WORKSPACE_MISMATCH','TEMPLATE_SCHEMA_DENIED']}}},
    409:errorResponse('โครงที่อนุญาตยังไม่มีรุ่นเผยแพร่ให้ใช้', 'NO_PUBLISHED_VERSION')
  }
};

const scopedDocuments = `FROM (${apiScopeRows('k.company','k.workspace_id','k.key_id')}) granted
  JOIN templates t ON t.tpl_id=granted.id`;

const detailProjection = `, (
  SELECT json_build_object('templateId',t.tpl_id,'docKey',t.tpl_doc_key,'name',t.tpl_name,
    'draftRevision',COALESCE((SELECT tc_revision FROM template_current WHERE tc_template_id=t.tpl_id),0),
    'readable',bool_or(granted.action='read'))
  ${scopedDocuments}
    WHERE t.tpl_id=$2 AND granted.action IN ('list','read')
  GROUP BY t.tpl_id,t.tpl_doc_key,t.tpl_name
) AS detail`;

const versionsProjection = `, (SELECT bool_or(granted.action='versions')
  ${scopedDocuments} WHERE t.tpl_id=$2 AND granted.action IN ('list','read','versions')
) AS versions_allowed`;

const schemaProjection = `, (SELECT bool_or(granted.action='schema')
  ${scopedDocuments} WHERE t.tpl_id=$2 AND granted.action IN ('list','read','versions','schema')
) AS schema_allowed`;

export function registerEzySuiteContext(app: FastifyInstance, pool: Pool) {
  function handler(operation: 'search' | 'summary' | 'detail' | 'versions' | 'schema') {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
      const digest=workspaceApiKeyDigest(request.raw.headersDistinct?.authorization);
      if (!digest) return reply.code(401).send({code: 'INVALID_CREDENTIAL'});

      const catalogRead=operation==='summary'||operation==='search';
      // Resolve the key and its current allowlist in the same database snapshot.
      const values = [digest];
      if (!catalogRead) values.push((request.params as {templateId:string}).templateId);
      const projection = {summary:'',search:'',detail:detailProjection,versions:versionsProjection,schema:schemaProjection}[operation];
      const resolve = (db: Pool | PoolClient) => db.query<{company: string; workspace_id:string; key_id:string; schema_allowed?: boolean | null; versions_allowed?: boolean | null; detail?: {readable:boolean; templateId:string; docKey:string; name:string; draftRevision:number}}>(`
        WITH key_context AS (
          SELECT w.ws_legacy_workspace_key AS company,k.wak_workspace_id AS workspace_id,k.wak_id AS key_id
          FROM workspace_api_keys k JOIN workspaces w ON w.ws_id=k.wak_workspace_id
          WHERE k.wak_digest=$1 AND k.wak_revoked_at IS NULL AND w.ws_kind='company'
        )
        SELECT k.company,k.workspace_id,k.key_id ${projection}
        FROM key_context k
      `, values);
      // Keep permissions, published versions and the company's pin in one read snapshot.
      function fail(status:number, code:string) {
        reply.code(status);
        return {code};
      }
      const lookup = async (db: Pool | PoolClient) => {
        const context = (await resolve(db)).rows[0];
        if (!context) return fail(401,'INVALID_CREDENTIAL');
        const requestedWorkspace=(request.query as {workspaceId?:string}).workspaceId;
        if (requestedWorkspace !== undefined && (typeof requestedWorkspace!=='string'||requestedWorkspace.toLowerCase() !== context.workspace_id)) return fail(403,'WORKSPACE_MISMATCH');
        const catalogScope={company:context.company,workspace:context.workspace_id,keyId:context.key_id};
        if(catalogRead){
          const client=db as PoolClient; // Catalog operations use the read transaction below.
          if(operation==='summary'){
            const invalid=validateSummaryQuery(new URL(request.url,'http://localhost').searchParams);
            if(invalid){reply.code(400);return invalid;}
            return summarizeCatalog(client,catalogScope);
          }
          if(request.validationError)return fail(400,'INVALID_QUERY');
          const page=await searchCatalog(client,catalogScope,request.body as z.infer<typeof catalogSearchInput>);
          if('code' in page)reply.code(400);
          return page;
        }
        if (operation === 'schema') {
          if(context.schema_allowed == null) return fail(404,'TEMPLATE_NOT_FOUND');
          if(!context.schema_allowed) return fail(403,'TEMPLATE_SCHEMA_DENIED');
          const {templateId}=request.params as {templateId:string};
          const consumer=companyConsumer(context.company);
          const {versions,pinned}=await documentBaseline(db,templateId,consumer);
          const apiVersion=pinned ?? versions[0];
          if(apiVersion===undefined) return fail(409,'NO_PUBLISHED_VERSION');
          const {rows:[version]}=await db.query<{definition_json:TemplateDefinition}>(
            'SELECT tv_definition_json AS definition_json FROM template_versions WHERE tv_template_id=$1 AND tv_version=$2',[templateId,apiVersion]);
          return {templateId,apiVersion,...publicInputFields(version!.definition_json)};
        }
        if (operation === 'versions') {
          if (context.versions_allowed == null) return fail(404,'TEMPLATE_NOT_FOUND');
          if (!context.versions_allowed) return fail(403,'TEMPLATE_VERSIONS_DENIED');
          const {templateId} = request.params as {templateId:string};
          const {versions,pinned} = await documentBaseline(db,templateId,companyConsumer(context.company));
          const latestPublishedVersion = versions[0] ?? null;
          return {templateId,versions,latestPublishedVersion,pinnedVersion:pinned,apiVersion:pinned ?? latestPublishedVersion};
        }
        if (!context.detail) return fail(404,'TEMPLATE_NOT_FOUND');
        const {readable, ...document} = context.detail;
        if (!readable) return fail(403,'TEMPLATE_READ_DENIED');
        return document;
      };
      if(catalogRead){
        try{
          return await transaction(pool,async client=>{
            await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
            return lookup(client);
          });
        }catch(error){
          request.log.error({err:error},'Catalog read failed');
          return fail(503,'CATALOG_UNAVAILABLE');
        }
      }
      if (operation === 'versions' || operation === 'schema') return transaction(pool,async client=>{
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        return lookup(client);
      });
      return lookup(pool);
    };
  }
  app.post('/flowdoc/v1/templates/search',{
    schema:searchSchema,attachValidation:true,
    // Validate this route without coercing JSON types or dropping unknown fields.
    validatorCompiler:({httpPart})=>input=>{
      const result=(httpPart==='body'?catalogSearchInput:catalogSearchQuery).safeParse(input);
      return result.success?{value:result.data}:{error:result.error};
    }
  },handler('search'));
  app.get('/flowdoc/v1/template-catalog/summary', {schema: summarySchema, attachValidation: true}, handler('summary'));
  app.get('/flowdoc/v1/templates/:templateId', {schema: detailSchema, attachValidation: true}, handler('detail'));
  app.get('/flowdoc/v1/templates/:templateId/versions', {schema: versionsSchema, attachValidation:true}, handler('versions'));
  app.get('/flowdoc/v1/templates/:templateId/schema', {schema:schemaOperation, attachValidation:true}, handler('schema'));
}
