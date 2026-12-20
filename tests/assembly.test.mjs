import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validateTemplate} from '@flowdoc/core';
import {decompose,assemble,assembleFreshDraft,checkRecord} from '../dist/templates/assembly.js';
const original=JSON.parse(readFileSync('examples/srs-template.json','utf8'));
it('round trips the Core envelope with scoped stable IDs and item children',()=>{
 const r=decompose(original,randomUUID);expect(assemble(r,1)).toEqual(original);
 expect(r.schemas).toHaveLength(4);expect(r.variables.some(v=>v.parentId)).toBe(true);
 expect(validateTemplate(assemble(r,1)).value.fingerprint).toBe(validateTemplate(original).value.fingerprint);
 const v=r.variables[0],id=v.id;v.key='renamed';expect(v.id).toBe(id);expect(assemble(r,1).globalSchema.fields.renamed).toBeDefined();
});
it('rejects duplicate root keys, cross-schema parents and cycles',()=>{
 const r=decompose(original,randomUUID);r.variables.push({...r.variables[0],id:randomUUID()});expect(()=>checkRecord(r)).toThrow();
 const s=decompose(original,randomUUID);s.variables[0].parentId=s.variables[0].id;expect(()=>checkRecord(s)).toThrow();
 const t=decompose(original,randomUUID);t.variables[0].parentId=t.variables.find(v=>v.schemaId!==t.variables[0].schemaId).id;expect(()=>checkRecord(t)).toThrow();
});
it('binds versioned examples to the newly published number without mutating current',()=>{
 const t=structuredClone(original);t.examples=[{name:'normal',request:JSON.parse(readFileSync('examples/srs-request.json','utf8'))}];
 const r=decompose(t,randomUUID),v=assemble(r,2);expect(v.examples[0].request.version).toBe(2);expect(r.payload.examples[0].request.version).toBe(1);expect(validateTemplate(v).ok).toBe(true);
});

it.each(['srs','cell-repeat','contents-sections'])('consumes fresh %s section graphs without changing the draft',name=>{
 const template=JSON.parse(readFileSync('examples/'+name+'-template.json','utf8'));
 const record=decompose(template,randomUUID);
 const before=structuredClone(record);
 const detached=assemble(record,1);
 const fresh=assembleFreshDraft(record);
 expect(fresh).toEqual(detached);
 expect(record).toEqual(before);
 const expected=validateTemplate(detached);
 expect(expected.ok).toBe(true);
 expect(validateTemplate(fresh).value.fingerprint).toEqual(expected.value.fingerprint);
 for(const row of record.sections){
  const section=fresh.sections.find(s=>s.id===row.sourceDefinitionId);
  expect(section.source.fragment.nodes).toBe(row.payload.source.fragment.nodes);
  expect(detached.sections.find(s=>s.id===section.id).source.fragment.nodes).not.toBe(section.source.fragment.nodes);
  if(row.payload.header)expect(section.header).not.toBe(row.payload.header);
 }
});
it('keeps band schemas and examples isolated and rejects malformed fresh records',()=>{
 const template=JSON.parse(readFileSync('examples/contents-sections-template.json','utf8'));
 template.sections[0].footer=structuredClone(template.sections[0].header);
 template.examples=[{name:'sample',request:{version:9}}];
 const record=decompose(template,randomUUID);
 const draft=assembleFreshDraft(record);
 expect(draft.examples[0].request.version).toBe(1);
 expect(record.payload.examples[0].request.version).toBe(9);
 expect(draft.sections[0].footer.inputSchema).toEqual(template.sections[0].footer.inputSchema);
 expect(record.sections[0].payload.footer).not.toHaveProperty('inputSchema');
 record.schemas=record.schemas.filter(s=>s.scope!=='footer');
 expect(()=>assembleFreshDraft(record)).toThrow();
});
