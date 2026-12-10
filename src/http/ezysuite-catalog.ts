import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod/v4';
const cursorLifetime=10*60*1000;
const cursorSecret=process.env.FLOWDOC_CATALOG_CURSOR_SECRET;
if(cursorSecret!==undefined&&Buffer.byteLength(cursorSecret)<32)throw Error('Catalog cursor secret must have at least 32 bytes');
const cursorKey=cursorSecret??randomBytes(32);

type Scope={company:string;workspace:string;keyId:string};
type SearchFilters={q:string;limit:number;isPublished:boolean|null};
type CursorPosition={key:string;id:string;expires:number};
type CatalogRow={templateId:string;docKey:string;name:string;isPublished:boolean;updatedAt:string};
type SummaryCounts={total:number;published:number;unpublished:number;withRenderAccess:number};

export function apiScopeRows(company:string,workspace:string,keyId:string){
  return `SELECT t.tpl_id AS id,g.wakg_action AS action
    FROM workspace_api_key_grants g
    JOIN templates t ON t.tpl_id=g.wakg_template_id
    JOIN perm_owners o ON o.po_template_id=t.tpl_id
    WHERE g.wakg_key_id=${keyId}
      AND t.tpl_workspace_id=${workspace} AND o.po_customer=${company} AND o.po_trashed_at IS NULL`;
}

function visibleTemplates(){
  return `SELECT id,bool_or(action='render') AS can_render
    FROM (${apiScopeRows('$1','$2','$3')}) granted
    GROUP BY id HAVING bool_or(action='list')`;
}

export const catalogSearchInput=z.strictObject({
  q:z.string().max(128).regex(/^[^\x00]*$/u).optional().describe('ค้นหาชื่อหรือรหัสโครง'),
  isPublished:z.boolean().optional().describe('กรองตามการมีรุ่นเผยแพร่'),
  limit:z.number().int().min(1).max(100).default(25).describe('จำนวนรายการต่อหน้า ค่าเริ่มต้น 25'),
  cursor:z.string().min(1).max(4096).optional().describe('ค่าจาก nextCursor ส่งพร้อมตัวกรองและ limit เดิม'),
});
export const catalogSearchQuery=z.strictObject({workspaceId:z.string().optional()});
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

export function validateSummaryQuery(query:URLSearchParams){
  const fields=[...new Set(query.keys())].filter(field=>field!=='workspaceId'||query.getAll(field).length!==1);
  if(fields.length)return {code:'INVALID_QUERY' as const,fields};
}

function cursorSignature(encoded:string,scope:Scope,{q,limit,isPublished}:SearchFilters){
  // Preserve the signature of POST cursors issued before the GET route was retired.
  const boundFilters={q,categoryId:'',status:'',sort:'updatedAt:desc',limit,isPublished};
  return createHmac('sha256',cursorKey).update(JSON.stringify([scope.workspace,scope.keyId,boundFilters,encoded])).digest();
}

function readCursor(cursor:string,scope:Scope,filters:SearchFilters):CursorPosition|null{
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
  const {rows}=await db.query<{counts:SummaryCounts}>(`WITH visible AS (${visibleTemplates()}), publication AS (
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

export async function searchCatalog(db:PoolClient,scope:Scope,input:z.infer<typeof catalogSearchInput>){
  const filters={q:input.q?.trim().normalize()??'',limit:input.limit,isPublished:input.isPublished??null};
  const position=input.cursor===undefined?null:readCursor(input.cursor,scope,filters);
  if(input.cursor&&!position)return {code:'INVALID_CURSOR' as const};
  const result=await db.query<CatalogRow>(`WITH visible AS (${visibleTemplates()}), catalog AS (
    SELECT t.tpl_id AS "templateId",t.tpl_doc_key AS "docKey",t.tpl_name AS name,t.tpl_updated_at AS updated_at,
      EXISTS (SELECT FROM template_versions WHERE tv_template_id=t.tpl_id) AS "isPublished"
    FROM visible JOIN templates t ON t.tpl_id=visible.id
  )
    SELECT "templateId","docKey",name,"isPublished",
      to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
    FROM catalog
    WHERE ($4::text='' OR strpos(lower(normalize(name)),lower($4))>0 OR strpos(lower(normalize("docKey")),lower($4))>0)
      AND ($5::boolean IS NULL OR "isPublished"=$5)
      AND ($6::timestamptz IS NULL OR (updated_at,"templateId" COLLATE "C") < ($6::timestamptz,$7::text COLLATE "C"))
    ORDER BY updated_at DESC,"templateId" COLLATE "C" DESC
    LIMIT $8`,[scope.company,scope.workspace,scope.keyId,filters.q,filters.isPublished,
    position?.key??null,position?.id??null,filters.limit+1]);
  const shown=result.rows.slice(0,filters.limit);
  const last=shown.at(-1);
  let nextCursor=null;
  if(last&&result.rows.length>shown.length){
    const encoded=Buffer.from(JSON.stringify({key:last.updatedAt,id:last.templateId,expires:Date.now()+cursorLifetime})).toString('base64url');
    nextCursor=encoded+'.'+cursorSignature(encoded,scope,filters).toString('base64url');
  }
  return {
    items:shown.map(({templateId,docKey,name,isPublished})=>({templateId,docKey,name,isPublished})),
    nextCursor
  };
}
