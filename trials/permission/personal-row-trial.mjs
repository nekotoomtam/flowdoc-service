import {transaction} from '../../dist/db/connection.js';
import {createAuthoring} from '../../dist/authoring/service.js';
import {openingWindow} from './personal-draft-open.mjs';

// Opt-in, disposable read model. Only the isolated trial installer runs DDL.
// The authoritative document and the normal save transaction are unchanged.
export async function installRowTrial(pool){
  await transaction(pool,c=>c.query(`
    CREATE UNLOGGED TABLE trial_row_heads (
      template text PRIMARY KEY REFERENCES templates(tpl_id) ON DELETE CASCADE,
      stamp jsonb NOT NULL, header jsonb NOT NULL, total integer NOT NULL
    );
    CREATE UNLOGGED TABLE trial_row_parts (
      template text REFERENCES trial_row_heads(template) ON DELETE CASCADE,
      pos integer NOT NULL, body jsonb NOT NULL, PRIMARY KEY(template,pos)
    )`));
}

// Source row versions include same-revision repairs. This is a disposable
// same-cluster snapshot, never a portable digest or a replacement for validation.
const source=`SELECT c.tc_revision AS revision,r.frs_definition_fingerprint AS fingerprint,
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
  JOIN font_reference_sets r ON r.frs_template_id=t.tpl_id AND r.frs_owner_kind='draft_revision'
    AND r.frs_revision=c.tc_revision
  WHERE t.tpl_id=$1 AND a.at_principal=$2 FOR UPDATE OF t`;

function matches(row,draft){
  return row&&row.revision===draft.revision&&row.fingerprint===draft.fingerprint;
}

// Build explicitly outside the measured opening path. Compare source versions
// on both sides of the ordinary authenticated, validated read.
export async function prepareRowTrial(pool,principal,id){
  const before=(await pool.query(source,[id,principal])).rows[0];
  if(!before)return false;
  const service=createAuthoring(pool,principal,{imagesEnabled:false,maxOutstanding:1});
  const result=await service.get(id);
  if(!result.ok||!matches(before,result.value)||result.value.fontReadiness?.status!=='ready')return false;
  const original=result.value;
  const seed=openingWindow(original,1);
  if(!seed)return false;
  const {draft,total}=seed;
  const def=draft.definition,section=def.sections[0],fragment=section.source.fragment;
  const table=fragment.nodes[fragment.rootIds[0]];
  const rows=original.definition.sections[0].source.fragment.nodes[table.id].rowIds;
  const header={...table,rowIds:[]};
  fragment.nodes={[table.id]:header};
  return transaction(pool,async c=>{
    const latest=(await c.query(source,[id,principal])).rows[0];
    if(!matches(latest,original)||JSON.stringify(before.stamp)!==JSON.stringify(latest.stamp))return false;
    await c.query('DELETE FROM trial_row_heads WHERE template=$1',[id]);
    await c.query('INSERT INTO trial_row_heads VALUES ($1,$2,$3,$4)',[id,JSON.stringify(latest.stamp),draft,total]);
    for(let start=0;start<total;start+=64){
      const page=openingWindow(original,Math.min(64,total-start),start);
      if(!page){
        await c.query('DELETE FROM trial_row_heads WHERE template=$1',[id]);
        return false;
      }
      const current=page.draft.definition;
      for(const [to,from] of [[def.styles,current.styles],[def.globalSchema.fields,current.globalSchema.fields],
        [section.inputSchema.fields,current.sections[0].inputSchema.fields]])Object.assign(to,from);
      const nodes=current.sections[0].source.fragment.nodes;
      const batch=rows.slice(start,start+64).map(key=>{
        const row=nodes[key],parts=[row];
        for(const cell of row.cellIds){
          parts.push(nodes[cell],...nodes[cell].childIds.map(child=>nodes[child]));
        }
        return {key,parts};
      });
      await c.query(`INSERT INTO trial_row_parts(template,pos,body)
        SELECT $1,$2::int+ord-1,body FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS p(body,ord)`,
        [id,start,JSON.stringify(batch)]);
    }
    await c.query('UPDATE trial_row_heads SET header=$2 WHERE template=$1',[id,draft]);
    return true;
  });
}

export const rangeQuery=`SELECT pos,body FROM trial_row_parts
  WHERE template=$1 AND pos>=$2 AND pos<$3 ORDER BY pos`;

export async function readRowTrial(pool,principal,id,start,count,revision,fingerprint){
  if(!Number.isSafeInteger(start)||start<0||start>2147483583||!Number.isInteger(count)||count<1||count>64)return;
  return transaction(pool,async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const current=(await c.query(source,[id,principal])).rows[0];
    if(!current||((start||revision)&&!matches(current,{revision,fingerprint})))return;
    const record=(await c.query('SELECT header,total FROM trial_row_heads WHERE template=$1 AND stamp=$2',
      [id,JSON.stringify(current.stamp)])).rows[0];
    if(!record||!matches(current,record.header)||start>=record.total)return;
    const draft=record.header,fragment=draft.definition.sections[0].source.fragment;
    const table=fragment.nodes[fragment.rootIds[0]];
    const end=Math.min(start+count,record.total);
    const {rows}=await c.query(rangeQuery,[id,start,end]);
    if(rows.length!==end-start)return;
    for(const [i,{pos,body}] of rows.entries()){
      if(pos!==start+i||body.key!==body.parts[0].id)return;
      table.rowIds.push(body.key);
      for(const node of body.parts)fragment.nodes[node.id]=node;
    }
    return {draft,total:record.total,rows:rows.length,start};
  });
}
