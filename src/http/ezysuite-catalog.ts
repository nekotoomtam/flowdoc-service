import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod/v4';
import {companyConsumer} from '../templates/baseline.js';

const statuses=['published','changed','needsFix','draft','unknown'] as const;
const sorts=['updatedAt:desc','name:asc'] as const;
const listFields=['q','categoryId','status','sort','limit','cursor'];
const categoryPattern='^[a-z0-9][a-z0-9_-]{0,63}$';
const categoryIdPattern=new RegExp(categoryPattern);
const cursorLifetime=10*60*1000;
const cursorSecret=process.env.FLOWDOC_CATALOG_CURSOR_SECRET;
if(cursorSecret!==undefined&&Buffer.byteLength(cursorSecret)<32)throw Error('Catalog cursor secret must have at least 32 bytes');
const cursorKey=cursorSecret??randomBytes(32);

type CatalogStatus=(typeof statuses)[number];
type CatalogSort=(typeof sorts)[number];
type Scope={company:string;workspace:string;keyId:string};
type CatalogFilters={q:string;categoryId:string;status:CatalogStatus|'';sort:CatalogSort;limit:number;isPublished?:boolean|null};
type CatalogRequest={filters:CatalogFilters;cursor:string|null};
type CursorPosition={key:string;id:string;expires:number};
type CatalogRow={
  templateId:string;docKey:string;name:string;canRead:boolean;canViewVersions:boolean;status:CatalogStatus;
  category:{id:string;name:string}|null;updatedAt:string;apiVersion:number|null;isPublished:boolean;
};
type SummaryCounts={total:number;published:number;unpublished:number;withRenderAccess:number};

export function apiScopeRows(company:string,workspace:string,keyId:string){
  return `SELECT t.tpl_id AS id,g.wakg_action AS action
    FROM workspace_api_key_grants g
    JOIN templates t ON t.tpl_id=g.wakg_template_id
    JOIN perm_owners o ON o.po_template_id=t.tpl_id
    WHERE g.wakg_key_id=${keyId}
      AND t.tpl_workspace_id=${workspace} AND o.po_customer=${company} AND o.po_trashed_at IS NULL`;
}

function visibleTemplates(keyParam:string){
  return `SELECT id,bool_or(action='read') AS can_read,
      bool_or(action='versions') AS can_view_versions,bool_or(action='render') AS can_render
    FROM (${apiScopeRows('$1','$2',keyParam)}) granted
    GROUP BY id HAVING bool_or(action='list')`;
}

function catalogQuery(){
  return `WITH visible AS (${visibleTemplates('$10')}), catalog AS (
    SELECT t.tpl_id AS "templateId",t.tpl_doc_key AS "docKey",t.tpl_name AS name,
      v.can_read AS "canRead",v.can_view_versions AS "canViewVersions",
      t.tpl_updated_at AS updated_at,cat.tcc_id AS category_id,cat.tcc_name AS category_name,
      (latest.tv_version IS NOT NULL) AS "isPublished",
      CASE
        WHEN c.tc_catalog_checked_revision=c.tc_revision AND c.tc_catalog_check='blocked' THEN 'needsFix'
        WHEN latest.tv_version IS NULL THEN 'draft'
        WHEN c.tc_revision IS NULL THEN 'published'
        WHEN latest.tv_source_draft_revision IS NULL OR latest.tv_source_draft_revision>c.tc_revision THEN 'unknown'
        WHEN latest.tv_source_draft_revision=c.tc_revision THEN 'published'
        ELSE 'changed'
      END AS status,
      CASE WHEN v.can_view_versions THEN COALESCE(pin.db_version,latest.tv_version) END AS "apiVersion"
    FROM visible v JOIN templates t ON t.tpl_id=v.id
    LEFT JOIN template_catalog_categories cat ON (cat.tcc_workspace_id,cat.tcc_id)=(t.tpl_workspace_id,t.tpl_catalog_category_id)
    LEFT JOIN template_current c ON c.tc_template_id=t.tpl_id
    LEFT JOIN LATERAL (
      SELECT tv_version,tv_source_draft_revision FROM template_versions
      WHERE tv_template_id=t.tpl_id ORDER BY tv_version DESC LIMIT 1
    ) latest ON true
    LEFT JOIN document_baselines pin ON pin.db_template_id=t.tpl_id
      AND pin.db_owner_key=$3 AND pin.db_principal_id='document-api' AND v.can_view_versions
  )`;
}

