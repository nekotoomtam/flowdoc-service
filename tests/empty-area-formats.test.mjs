import {beforeAll,afterAll,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validateTemplate} from '@flowdoc/core';
import {decompose,assemble,checkRecord} from '../dist/templates/assembly.js';
import {registerTemplate,loadTemplate} from '../dist/templates/registry.js';
import {migrate} from '../dist/db/migrate.js';
import {isolatedDatabase} from './isolatedDatabase.mjs';
const ok=r=>{expect(r.ok,JSON.stringify(r)).toBe(true);return r.value;};
function definition(model,present=true){
 const t=JSON.parse(readFileSync('examples/area-document-template.json','utf8'));t.templateId=t.docKey='empty-formats-'+model;t.nodeModelVersion=model;t.examples=[];t.globalSchema={type:'object',fields:{}};t.areaFormats={};t.defaultFileName='Empty format report';
 const s={id:'10000000-0000-4000-8000-000000000011',sectionKey:'empty',label:'Report',nameBase:'Report',inputSchema:{type:'object',fields:{}},source:{kind:'authored',repeats:[],fragment:{rootIds:['text'],nodes:{text:{id:'text',type:'text-block',role:{role:'paragraph'},props:{textStyleId:'body'},children:[{id:'leaf',type:'text',text:'No Area needed'}]}}}}};t.sections=[s];if(!present)delete t.areaFormats;return ok(validateTemplate(t));
}
for(const model of [20])for(const present of [false,true])it('preserves model'+model+' empty-format presence='+present+' and its exact fingerprint',()=>{
 const valid=definition(model,present),record=decompose(valid.definition,randomUUID),result=ok(validateTemplate(assemble(record,valid.definition.version)));
 expect(Object.hasOwn(result.definition,'areaFormats')).toBe(present);expect(result.definition).toEqual(valid.definition);expect(result.fingerprint).toBe(valid.fingerprint);expect(record.formats).toHaveLength(0);
});
it('does not permit unowned nonempty Area definitions in the root payload',()=>{
 const r=decompose(definition(20).definition,randomUUID);r.payload.areaFormats={injected:{key:'bad'}};expect(()=>checkRecord(r)).toThrow();
});
const db=isolatedDatabase();beforeAll(async()=>{await db.setup();ok(await migrate(db.pool));});afterAll(()=>db.close());
it.each([20])('registers and reloads model%d empty areaFormats without changing immutable JSON',async model=>{
 const valid=definition(model),registered=ok(await registerTemplate(db.pool,JSON.stringify(valid.definition))),loaded=ok(await loadTemplate(db.pool,valid.definition.docKey,valid.definition.version));
 expect(loaded.template.definition).toEqual(valid.definition);expect(loaded.template.fingerprint).toBe(valid.fingerprint);
 const stored=(await db.pool.query('SELECT tv_definition_json AS definition_json,tv_fingerprint AS fingerprint FROM template_versions WHERE tv_id=$1',[registered.versionId])).rows[0];expect(stored).toEqual({definition_json:valid.definition,fingerprint:valid.fingerprint});
 expect((await db.pool.query("SELECT count(*) FROM (SELECT fmv_id AS id,fmv_template_version_id AS template_version_id,fmv_source_format_id AS source_format_id,fmv_key AS key,fmv_position AS position,fmv_payload AS payload,fmv_created_at AS created_at,fmv_owner_area_variable_version_id AS owner_area_variable_version_id,fmv_source_definition_id AS source_definition_id,fmv_section_version_id AS section_version_id FROM format_versions) AS format_versions WHERE template_version_id=$1",[registered.versionId])).rows[0].count).toBe('0');
});
