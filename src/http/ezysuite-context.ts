import {createHash} from 'node:crypto';
import type {FastifyInstance, FastifyRequest, FastifyReply} from 'fastify';
import type {Pool} from 'pg';
import {z} from 'zod/v4';

import {transaction} from '../db/connection.js';
import {companyConsumer, documentBaseline} from '../templates/baseline.js';
import type {PoolClient} from 'pg';

import {publicInputFields} from '../templates/public-input-fields.js';
import type {TemplateDefinition} from '@flowdoc/core';

import type {DocumentJobRenderer} from '../jobs/render.js';
import {createPublishedPdfRenderer,type PublishedPdfDependencies} from './render-published-pdf.js';
import {withRequestSignal} from './request-signal.js';
import {catalogErrorResponse,catalogItemProperties,catalogQueryProperties,catalogSearchInput,catalogSearchQuery,
  apiScopeRows,listCatalog,readCatalogFilters,searchCatalog,summarizeCatalog,summaryResponse,usesPagedCatalog,
  validateSummaryQuery} from './ezysuite-catalog.js';

function errorResponse(description: string, code: string) {
  return {description, type: 'object', additionalProperties: false, required: ['code'],
    properties: {code: {type: 'string', enum: [code]}}};
}

const contextSchema = {
  operationId: 'getIntegrationContext',
  'x-overview': 'ใช้ตรวจสอบกุญแจและพื้นที่ทำงานเมื่อกำหนดค่าการเชื่อมต่อ',
  tags: ['สิทธิ์การเชื่อมต่อ'],
  summary: 'ตรวจสอบการเชื่อมต่อ API',
  description: 'ตรวจสอบกุญแจ API และคืนข้อมูลพื้นที่ทำงานของการเชื่อมต่อ การเรียกใช้โครงเอกสารแต่ละรายการมีการตรวจสิทธิ์เพิ่มเติม',
  querystring: {type:'object', properties:{workspaceId:{type:'string',format:'uuid',description:'รหัสพื้นที่ทำงานที่คาดไว้ เมื่อส่งมาต้องตรงกับพื้นที่ทำงานของกุญแจ API'}}},
  security: [{serviceToken: []}],
  response: {
    200: {description: 'ยืนยันการเชื่อมต่อสำเร็จ', type: 'object', additionalProperties: false,
      required: ['company', 'workspaceId', 'keyId'], properties: {workspaceId:{type:'string',format:'uuid'}, company: {type: 'string'},
        keyId: {type: 'string', format: 'uuid', description: 'รหัสรายการกุญแจ API ของการเชื่อมต่อ'}}},
    401: errorResponse('กุญแจ API ไม่ถูกต้องหรือถูกเพิกถอน', 'INVALID_CREDENTIAL'),
    403: errorResponse('พื้นที่ทำงานไม่ตรงกับกุญแจ API', 'WORKSPACE_MISMATCH')
  }
};

const catalogUnavailable=errorResponse('ไม่สามารถอ่านคลังโครงเอกสารได้','CATALOG_UNAVAILABLE');

const listSchema = {
  ...contextSchema,
  operationId: 'listTemplates',
  'x-overview': 'ใช้แสดงรายการโครงเอกสารตามสิทธิ์ของการเชื่อมต่อ แล้วนำ templateId ของโครงที่เลือกไปใช้ต่อ',
  tags: ['โครงเอกสาร'],
  summary: 'ดูรายการโครงเอกสาร',
  description: 'แสดงเฉพาะโครงในคลังที่การเชื่อมต่อมีสิทธิ์ดูรายการ ระบุ limit เพื่อค้นหา กรอง และอ่านทีละหน้า เมื่อเปลี่ยนตัวกรองให้เริ่มหน้าแรก ส่ง nextCursor เป็น cursor พร้อมตัวกรองเดิมเมื่อโหลดหน้าต่อไป โหมดแบ่งหน้าอ่านข้อมูลปัจจุบัน ให้เริ่มใหม่เมื่อรายการเปลี่ยนหรือ cursor หมดอายุ',
  querystring:{...contextSchema.querystring,properties:{...contextSchema.querystring.properties,...catalogQueryProperties}},
  response: {...contextSchema.response,400:catalogErrorResponse,503:catalogUnavailable, 200: {
    description: 'รายการโครงตามขอบเขตสิทธิ์ของการเชื่อมต่อ', type: 'object', required: ['items'],
    example: {items: [{
      templateId:'3918cf27-f39a-4988-94d8-813300214abe',docKey:'invoice-standard',name:'ใบแจ้งหนี้',
      canRead:true,canViewVersions:true,category:{id:'billing',name:'Billing'},
      status:'changed',updatedAt:'2026-11-29T08:31:00.000Z',apiVersion:1
    }],nextCursor:null},
    properties: {
      nextCursor:{type:'string',nullable:true,description:'มีเฉพาะโหมดแบ่งหน้า null หมายถึงครบแล้ว'},
      items: {type: 'array', items: {type: 'object',
        required: ['templateId','docKey','name','canRead','canViewVersions'],
        properties: {templateId: {type: 'string'}, docKey: {type: 'string'}, name: {type: 'string'},
          canRead: {type: 'boolean'}, canViewVersions: {type: 'boolean'},...catalogItemProperties}}}
    }
  }}
};

