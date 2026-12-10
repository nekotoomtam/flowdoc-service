import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {PoolClient} from 'pg';
import {companyConsumer} from '../templates/baseline.js';

const summaries=['statusCounts','categoryCounts'] as const;
const statuses=['published','changed','needsFix','draft','unknown'] as const;
const sorts=['updatedAt:desc','name:asc'] as const;
const listFields=['q','categoryId','status','sort','limit','cursor'];
const categoryPattern='^[a-z0-9][a-z0-9_-]{0,63}$';
const categoryIdPattern=new RegExp(categoryPattern);
const cursorLifetime=10*60*1000;
const cursorSecret=process.env.FLOWDOC_CATALOG_CURSOR_SECRET;
if(cursorSecret!==undefined&&Buffer.byteLength(cursorSecret)<32)throw Error('Catalog cursor secret must have at least 32 bytes');
const cursorKey=cursorSecret??randomBytes(32);

type SummaryGroup=(typeof summaries)[number];
type CatalogStatus=(typeof statuses)[number];
type CatalogSort=(typeof sorts)[number];
type Scope={company:string;workspace:string;tag:string;credentialDigest:string;managedKeyId:string|null};
type CatalogFilters={q:string;categoryId:string;status:CatalogStatus|'';sort:CatalogSort;limit:number};
type CursorPosition={key:string;id:string;expires:number};
type CatalogRow={
  templateId:string;docKey:string;name:string;canRead:boolean;canViewVersions:boolean;status:CatalogStatus;
  category:{id:string;name:string}|null;updatedAt:string;apiVersion:number|null;
};

const companyScopeJoins=`FROM perm_tags p
  JOIN scope_bindings b ON (b.sb_company,b.sb_issuer,b.sb_tag)=(p.pt_provider,p.pt_provider,p.pt_tag)
  JOIN scope_actions a ON a.sa_action=b.sb_action
  JOIN perm_tag_actions granted ON (granted.pta_provider,granted.pta_tag,granted.pta_action)=(p.pt_provider,p.pt_tag,a.sa_legacy_action)
  JOIN scope_allowed_docs d ON (d.sad_id,d.sad_company)=(b.sb_scope_id,b.sb_company)
  JOIN perm_owners o ON (o.po_customer,o.po_template_id)=(d.sad_company,d.sad_template_id) AND o.po_trashed_at IS NULL
  JOIN templates t ON t.tpl_id=o.po_template_id`;

// A workspace-issued tag belongs to one key and is never a member tag.
export function apiScopeRows(company:string,tag:string,workspace:string,managedKeyId:string){
  return `SELECT t.tpl_id AS id,b.sb_action AS action
    ${companyScopeJoins}
    WHERE ${managedKeyId}::uuid IS NULL AND (p.pt_provider,p.pt_public_id)=(${company},${tag})
      AND t.tpl_workspace_id=${workspace}
      AND (NOT o.po_api_regrant_required OR EXISTS (
        SELECT FROM scope_documents picked
        WHERE picked.sd_scope_id=b.sb_scope_id AND picked.sd_company=d.sad_company
          AND picked.sd_template_id=t.tpl_id
      ))
    UNION ALL
    SELECT t.tpl_id,g.wakg_action
    FROM workspace_api_key_grants g
    JOIN templates t ON t.tpl_id=g.wakg_template_id
    JOIN perm_owners o ON o.po_template_id=t.tpl_id
    WHERE g.wakg_key_id=${managedKeyId} AND ${tag}::uuid IS NOT NULL
      AND t.tpl_workspace_id=${workspace} AND o.po_customer=${company} AND o.po_trashed_at IS NULL`;
}

