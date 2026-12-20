import {transaction} from '../../dist/db/connection.js';
import {createAuthoring} from '../../dist/authoring/service.js';
import {openingWindow} from './personal-draft-open.mjs';
import {isDeepStrictEqual} from 'node:util';
import {lockedTable,restoreRowSection,rowSource as source,splitRowsEnabled} from '../../dist/templates/rowDraft.js';
import {prepareRowChecks,rowChecksEnabled} from '../../dist/templates/rowCheck.js';
import {prepareRowTree,previewPrefix,rowTreeEnabled,resumeRowsEnabled,reuseRowsEnabled} from '../../dist/templates/rowTree.js';

// Install only in the isolated benchmark database. Split mode uses logged
// rows, since they own the document content instead of a disposable copy.
export async function installRowTrial(pool){
  if(splitRowsEnabled())return transaction(pool,c=>c.query(`
    CREATE TABLE trial_row_heads (
      template text PRIMARY KEY, stamp jsonb NOT NULL, header jsonb NOT NULL,
      total integer NOT NULL, section_id uuid NOT NULL UNIQUE, ready boolean NOT NULL DEFAULT false,
      FOREIGN KEY(section_id,template) REFERENCES sections(sec_id,sec_template_id) ON DELETE CASCADE
    );
    CREATE TABLE trial_row_parts (
      template text REFERENCES trial_row_heads(template) ON DELETE CASCADE,
      pos integer NOT NULL, body jsonb NOT NULL, PRIMARY KEY(template,pos)
    );
    ${rowTreeEnabled()?`
      ALTER TABLE trial_row_heads ADD COLUMN tree jsonb;
      CREATE TABLE trial_row_branches (
        template text REFERENCES trial_row_heads(template) ON DELETE CASCADE,
        level integer NOT NULL, slot integer NOT NULL, hashes bytea NOT NULL,
        PRIMARY KEY(template,level,slot)
      );
    `:rowChecksEnabled()?`
      CREATE UNLOGGED TABLE trial_row_checks (
        template text REFERENCES trial_row_heads(template) ON DELETE CASCADE,
        seq integer NOT NULL, first_id text, bytes bytea NOT NULL,
        targets bytea NOT NULL, revision integer, PRIMARY KEY(template,seq)
      );
    `:''}
    CREATE FUNCTION trial_invalidate_rows() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        UPDATE trial_row_heads SET stamp='{}'::jsonb WHERE template=OLD.template AND ready AND stamp<>'{}'::jsonb;
      END IF;
      IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.template<>NEW.template) THEN
        UPDATE trial_row_heads SET stamp='{}'::jsonb WHERE template=NEW.template AND ready AND stamp<>'{}'::jsonb;
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER trial_invalidate AFTER INSERT OR UPDATE OR DELETE ON trial_row_parts
      FOR EACH ROW EXECUTE FUNCTION trial_invalidate_rows();
    CREATE FUNCTION trial_materialized_section() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.sec_payload IS DISTINCT FROM OLD.sec_payload AND
          EXISTS (SELECT 1 FROM trial_row_heads WHERE section_id=OLD.sec_id AND ready) THEN
        IF EXISTS (SELECT 1 FROM trial_row_parts p WHERE p.template=OLD.sec_template_id
          AND NOT COALESCE((NEW.sec_payload#>'{source,fragment,nodes}') ? (p.body->>'key'),false)) THEN
          RAISE EXCEPTION 'Incomplete materialized Section';
        END IF;
        DELETE FROM trial_row_heads WHERE section_id=OLD.sec_id;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trial_materialize BEFORE UPDATE OF sec_payload ON sections
      FOR EACH ROW EXECUTE FUNCTION trial_materialized_section();
  `));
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
    const split=splitRowsEnabled();
    let stored;
    if(split){
      // Never discard the active rows to rebuild an existing split draft.
      if((await c.query('SELECT 1 FROM trial_row_heads WHERE template=$1',[id])).rowCount)return false;
      stored=(await c.query('SELECT sec_id,sec_payload FROM sections WHERE sec_template_id=$1 AND sec_source_definition_id=$2 FOR UPDATE',
        [id,section.id])).rows[0];
      if(!stored)return false;
      await c.query('INSERT INTO trial_row_heads(template,stamp,header,total,section_id) VALUES ($1,$2,$3,$4,$5)',
        [id,JSON.stringify(latest.stamp),draft,total,stored.sec_id]);
    }else{
      await c.query('DELETE FROM trial_row_heads WHERE template=$1',[id]);
      await c.query('INSERT INTO trial_row_heads VALUES ($1,$2,$3,$4)',[id,JSON.stringify(latest.stamp),draft,total]);
    }
    const shell=stored&&structuredClone(stored.sec_payload);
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
        if(shell)for(const node of parts)delete shell.source.fragment.nodes[node.id];
        return {key,parts};
      });
      await c.query(`INSERT INTO trial_row_parts(template,pos,body)
        SELECT $1,$2::int+ord-1,body FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS p(body,ord)`,
        [id,start,JSON.stringify(batch)]);
    }
    if(stored){
      await c.query('UPDATE sections SET sec_payload=$2 WHERE sec_id=$1',[stored.sec_id,shell]);
      const {stamp}=(await c.query(source,[id,principal])).rows[0];
      await c.query('UPDATE trial_row_heads SET ready=true,header=$2,stamp=$3 WHERE template=$1',[id,draft,JSON.stringify(stamp)]);
      const check=await c.query('SELECT sec_payload FROM sections WHERE sec_id=$1',[stored.sec_id]);
      const restored=await restoreRowSection(c,id,check.rows[0].sec_payload,total);
      if(!isDeepStrictEqual(restored,stored.sec_payload))throw Error('Section round-trip failed');
      if(rowTreeEnabled())await prepareRowTree(c,original);
      else await prepareRowChecks(c,original.definition,original.fingerprint,original.revision);
    }else await c.query('UPDATE trial_row_heads SET header=$2 WHERE template=$1',[id,draft]);
    return true;
  });
}