export const catalogQueryProperties={
  q:{type:'string',maxLength:128,description:'ค้นหาชื่อหรือรหัสโครง'},
  categoryId:{type:'string',pattern:categoryPattern,description:'รหัสหมวด หรือ unassigned สำหรับโครงที่ยังไม่มีหมวด'},
  status:{type:'string',enum:statuses},
  sort:{type:'string',enum:sorts,description:'ค่าเริ่มต้น updatedAt:desc ในโหมดแบ่งหน้า'},
  limit:{type:'integer',minimum:1,maximum:100,description:'ระบุเพื่อเปิดโหมดแบ่งหน้า'},
  cursor:{type:'string',maxLength:4096,description:'ค่าจาก nextCursor ส่งพร้อมตัวกรองและ limit เดิม'}
};
export const catalogSearchInput=z.strictObject({
  q:z.string().max(128).regex(/^[^\x00]*$/u).optional().describe('ค้นหาชื่อหรือรหัสโครง'),
  isPublished:z.boolean().optional().describe('กรองตามการมีรุ่นเผยแพร่'),
  limit:z.number().int().min(1).max(100).default(25).describe('จำนวนรายการต่อหน้า ค่าเริ่มต้น 25'),
  cursor:z.string().min(1).max(4096).optional().describe('ค่าจาก nextCursor ส่งพร้อมตัวกรองและ limit เดิม'),
});
export const catalogSearchQuery=z.strictObject({workspaceId:z.string().optional()});
export const catalogItemProperties={
  category:{type:'object',nullable:true,required:['id','name'],properties:{id:{type:'string'},name:{type:'string'}}},
  status:{type:'string',enum:statuses},
  updatedAt:{type:'string',format:'date-time'},
  apiVersion:{type:'integer',nullable:true,minimum:1,description:'คืนเมื่อการเชื่อมต่อมีสิทธิ์ดูรุ่น'}
};
export const catalogErrorResponse={
  description:'พารามิเตอร์หรือตัวชี้หน้าถัดไปไม่ถูกต้อง',
  type:'object',required:['code'],additionalProperties:false,
  properties:{code:{type:'string',enum:['INVALID_QUERY','INVALID_CURSOR']},fields:{type:'array',items:{type:'string'}}}
};
export const summaryResponse={
  description:'จำนวนโครงเอกสารตามขอบเขตสิทธิ์ดูรายการของการเชื่อมต่อ',
  example:{total:12,published:10,unpublished:2,withRenderAccess:5},
  type:'object',required:['total','published','unpublished','withRenderAccess'],additionalProperties:false,properties:{
    total:{type:'integer',minimum:0,description:'จำนวนโครงที่มีสิทธิ์ดูรายการ'},
    published:{type:'integer',minimum:0,description:'จำนวนโครงที่มีรุ่นเผยแพร่แล้ว'},
    unpublished:{type:'integer',minimum:0,description:'จำนวนโครงที่ยังไม่มีรุ่นเผยแพร่'},
    withRenderAccess:{type:'integer',minimum:0,description:'จำนวนโครงที่มีรุ่นเผยแพร่และมีสิทธิ์สั่งสร้าง PDF'}
  }
};

type CatalogError={code:'INVALID_QUERY'|'INVALID_CURSOR';fields?:string[]};
export function usesPagedCatalog(query:URLSearchParams){
  return listFields.some(field=>query.has(field));
}

function invalidQueryFields(query:URLSearchParams,allowed:string[]){
  return [...new Set(query.keys())].filter(field=>!allowed.includes(field)||query.getAll(field).length!==1);
}

export function validateSummaryQuery(query:URLSearchParams):CatalogError|undefined{
  const fields=invalidQueryFields(query,['workspaceId']);
  if(fields.length)return {code:'INVALID_QUERY',fields};
}

export function readCatalogFilters(query:URLSearchParams):CatalogRequest|CatalogError{
  const invalid=invalidQueryFields(query,['workspaceId',...listFields]);
  const q=(query.get('q')??'').trim().normalize();
  const categoryId=query.get('categoryId')??'';
  const status=query.get('status')??'';
  const sort=query.get('sort')??'updatedAt:desc';
  const rawLimit=query.get('limit')??'';
  const cursor=query.get('cursor');
  if(q.length>128||q.includes('\0'))invalid.push('q');
  if(query.has('categoryId')&&!categoryIdPattern.test(categoryId))invalid.push('categoryId');
  if(query.has('status')&&!statuses.includes(status as CatalogStatus))invalid.push('status');
  if(!sorts.includes(sort as CatalogSort))invalid.push('sort');
  if(!/^(?:[1-9][0-9]?|100)$/.test(rawLimit))invalid.push('limit');
  if(invalid.length)return {code:'INVALID_QUERY',fields:[...new Set(invalid)]};
  if(cursor!==null&&(!cursor||cursor.length>4096))return {code:'INVALID_CURSOR'};
  return {filters:{q,categoryId,status:status as CatalogStatus|'',sort:sort as CatalogSort,limit:Number(rawLimit)},cursor};
}

