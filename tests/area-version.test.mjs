import {createHash} from 'node:crypto';
import {readdirSync} from 'node:fs';
import {validateTemplate} from '@flowdoc/core';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {isolatedDatabase} from './isolatedDatabase.mjs';
import {migrate} from '../dist/db/migrate.js';
import {importCurrent,loadCurrent,saveCurrent} from '../dist/templates/current.js';
import {publishCurrent} from '../dist/templates/publish.js';
import {loadTemplate} from '../dist/templates/registry.js';
const db=isolatedDatabase(),ok=r=>{expect(r.ok,JSON.stringify(r)).toBe(true);return r.value;};
beforeAll(async()=>{await db.setup();ok(await migrate(db.pool));});afterAll(()=>db.close());
const fixture=key=>{const t=JSON.parse(readFileSync('examples/area-template.json','utf8'));t.docKey=t.templateId=key;return t;};
it('clones ownership and preserves published versions after current deletion',async()=>{
 const t=fixture('area-version');const current=ok(await importCurrent(db.pool,JSON.stringify(t)));const v1=ok(await publishCurrent(db.pool,{templateId:t.templateId,requestId:'one'}));const old=ok(await loadTemplate(db.pool,t.docKey,v1.version));
 let r=ok(await loadCurrent(db.pool,t.templateId));const owner=r.variables.find(v=>v.typeId===110006),sectionId=r.schemas.find(s=>s.id===owner.schemaId).sectionId;expect(sectionId).toBeTruthy();owner.key='renamed';r=ok(await saveCurrent(db.pool,r,r.revision));const v2=ok(await publishCurrent(db.pool,{templateId:t.templateId,requestId:'two'}));expect(v2.version).toBe(2);expect(ok(await publishCurrent(db.pool,{templateId:t.templateId,requestId:'two'}))).toMatchObject({version:2,created:false});
 const rows=await db.pool.query("SELECT f.id,f.owner_area_variable_version_id,v.source_variable_id,s.template_version_id FROM (SELECT fmv_id AS id,fmv_template_version_id AS template_version_id,fmv_source_format_id AS source_format_id,fmv_key AS key,fmv_position AS position,fmv_payload AS payload,fmv_created_at AS created_at,fmv_owner_area_variable_version_id AS owner_area_variable_version_id,fmv_source_definition_id AS source_definition_id,fmv_section_version_id AS section_version_id FROM format_versions) f JOIN (SELECT vv_id AS id,vv_schema_version_id AS schema_version_id,vv_source_variable_id AS source_variable_id,vv_parent_version_id AS parent_version_id,vv_key AS key,vv_type_id AS type_id,vv_position AS position,vv_payload AS payload,vv_created_at AS created_at FROM variable_versions) v ON v.id=f.owner_area_variable_version_id JOIN (SELECT vsv_id AS id,vsv_template_version_id AS template_version_id,vsv_source_schema_id AS source_schema_id,vsv_format_version_id AS format_version_id,vsv_created_at AS created_at,vsv_scope AS scope,vsv_section_version_id AS section_version_id FROM variable_schema_versions) s ON s.id=v.schema_version_id WHERE f.template_version_id=$1 AND v.source_variable_id=$2",[v2.versionId,owner.id]);expect(rows.rows).toHaveLength(2);expect(rows.rows.every(x=>x.template_version_id===v2.versionId&&x.source_variable_id===owner.id&&x.owner_area_variable_version_id!==owner.id)).toBe(true);
 r.variables=r.variables.filter(v=>v.id!==owner.id);const saved=ok(await saveCurrent(db.pool,r,r.revision));expect(saved.formats.some(f=>f.ownerAreaVariableId===owner.id)).toBe(false);expect(saved.sections.find(s=>s.id===sectionId).payload.source.fragment.nodes.placement).toBeUndefined();ok(await publishCurrent(db.pool,{templateId:t.templateId,requestId:'three'}));expect(ok(await loadTemplate(db.pool,t.docKey,1)).template).toEqual(old.template);expect(current.formats.some(f=>f.ownerAreaVariableId)).toBe(true);
});
it('rejects wrong-template owner at SQL boundary and last-subformat removal at publication',async()=>{
 const a=ok(await importCurrent(db.pool,JSON.stringify(fixture('area-a')))),b=ok(await importCurrent(db.pool,JSON.stringify(fixture('area-b'))));const f=a.formats.find(f=>f.ownerAreaVariableId),owner=b.variables.find(v=>v.typeId===110006);await expect(db.pool.query("UPDATE formats SET fm_owner_area_variable_id=$1 WHERE fm_id=$2",[owner.id,f.id])).rejects.toThrow();
 const c=ok(await loadCurrent(db.pool,'area-a')),removed=new Set(c.formats.filter(f=>f.ownerAreaVariableId).map(f=>f.id)),schemas=new Set(c.schemas.filter(s=>removed.has(s.formatId)).map(s=>s.id));c.formats=c.formats.filter(f=>!removed.has(f.id));c.schemas=c.schemas.filter(s=>!schemas.has(s.id));c.variables=c.variables.filter(v=>!schemas.has(v.schemaId));expect((await saveCurrent(db.pool,c,c.revision)).ok).toBe(false);
});

it('rejects unsupported prior schema backfill atomically without rewriting the published definition',async()=>{
 const legacy=isolatedDatabase();await legacy.setup();try{
 await legacy.pool.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
 for(const name of readdirSync('migrations').filter(n=>/^00[1-8]_/.test(n)).sort()){const sql=readFileSync('migrations/'+name,'utf8');await legacy.pool.query(sql);await legacy.pool.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[name,createHash('sha256').update(sql).digest('hex')]);}
 const t=JSON.parse(readFileSync('tests/fixtures/model4-template.json','utf8')),valid={fingerprint:'a'.repeat(64)};await legacy.pool.query('INSERT INTO templates(id,doc_key,name) VALUES($1,$2,$3)',[t.templateId,t.docKey,t.name]);
 const id=(await legacy.pool.query('INSERT INTO template_versions(id,template_id,version,definition_json,fingerprint) VALUES(uuidv7(),$1,1,$2,$3) RETURNING id',[t.templateId,JSON.stringify(t),valid.fingerprint])).rows[0].id;
 const r=await migrate(legacy.pool);expect(r).toMatchObject({ok:false,issues:[{code:'LEGACY_MODEL_DATA',path:'migration'}]});expect((await legacy.pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n).toBe(8);expect((await legacy.pool.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='formats' AND column_name='owner_area_variable_id'")).rows[0].n).toBe(0);const after=(await legacy.pool.query('SELECT definition_json,fingerprint FROM template_versions WHERE id=$1',[id])).rows[0];expect(after).toEqual({definition_json:t,fingerprint:valid.fingerprint});expect((await legacy.pool.query('SELECT count(*)::int AS n FROM template_snapshots')).rows[0].n).toBe(0);

 }finally{await legacy.close();}
});