export const rangeQuery=`SELECT pos,body FROM trial_row_parts
  WHERE template=$1 AND pos>=$2 AND pos<$3 ORDER BY pos`;

export async function readPreviewPrefix(pool,principal,id,revision,token,pair=false){
  if(!rowTreeEnabled())return;
  const {prefixFonts,previewSource}=await import('./company-preview.mjs');
  return transaction(pool,async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const locked=await lockedTable(c,id,principal,revision,token);
    const cache=reuseRowsEnabled()&&locked.tree?.resumable&&locked.generation?previewSource(pool):undefined;
    const rows=cache&&pair?64:48;
    const definition=await previewPrefix(c,id,locked,0,rows,cache?{cache,principal}:undefined);
    if(!definition)return;
    const fonts=await prefixFonts(c,id,definition,locked.tree);
    if(!fonts)return;
    const draft={templateId:id,revision,fingerprint:token,readOnly:true,definition};
    return {...fonts,draft,start:0,rows,total:locked.total,...(resumeRowsEnabled()&&locked.tree.resumable?{resume:true}:{})};
  });
}

export async function readRowTrial(pool,principal,id,start,count,revision,fingerprint,sharedText=false){
  if(!Number.isSafeInteger(start)||start<0||start>2147483583||!Number.isInteger(count)||count<1||count>64)return;
  return transaction(pool,async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const current=(await c.query(source,[id,principal])).rows[0];
    if(!current||((start||revision)&&!matches(current,{revision,fingerprint})))return;
    const withFonts=sharedText&&!start&&!revision&&rowTreeEnabled()&&resumeRowsEnabled()&&reuseRowsEnabled();
    const record=(await c.query(`SELECT header,total${withFonts?',tree':''} FROM trial_row_heads WHERE template=$1 AND stamp=$2`,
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
    const slice={draft,total:record.total,rows:rows.length,start};
    // Use the same immutable references as Preview, in the authorized
    // snapshot. Never infer asset identity from a display family name.
    if(withFonts&&record.tree?.resumable&&record.tree.token===draft.fingerprint){
      try{
        const {prefixFonts}=await import('./company-preview.mjs');
        const fonts=await prefixFonts(c,id,draft.definition,record.tree);
        if(fonts?.workerFonts.length===1)slice.textBinding=fonts;
      }catch{
        // An unavailable font must not block opening a plain row slice.
      }
    }
    return slice;
  });
}