function cursorSignature(encoded:string,scope:Scope,filters:CatalogFilters){
  return createHmac('sha256',cursorKey).update(JSON.stringify([scope.workspace,scope.keyId,filters,encoded])).digest();
}

function readCursor(cursor:string,scope:Scope,filters:CatalogFilters):CursorPosition|null{
  if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor))return null;
  const [encoded,signature]=cursor.split('.') as [string,string];
  const actual=Buffer.from(signature,'base64url');
  const expected=cursorSignature(encoded,scope,filters);
  if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return null;
  try{
    const value=JSON.parse(Buffer.from(encoded,'base64url').toString()) as CursorPosition;
    return Number.isSafeInteger(value.expires)&&value.expires>Date.now()&&typeof value.id==='string'
      &&typeof value.key==='string'?value:null;
  }catch{return null;}
}

export async function summarizeCatalog(db:PoolClient,scope:Scope){
  const {rows}=await db.query<{counts:SummaryCounts}>(`WITH visible AS (${visibleTemplates('$3')}), publication AS (
    SELECT can_render,EXISTS (SELECT FROM template_versions WHERE tv_template_id=visible.id) AS published
    FROM visible
  )
  SELECT json_build_object(
    'total',count(*),
    'published',count(*) FILTER (WHERE published),
    'unpublished',count(*) FILTER (WHERE NOT published),
    'withRenderAccess',count(*) FILTER (WHERE published AND can_render)
  ) AS counts FROM publication`,[scope.company,scope.workspace,scope.keyId]);
  return rows[0]!.counts;
}

async function catalogPage(db:PoolClient,scope:Scope,request:CatalogRequest){
  const {filters,cursor}=request;
  const position=cursor===null?null:readCursor(cursor,scope,filters);
  if(cursor&&!position)return {code:'INVALID_CURSOR' as const};

  // These SQL fragments are tied to the validated sort enum. Values stay parameters.
  const order=filters.sort==='name:asc'
    ? {seek:'(name COLLATE "C","templateId" COLLATE "C") > ($7::text COLLATE "C",$8::text COLLATE "C")',
       sql:'name COLLATE "C","templateId" COLLATE "C"'}
    : {seek:'(updated_at,"templateId" COLLATE "C") < ($7::timestamptz,$8::text COLLATE "C")',
       sql:'updated_at DESC,"templateId" COLLATE "C" DESC'};
  const result=await db.query<CatalogRow>(`${catalogQuery()}
    SELECT "templateId","docKey",name,"canRead","canViewVersions",status,"apiVersion","isPublished",
      CASE WHEN category_id IS NOT NULL THEN json_build_object('id',category_id,'name',category_name) END AS category,
      to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
    FROM catalog
    WHERE ($4::text='' OR strpos(lower(normalize(name)),lower($4))>0 OR strpos(lower(normalize("docKey")),lower($4))>0)
      AND ($5::text='' OR COALESCE(category_id,'unassigned')=$5)
      AND ($6::text='' OR status=$6)
      AND ($7::text IS NULL OR ${order.seek})
      AND ($11::boolean IS NULL OR "isPublished"=$11)
    ORDER BY ${order.sql}
    LIMIT $9`,[scope.company,scope.workspace,companyConsumer(scope.company).ownerKey,
    filters.q,filters.categoryId,filters.status,position?.key??null,position?.id??null,filters.limit+1,scope.keyId,filters.isPublished??null]);
  const shown=result.rows.slice(0,filters.limit);
  const last=shown.at(-1);
  let nextCursor=null;
  if(last&&result.rows.length>shown.length){
    const key=filters.sort==='name:asc'?last.name:last.updatedAt;
    const encoded=Buffer.from(JSON.stringify({key,id:last.templateId,expires:Date.now()+cursorLifetime})).toString('base64url');
    nextCursor=encoded+'.'+cursorSignature(encoded,scope,filters).toString('base64url');
  }
  return {rows:shown,nextCursor};
}

export async function listCatalog(db:PoolClient,scope:Scope,request:CatalogRequest){
  const page=await catalogPage(db,scope,request);
  if('code' in page)return page;
  return {items:page.rows.map(({isPublished,...item})=>{
    if(item.canViewVersions)return item;
    const {apiVersion,...visible}=item;
    return visible;
  }),nextCursor:page.nextCursor};
}

export async function searchCatalog(db:PoolClient,scope:Scope,input:z.infer<typeof catalogSearchInput>){
  const page=await catalogPage(db,scope,{
    filters:{q:input.q?.trim().normalize()??'',categoryId:'',status:'',sort:'updatedAt:desc',
      limit:input.limit,isPublished:input.isPublished??null},
    cursor:input.cursor??null
  });
  if('code' in page)return page;
  return {
    items:page.rows.map(({templateId,docKey,name,isPublished})=>({templateId,docKey,name,isPublished})),
    nextCursor:page.nextCursor
  };
}
