import type {PoolClient} from 'pg';
import {OperationError} from '../errors.js';
import {rowTreeEnabled} from './rowTree.js';

// Only databases explicitly set up with the isolated row installer have these
// relations. Ordinary deployments keep the original storage and read SQL.
export const splitRowsEnabled=()=>process.env.FLOWDOC_PERSONAL_SPLIT_ROWS==='1';

// Source row versions include same-revision repairs. This is a disposable
// same-cluster snapshot, never a portable digest or a replacement for validation.
const tree=rowTreeEnabled();
export const rowSource=`SELECT c.tc_revision AS revision,
  ${tree?"COALESCE(h.tree->>'token',r.frs_definition_fingerprint)":"r.frs_definition_fingerprint"} AS fingerprint,
  jsonb_build_array(t.xmin::text,t.ctid::text,a.xmin::text,a.ctid::text,
    c.xmin::text,c.ctid::text,r.xmin::text,r.ctid::text,
    (SELECT jsonb_agg(ROW(s.sec_id,s.xmin::text,s.ctid::text) ORDER BY s.sec_id)
       FROM sections s WHERE s.sec_template_id=t.tpl_id),
    (SELECT jsonb_agg(ROW(f.fm_id,f.xmin::text,f.ctid::text) ORDER BY f.fm_id)
       FROM formats f WHERE f.fm_template_id=t.tpl_id),
    (SELECT jsonb_agg(ROW(vs.vs_id,vs.xmin::text,vs.ctid::text) ORDER BY vs.vs_id)
       FROM variable_schemas vs WHERE vs.vs_template_id=t.tpl_id),
    (SELECT jsonb_agg(ROW(v.var_id,v.xmin::text,v.ctid::text) ORDER BY v.var_id)
       FROM variables v JOIN variable_schemas vs ON vs.vs_id=v.var_schema_id
       WHERE vs.vs_template_id=t.tpl_id)) AS stamp
  FROM templates t JOIN authoring_templates a ON a.at_template_id=t.tpl_id
  JOIN template_current c ON c.tc_template_id=t.tpl_id
  ${tree?'LEFT JOIN trial_row_heads h ON h.template=t.tpl_id AND h.ready':''}
  JOIN font_reference_sets r ON r.frs_template_id=t.tpl_id AND r.frs_owner_kind='draft_revision'
    AND r.frs_revision=${tree?"COALESCE((h.tree->>'base')::int,c.tc_revision)":"c.tc_revision"}
  WHERE t.tpl_id=$1 AND a.at_principal=$2 FOR UPDATE OF t`;


// Keep the section order and other roots in the skeleton. Read row parts in
// bounded ranges for full validation, export or Preview. Never aggregate the
// entire node dictionary as a single PostgreSQL JSONB intermediate.
export async function restoreRowSection(c:PoolClient,id:string,payload:any,total:number){
 const fragment=payload.source?.fragment;
 const ids=fragment?.nodes[fragment.rootIds[0]]?.rowIds;
 const broken=():never=>{throw new OperationError('STORAGE_FAILED','draft','Incomplete table rows');};
 if(!Array.isArray(ids)||ids.length!==total)broken();
 for(let first=0;first<total;first+=256){
  const end=Math.min(first+256,total);
  const {rows}=await c.query('SELECT pos,body FROM trial_row_parts WHERE template=$1 AND pos>=$2 AND pos<$3 ORDER BY pos',[id,first,end]);
  if(rows.length!==end-first)broken();
  for(const [i,{pos,body}] of rows.entries()){
   if(pos!==first+i||body.key!==ids[pos]||body.parts?.[0]?.id!==body.key)broken();
   for(const node of body.parts){
    if(!node.id||node.id==='__proto__'||Object.hasOwn(fragment.nodes,node.id))broken();
    fragment.nodes[node.id]=node;
   }
  }
 }
 return payload;
}

const stale=():never=>{throw new OperationError('STALE_CURRENT','draft','Reload the table before saving');};

export async function lockedTable(c:PoolClient,id:string,principal:string,revision:number,fingerprint:string){
 const current=(await c.query(rowSource,[id,principal])).rows[0];
 if(current?.revision!==revision||current.fingerprint!==fingerprint)stale();
 const {rows}=await c.query(`SELECT total,header${tree?",tree,xmin::text||':'||ctid::text AS generation":''} FROM trial_row_heads
   WHERE template=$1 AND ready AND stamp=$2 FOR UPDATE`,[id,JSON.stringify(current.stamp)]);
 if(rows[0]?.header.revision!==revision||rows[0].header.fingerprint!==fingerprint)stale();
 return {total:rows[0].total as number,header:rows[0].header,tree:rows[0].tree,generation:rows[0].generation as string|undefined};
}

export async function writeTableRows(c:PoolClient,id:string,def:any,positions:Set<number>,total:number,source?:number[]){
 const fragment=def.sections[0].source.fragment,nodes=fragment.nodes;
 const table=nodes[fragment.rootIds[0]];
 if(table.rowIds.length!==(source?.length??total)||!positions.size)stale();
 const changes=[...positions].map(pos=>{
  const key=table.rowIds[pos],row=nodes[key],parts=[row];
  for(const cell of row.cellIds){
   parts.push(nodes[cell],...nodes[cell].childIds.map((child:string)=>nodes[child]));
  }
  const target=source?source[pos]:pos;
  if(target===undefined||target<0||target>=total)stale();
  return {pos:target,body:{key,parts}};
 });
 const changed=await c.query(`UPDATE trial_row_parts p SET body=x.body
   FROM jsonb_to_recordset($2::jsonb) AS x(pos integer,body jsonb)
   WHERE p.template=$1 AND p.pos=x.pos AND p.body->>'key'=x.body->>'key'`,[id,JSON.stringify(changes)]);
 if(changed.rowCount!==positions.size)stale();
}

export async function advanceTable(c:PoolClient,id:string,principal:string,revision:number,fingerprint:string){
 const current=(await c.query(rowSource,[id,principal])).rows[0];
 if(current?.revision!==revision||current.fingerprint!==fingerprint)stale();
 const result=await c.query(`UPDATE trial_row_heads SET stamp=$2,
   header=header||jsonb_build_object('revision',$3::int,'fingerprint',$4::text)
   WHERE template=$1 AND ready`,[id,JSON.stringify(current.stamp),revision,fingerprint]);
 if(result.rowCount!==1)stale();
}