const {$schema:searchBodyDialect,...searchBodySchema}=z.toJSONSchema(catalogSearchInput,{target:'draft-7',io:'input'});
const searchSchema={
  ...contextSchema,operationId:'searchTemplates',tags:listSchema.tags,
  summary:'ค้นหาโครงเอกสาร',
  'x-overview':'ค้นหาโครงตามสิทธิ์ของการเชื่อมต่อและโหลดผลลัพธ์ทีละหน้า',
  description:'ค้นหาบางส่วนของชื่อหรือรหัสโครง กรองตามการมีรุ่นเผยแพร่ และเรียงจากโครงที่อัปเดตล่าสุด ส่ง cursor จาก nextCursor พร้อมตัวกรองและ limit เดิมเพื่ออ่านหน้าถัดไป',
  body:{...searchBodySchema,example:{q:'invoice',isPublished:true,limit:25}},
  response:{...contextSchema.response,400:catalogErrorResponse,503:catalogUnavailable,200:{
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
  ...contextSchema,operationId:'summarizeTemplateCatalog',tags:listSchema.tags,
  summary:'ดูภาพรวมคลังโครงเอกสาร',
  'x-overview':'ใช้แสดงจำนวนโครงเอกสารตามขอบเขตสิทธิ์ของการเชื่อมต่อ',
  description:'คืนจำนวนโครงทั้งหมด โครงที่มีรุ่นเผยแพร่ โครงที่ยังไม่มีรุ่นเผยแพร่ และโครงที่มีรุ่นเผยแพร่พร้อมสิทธิ์สั่งสร้าง PDF',
  response:{...contextSchema.response,400:catalogErrorResponse,503:catalogUnavailable,200:summaryResponse}
};

const detailSchema = {
  ...contextSchema,
  tags: listSchema.tags,
  operationId: 'getTemplate',
  'x-overview': 'ใช้ยืนยันว่าเลือกเอกสารถูกใบ และตรวจเลขแก้ไขของร่างเมื่อเปิดหน้ารายละเอียด',
  summary: 'ดูรายละเอียดโครงเอกสาร',
  description: 'นำ templateId จากรายการโครงมาแทน <templateId> ใน URL ต้องมีสิทธิ์เปิดอ่านใบนี้ คำตอบแสดงชื่อ รหัสโครง และเลขแก้ไขของร่างปัจจุบัน (0 เมื่อยังไม่มีร่าง)',
  params: {type: 'object', required: ['templateId'], properties: {templateId: {
    type: 'string', description: 'รหัสจาก items[].templateId ของ API ดูรายการโครงเอกสาร'}}},
  response: {...contextSchema.response,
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
  'x-overview': 'ใช้ก่อนเปลี่ยนการเชื่อมต่อหรือไล่สาเหตุที่ไฟล์ออกมาต่างจากรุ่นล่าสุด เพื่อดูว่าบริษัทกำลังออกเอกสารด้วยรุ่นใด',
  summary:'ดูรุ่นที่เผยแพร่',
  description:'ใช้ templateId จากรายการโครง ต้องมีสิทธิ์ดูรุ่นที่เผยแพร่ของใบนี้ versions เรียงจากใหม่ไปเก่า latestPublishedVersion คือรุ่นล่าสุด ส่วน apiVersion คือรุ่นที่ใช้เมื่อออกเอกสารโดยไม่ระบุรุ่น หากบริษัทปักรุ่นไว้จะใช้รุ่นนั้น มิฉะนั้นใช้รุ่นล่าสุด หากยังไม่เผยแพร่จะได้รายการว่างและเลขรุ่นเป็น null',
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
  description:'นำ templateId จากรายการโครงมาแทนใน URL ต้องมีสิทธิ์ดูรูปแบบข้อมูลรายใบ อ่าน key, type และ required เพื่อจัดข้อมูลลง data หรือ sections ตาม sectionKey แต่ละครั้งที่ส่ง section ให้กำหนด instanceKey ไม่ซ้ำและส่ง data ด้วย สำหรับ array ให้ใช้ items เป็นช่องของแต่ละแถว และ area ให้ส่งรายการ {format,data} ตาม formats ที่ระบุ',
  response:{...detailSchema.response,
    200:{description:'ช่องรับข้อมูลของรุ่นที่ใช้จริง แยกตามตำแหน่งในคำขอ',type:'object',
      required:['templateId','apiVersion','data','sections'],
      properties:{templateId:{type:'string'},apiVersion:{type:'integer'},data:inputFieldList,
        sections:{type:'array',items:{type:'object',required:['sectionKey','data'],properties:{
          sectionKey:{type:'string'},data:inputFieldList,header:inputFieldList,footer:inputFieldList}}}},
      example:{templateId:'3918cf27-f39a-4988-94d8-813300214abe',apiVersion:1,
        data:[{key:'customerName',type:'string',required:true}],sections:[{sectionKey:'main',data:[]}]}},
    403:{description:'ข้อมูลการเชื่อมต่อไม่ตรงกับกุญแจ API หรือขาดสิทธิ์ดูรูปแบบข้อมูลของโครง',type:'object',required:['code'],
      properties:{code:{type:'string',enum:['WORKSPACE_MISMATCH','TEMPLATE_SCHEMA_DENIED']}}},
    409:errorResponse('โครงที่อนุญาตยังไม่มีรุ่นเผยแพร่ให้ใช้', 'NO_PUBLISHED_VERSION')
  }
};

const renderSchema={
  ...detailSchema,operationId:'renderTemplatePdf', summary:'ออกเอกสาร PDF', tags:['ออกเอกสาร'],
  'x-overview':'ใช้เมื่อผู้ใช้ในระบบของคุณกดออกเอกสาร ส่งข้อมูลจริงของใบนั้น แล้วนำไฟล์ PDF ที่ได้รับไปแสดงหรือดาวน์โหลด',
  description:'ต้องมีสิทธิ์ออกเอกสารเฉพาะโครงนั้น ใช้รุ่นที่บริษัทเลือก หากไม่ได้ปักรุ่นจะใช้รุ่นเผยแพร่ล่าสุด ตรวจรุ่นที่ใช้จริงจาก X-FlowDoc-Version ส่ง JSON ที่มี data และ sections ของโครงและรุ่นนั้น หากมี Body จากหน้าเผยแพร่สำหรับ POST /documents ให้ใช้คู่มือของปลายทางนั้น เพราะใช้ form-data',
  body:{type:'object',required:['sections'],additionalProperties:false,properties:{
    data:{type:'object',additionalProperties:true},sections:{type:'array',minItems:1,items:{type:'object',additionalProperties:true}}}},
  response:{...detailSchema.response,
    200:{description:'ไฟล์ PDF พร้อมเลขรุ่นและคำเตือนจากการสร้างไฟล์',headers:{
      'X-FlowDoc-Version':{type:'integer',description:'รุ่นที่ใช้จริง'},
      'X-FlowDoc-Warnings':{type:'integer',minimum:0,example:1,description:'จำนวนคำเตือนทั้งหมดจากการสร้าง PDF ค่า 0 หมายถึงไม่มีคำเตือน'},
      'X-FlowDoc-Warning-Codes':{type:'string',maxLength:1024,example:'FORMAT_CONTENT_OMITTED',
        description:'รหัสคำเตือนแบบไม่ซ้ำ คั่นด้วยจุลภาค แสดงเมื่อมีคำเตือน เช่น FORMAT_CONTENT_OMITTED หมายถึงมีเนื้อหาที่จัดลงไฟล์ไม่ได้ และ OTHER_WARNING หมายถึงยังมีคำเตือนที่ไม่ได้แจกแจงรหัส'}},
      content:{'application/pdf':{schema:{type:'string',format:'binary'}}}},
    403:{description:'พื้นที่ทำงานไม่ตรงกับกุญแจ API หรือขาดสิทธิ์ออกเอกสารจากโครง',type:'object',required:['code'],properties:{code:{type:'string',enum:['WORKSPACE_MISMATCH','TEMPLATE_RENDER_DENIED']}}},
    409:errorResponse('ยังไม่มีรุ่นเผยแพร่','NO_PUBLISHED_VERSION'),
    422:{description:'ข้อมูลไม่ตรงกับโครง หรือมีภาพที่ต้องอัปโหลด',type:'object',required:['code'],properties:{code:{type:'string',enum:['INVALID_DOCUMENT_DATA','IMAGE_UPLOAD_REQUIRED']}}},
    429:errorResponse('กำลังออกเอกสารเต็มจำนวนที่รองรับ','RENDER_BUSY'),503:errorResponse('ไม่สามารถสร้าง PDF ได้','RENDER_UNAVAILABLE')}
};

function pdfWarningCodes(warnings:readonly {code:string}[]):string {
  // Leave room for the catch-all while keeping even maximum-length codes below 1 KiB.
  const codes=new Set<string>();
  let other=false;
  for(const {code} of warnings){
    if(codes.has(code))continue;
    if(codes.size<15&&/^[A-Z][A-Z0-9_]{0,63}$/.test(code))codes.add(code);
    else other=true;
  }
  if(other)codes.add('OTHER_WARNING');
  return [...codes].sort().join(',');
}

const scopedDocuments = `FROM (${apiScopeRows('k.company','k.workspace_id','k.key_id')}) granted
  JOIN templates t ON t.tpl_id=granted.id`;

// The grant and its current per-document bindings must be read in the same snapshot.
const listProjection = `, ARRAY(
  SELECT json_build_object('templateId',t.tpl_id,'docKey',t.tpl_doc_key,'name',t.tpl_name,
    'canRead',bool_or(granted.action='read'), 'canViewVersions',bool_or(granted.action='versions'))
  ${scopedDocuments}
  GROUP BY t.tpl_id,t.tpl_doc_key,t.tpl_name HAVING bool_or(granted.action='list')
  ORDER BY t.tpl_name,t.tpl_id
) AS items`;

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

export function registerEzySuiteContext(app: FastifyInstance, pool: Pool, pdf?:DocumentJobRenderer|PublishedPdfDependencies) {
  const renderPublishedPdf=createPublishedPdfRenderer(pdf);
  let activeRenders=0;
  function handler(operation: 'context' | 'list' | 'search' | 'summary' | 'detail' | 'versions' | 'schema' | 'render') {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
      const headers = request.raw.headersDistinct;
      const auth = headers.authorization;
      const token = auth?.length === 1 && /^Bearer ([A-Za-z0-9_-]{32,200})$/i.exec(auth[0] ?? '');
      if (!token) return reply.code(401).send({code: 'INVALID_CREDENTIAL'});
      const digest = createHash('sha256').update(token[1]!).digest('hex');

      const query=new URL(request.url,'http://localhost').searchParams;
      const paged=operation==='list'&&usesPagedCatalog(query);
      const catalogRead=operation==='summary'||operation==='search'||paged;
      // Resolve the key and its current allowlist in the same database snapshot.
      const values = [digest];
      if (operation==='detail'||operation==='versions'||operation==='schema'||operation==='render') values.push((request.params as {templateId:string}).templateId);
      const projection = paged?'':{context: '', summary:'', search:'',list: listProjection, detail: detailProjection, versions: versionsProjection, schema:schemaProjection,render:`, (SELECT bool_or(granted.action='render') ${scopedDocuments} WHERE t.tpl_id=$2 AND granted.action IN ('list','read','versions','schema','render')) AS render_allowed`}[operation];
      const resolve = (db: Pool | PoolClient) => db.query<{company: string; workspace_id:string; display_name:string; key_id:string; render_allowed?: boolean | null; schema_allowed?: boolean | null; versions_allowed?: boolean | null; items?: unknown[]; detail?: {readable:boolean; templateId:string; docKey:string; name:string; draftRevision:number}}>(`
        WITH key_context AS (
          SELECT w.ws_legacy_workspace_key AS company,k.wak_workspace_id AS workspace_id,
            w.ws_display_name AS display_name,k.wak_id AS key_id
          FROM workspace_api_keys k JOIN workspaces w ON w.ws_id=k.wak_workspace_id
          WHERE k.wak_digest=$1 AND k.wak_revoked_at IS NULL AND w.ws_kind='company'
        )
        SELECT k.company,k.workspace_id,k.display_name,k.key_id ${projection}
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
            const invalid=validateSummaryQuery(query);
            if(invalid){reply.code(400);return invalid;}
            return summarizeCatalog(client,catalogScope);
          }
          if(operation==='search'){
            if(request.validationError)return fail(400,'INVALID_QUERY');
            const page=await searchCatalog(client,catalogScope,request.body as z.infer<typeof catalogSearchInput>);
            if('code' in page)reply.code(400);
            return page;
          }
          const catalogRequest=readCatalogFilters(query);
          if('code' in catalogRequest){reply.code(400);return catalogRequest;}
          const page=await listCatalog(client,catalogScope,catalogRequest);
          if('code' in page)reply.code(400);
          return page;
        }
        if(operation==='render'){
          if(context.render_allowed==null)return fail(404,'TEMPLATE_NOT_FOUND');
          if(!context.render_allowed)return fail(403,'TEMPLATE_RENDER_DENIED');
          if(request.validationError)return fail(422,'INVALID_DOCUMENT_DATA');
          const {templateId}=request.params as {templateId:string};
          const {versions,pinned}=await documentBaseline(db,templateId,companyConsumer(context.company));
          const version=pinned??versions[0];
          if(!version)return fail(409,'NO_PUBLISHED_VERSION');
          const {rows:[doc]}=await db.query<{doc_key:string}>('SELECT tpl_doc_key AS doc_key FROM templates WHERE tpl_id=$1',[templateId]);
          return {renderTarget:{docKey:doc!.doc_key,version}};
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
        if (operation === 'detail') {
          if (!context.detail) return fail(404,'TEMPLATE_NOT_FOUND');
          const {readable, ...document} = context.detail;
          if (!readable) return fail(403,'TEMPLATE_READ_DENIED');
          return document;
        }
        return operation === 'list' ? {items: context.items} : {company: context.display_name, workspaceId:context.workspace_id, keyId: context.key_id};
      };
      if(operation==='render'){
        const grant=await transaction(pool,async client=>{
          await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
          return lookup(client);
        });
        if(!('renderTarget' in grant) || !grant.renderTarget)return grant;
        if(activeRenders>=2)return fail(429,'RENDER_BUSY');
        activeRenders++;
        try{
          const {docKey,version}=grant.renderTarget;
          const result=await withRequestSignal(request,reply,signal=>
            renderPublishedPdf(pool,docKey,version,request.body as Record<string,unknown>,signal));
          if(!result.bytes)return fail(result.status,result.error);
          reply.header('X-FlowDoc-Warnings',result.warnings.length);
          if(result.warnings.length)reply.header('X-FlowDoc-Warning-Codes',pdfWarningCodes(result.warnings));
          return reply.type('application/pdf').header('X-FlowDoc-Version',version)
            .header('Content-Disposition','attachment; filename="document.pdf"').send(result.bytes);
        }catch{
          return fail(503,'RENDER_UNAVAILABLE');
        }finally{activeRenders--;}
      }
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
  app.get('/flowdoc/v1/context', {schema: contextSchema, attachValidation: true}, handler('context'));
  app.get('/flowdoc/v1/templates', {schema: listSchema, attachValidation: true}, handler('list'));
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
  app.post('/flowdoc/v1/templates/:templateId/render',{schema:renderSchema,attachValidation:true},handler('render'));
}