function catalogQuery(status:boolean,version:boolean,managedKeyParam:string){
  return `WITH visible AS (
    SELECT id,bool_or(action IN ('read','edit')) AS can_read,bool_or(action='versions') AS can_view_versions
    FROM (${apiScopeRows('$1','$2','$3',managedKeyParam)}) granted
    GROUP BY id HAVING bool_or(action='list')
  ), catalog AS (
    SELECT t.tpl_id AS "templateId",t.tpl_doc_key AS "docKey",t.tpl_name AS name,
      v.can_read AS "canRead",v.can_view_versions AS "canViewVersions",
      t.tpl_updated_at AS updated_at,cat.tcc_id AS category_id,cat.tcc_name AS category_name
      ${status?`, CASE
        WHEN c.tc_catalog_checked_revision=c.tc_revision AND c.tc_catalog_check='blocked' THEN 'needsFix'
        WHEN latest.tv_version IS NULL THEN 'draft'
        WHEN c.tc_revision IS NULL THEN 'published'
        WHEN latest.tv_source_draft_revision IS NULL OR latest.tv_source_draft_revision>c.tc_revision THEN 'unknown'
        WHEN latest.tv_source_draft_revision=c.tc_revision THEN 'published'
        ELSE 'changed'
      END AS status`:''}
      ${version?', CASE WHEN v.can_view_versions THEN COALESCE(pin.db_version,latest.tv_version) END AS "apiVersion"':''}
    FROM visible v JOIN templates t ON t.tpl_id=v.id
    LEFT JOIN template_catalog_categories cat ON (cat.tcc_workspace_id,cat.tcc_id)=(t.tpl_workspace_id,t.tpl_catalog_category_id)
    ${status?`LEFT JOIN template_current c ON c.tc_template_id=t.tpl_id
    LEFT JOIN LATERAL (
      SELECT tv_version,tv_source_draft_revision FROM template_versions
      WHERE tv_template_id=t.tpl_id ORDER BY tv_version DESC LIMIT 1
    ) latest ON true`:''}
    ${version?`LEFT JOIN document_baselines pin ON pin.db_template_id=t.tpl_id
      AND pin.db_owner_key=$4 AND pin.db_principal_id='document-api' AND v.can_view_versions`:''}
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
export const catalogItemProperties={
  category:{type:'object',nullable:true,required:['id','name'],properties:{id:{type:'string'},name:{type:'string'}}},
  status:{type:'string',enum:statuses},
  updatedAt:{type:'string',format:'date-time'},
  apiVersion:{type:'integer',nullable:true,minimum:1,description:'คืนเมื่อการเชื่อมต่อมีสิทธิ์ดูรุ่น'}
};
export const summaryQueryProperties={
  include:{type:'string',description:'ชุดสรุปคั่นด้วยจุลภาค statusCounts และ categoryCounts'}
};
export const catalogErrorResponse={
  description:'พารามิเตอร์ ตัวชี้หน้าถัดไป หรือรหัสแท็กสิทธิ์ API ไม่ถูกต้อง',
  type:'object',required:['code'],additionalProperties:false,
  properties:{code:{type:'string',enum:['INVALID_QUERY','INVALID_CURSOR','INVALID_TAG_HEADER']},fields:{type:'array',items:{type:'string'}}}
};
const countSchema={type:'integer',minimum:0};
const countKeys=['total',...statuses];
export const summaryResponse={
  description:'ชุดสรุปที่ขอ นับทุกโครงที่การเชื่อมต่อมีสิทธิ์ดูรายการ',
    example:{asOf:'2026-11-30T09:00:00.000Z',
      statusCounts:{total:8,published:4,changed:1,needsFix:1,draft:2,unknown:0},
      categoryCounts:[{categoryId:'billing',name:'Billing',count:5},{categoryId:null,name:null,count:3}]},
  type:'object',required:['asOf'],additionalProperties:false,properties:{
    asOf:{type:'string',format:'date-time'},
    statusCounts:{type:'object',required:countKeys,properties:Object.fromEntries(countKeys.map(key=>[key,countSchema]))},
    categoryCounts:{type:'array',items:{type:'object',required:['categoryId','name','count'],properties:{
      categoryId:{type:'string',nullable:true},name:{type:'string',nullable:true},count:countSchema}}}
  }
};

type CatalogError={code:'INVALID_QUERY'|'INVALID_CURSOR';fields?:string[]};
export function usesPagedCatalog(query:URLSearchParams){
  return listFields.some(field=>query.has(field));
}

function invalidQueryFields(query:URLSearchParams,allowed:string[]){
  return [...new Set(query.keys())].filter(field=>!allowed.includes(field)||query.getAll(field).length!==1);
}

export function readSummaryQuery(query:URLSearchParams):SummaryGroup[]|CatalogError{
  const invalid=invalidQueryFields(query,['workspaceId','include']);
  const requested=query.get('include')?.split(',').map(group=>group.trim())??[];
  if(!requested.length||requested.some(group=>!summaries.includes(group as SummaryGroup)))invalid.push('include');
  return invalid.length?{code:'INVALID_QUERY',fields:[...new Set(invalid)]}:[...new Set(requested)] as SummaryGroup[];
}

export function readCatalogFilters(query:URLSearchParams):{filters:CatalogFilters;cursor:string|null}|CatalogError{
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
  return createHmac('sha256',cursorKey).update(JSON.stringify([scope.workspace,scope.tag,scope.credentialDigest,filters,encoded])).digest();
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

const summaryExpressions:Record<SummaryGroup,string>={
  statusCounts:`(SELECT json_build_object('total',count(*),
    ${statuses.map(status=>`'${status}',count(*) FILTER (WHERE status='${status}')`).join(',')}) FROM catalog) AS "statusCounts"`,
  categoryCounts:`(SELECT COALESCE(json_agg(json_build_object('categoryId',category_id,'name',category_name,'count',total)
      ORDER BY category_name NULLS LAST,category_id),'[]'::json)
    FROM (SELECT category_id,category_name,count(*) AS total FROM catalog GROUP BY category_id,category_name) categories) AS "categoryCounts"`
};

export async function summarizeCatalog(db:PoolClient,scope:Scope,groups:SummaryGroup[]){
  return (await db.query(`${catalogQuery(groups.includes('statusCounts'),false,'$4')}
    SELECT transaction_timestamp() AS "asOf",${groups.map(group=>summaryExpressions[group]).join(',')}`,
    [scope.company,scope.tag,scope.workspace,scope.managedKeyId])).rows[0];
}

export async function listCatalog(db:PoolClient,scope:Scope,request:{filters:CatalogFilters;cursor:string|null}){
  const {filters,cursor}=request;
  const position=cursor===null?null:readCursor(cursor,scope,filters);
  if(cursor&&!position)return {code:'INVALID_CURSOR' as const};

  // These SQL fragments are tied to the validated sort enum. Values stay parameters.
  const order=filters.sort==='name:asc'
    ? {seek:'(name COLLATE "C","templateId" COLLATE "C") > ($8::text COLLATE "C",$9::text COLLATE "C")',
       sql:'name COLLATE "C","templateId" COLLATE "C"'}
    : {seek:'(updated_at,"templateId" COLLATE "C") < ($8::timestamptz,$9::text COLLATE "C")',
       sql:'updated_at DESC,"templateId" COLLATE "C" DESC'};
  const result=await db.query<CatalogRow>(`${catalogQuery(true,true,'$11')}
    SELECT "templateId","docKey",name,"canRead","canViewVersions",status,"apiVersion",
      CASE WHEN category_id IS NOT NULL THEN json_build_object('id',category_id,'name',category_name) END AS category,
      to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
    FROM catalog
    WHERE ($5::text='' OR strpos(lower(normalize(name)),lower($5))>0 OR strpos(lower(normalize("docKey")),lower($5))>0)
      AND ($6::text='' OR COALESCE(category_id,'unassigned')=$6)
      AND ($7::text='' OR status=$7)
      AND ($8::text IS NULL OR ${order.seek})
    ORDER BY ${order.sql}
    LIMIT $10`,[scope.company,scope.tag,scope.workspace,companyConsumer(scope.company).ownerKey,
    filters.q,filters.categoryId,filters.status,position?.key??null,position?.id??null,filters.limit+1,scope.managedKeyId]);
  const shown=result.rows.slice(0,filters.limit);
  const last=shown.at(-1);
  let nextCursor=null;
  if(last&&result.rows.length>shown.length){
    const key=filters.sort==='name:asc'?last.name:last.updatedAt;
    const encoded=Buffer.from(JSON.stringify({key,id:last.templateId,expires:Date.now()+cursorLifetime})).toString('base64url');
    nextCursor=encoded+'.'+cursorSignature(encoded,scope,filters).toString('base64url');
  }
  return {items:shown.map(row=>{
    if(row.canViewVersions)return row;
    const {apiVersion,...visible}=row;
    return visible;
  }),nextCursor};
}
