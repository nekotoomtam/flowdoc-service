import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createAuthoring} from '../dist/authoring/service.js';
import {SavedPreview} from '../dist/authoring/savedPreview.js';
import {OperationError} from '../dist/errors.js';

const mock=vi.hoisted(()=>({
 validate:vi.fn(),read:vi.fn(),refs:vi.fn(),fonts:vi.fn(),preview:vi.fn()
}));
vi.mock('@flowdoc/core',async load=>({...await load(),validateTemplate:mock.validate}));

vi.mock('../dist/templates/assembly.js',()=>({checkRecord:vi.fn(),assembleFreshDraft:record=>({...record.payload,sections:record.sections.map(s=>s.id?{...s.payload,id:s.id,sectionKey:s.key,inputSchema:{}}:s.payload)})}));
vi.mock('../dist/fonts/retention.js',()=>({readReferences:mock.refs}));
vi.mock('../dist/fonts/readiness.js',()=>({checkFontReadiness:mock.fonts}));
vi.mock('../dist/authoring/previewFingerprint.js',()=>({previewFingerprint:mock.preview}));

const id='test-draft';
let pool,access,api,definition,revision,commitFails,position,unparsed,wireRows;
const make=(db=pool,user='alice')=>createAuthoring(db,user,{maxOutstanding:1,imagesEnabled:false},access);
const open=async(service=api,key=id)=>{
 const result=await service.get(key);
 expect(result.ok).toBe(true);
 return result.value;
};
beforeEach(()=>{
 vi.resetAllMocks();
 revision=1;
 position=1;
 unparsed=false;
 wireRows=false;
 commitFails=false;
 definition={name:'example',schemaVersion:2,sections:[{body:['text',null]}]};

 mock.validate.mockReturnValue({ok:true,value:{fingerprint:'checked'}});
 mock.refs.mockResolvedValue({definitionFingerprint:'checked'});
 mock.fonts.mockImplementation(async()=>({status:'ready'}));
 mock.preview.mockResolvedValue('checked');
 access=vi.fn(async()=>({doc_key:id}));
 pool={connect:async()=>({
  release(){},getTypeParser:()=>JSON.parse,
  async query(query){
   // Normal reads and a digest fallback both use the SQL string overload.
   if(typeof query==='string'&&(query.includes('ORDER BY')||query.startsWith('SELECT tc_payload AS payload')))query={text:query,types:{getTypeParser:()=>JSON.parse}};
   if(typeof query==='object'){
    const decode=unparsed?JSON.parse:query.types.getTypeParser(3802,'text');
    const {sections,...body}=definition;
    if(query.text.includes('FROM template_current')){
     mock.read();
     return {rows:[{payload:decode(JSON.stringify(body)),revision}]};
    }
    if(query.text.includes('FROM sections')){
     if(query.text.includes('sec_payload::text'))return {rows:[{label:null,position,payloadText:JSON.stringify(sections[0])}]};
     return {rows:sections.map((section,i)=>{
      const raw=JSON.stringify(section).replace('"overflow-number"','1e999');
      return {label:null,position:position+i,payload:decode(raw),...(wireRows?{id:String(i),key:'ส่วน "' + i + '"'}:{})};
     })};
    }
    if(query.text.includes('FROM variable_schemas')&&sections[0].header)return {rows:[{scope:'header'}]};
    return {rows:[]};
   }
   if(query==='COMMIT'&&commitFails)throw Error('rollback');
   if(query.startsWith('SELECT tc_revision'))return {rows:[{revision}]};
   if(query.startsWith('SELECT tpl_id'))return {rows:[{doc_key:id}]};
   if(query.includes(' AS styles'))return {rows:[{styles:{body:{}}}]};
   if(!['BEGIN','COMMIT','ROLLBACK'].includes(query))throw Error(query);
  }
 })};
 api=make();
});
afterEach(()=>vi.restoreAllMocks());

it('hands off raw saved sections after authorization and keeps only approved metadata',async()=>{
 const fontSource={schemaVersion:2,styles:{}};
 const start=vi.spyOn(SavedPreview,'start').mockImplementation((_session,record)=>
  ({revision:record.revision,fontSource,checked:Promise.resolve('checked')}));
 access.mockRejectedValueOnce(new OperationError('TEMPLATE_NOT_FOUND','id','denied'));
 expect((await api.savedPreview(id,{})).ok).toBe(false);
 expect(start).not.toHaveBeenCalled();
 const result=await api.savedPreview(id,{});
 expect(result.ok).toBe(true);
 expect(start.mock.calls[0][1].sections).toEqual([{position,payloadText:JSON.stringify(definition.sections[0])}]);
 expect(result.value).toEqual({state:'ready',revision,fingerprint:'checked',fontSource,fontReadiness:{status:'ready'}});
 expect(mock.fonts.mock.calls[0][1]).toBe(fontSource);
 expect(mock.validate).not.toHaveBeenCalled();
 start.mockReturnValueOnce({revision,fontSource,checked:Promise.resolve(undefined)});
 expect((await api.savedPreview(id,{})).ok).toBe(false);
 expect(mock.fonts).toHaveBeenCalledTimes(1);
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(1);
});

it('shares a successful read across requests while reloading data, references and font status',async()=>{
 const first=await open();
 first.definition.sections[0].body[0]='edited by caller';
 expect((await open(make())).definition).toEqual(definition);
 for(const fn of [access,mock.read,mock.refs,mock.fonts])expect(fn).toHaveBeenCalledTimes(2);
 expect(mock.validate).toHaveBeenCalledTimes(1);
 mock.refs.mockResolvedValueOnce(null);
 expect((await open()).fontReadiness.status).toBe('incomplete');
 expect((await api.previewHead(id)).value).toBeNull();
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(2);
});
it('rejects corrupt section values even at the same revision and drops stale metadata',async()=>{
 await open();
 definition.sections[0].body[1]='overflow-number'; // JSON.stringify would turn this into null.
 mock.validate.mockReturnValueOnce({ok:false});
 expect(await api.get(id)).toMatchObject({ok:false,issues:[{code:'STORAGE_FAILED'}]});
 expect((await api.previewHead(id)).value).toBeNull();
 definition.sections[0].body[1]=null;
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(3);
});
it('rechecks a changed section, a new revision, and an expired proof despite intervening hits',async()=>{
 let time=100;
 vi.spyOn(Date,'now').mockImplementation(()=>time);
 await open();
 definition.sections[0].body[0]='different';
 await open();
 revision++;
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(3);
 time+=299999;
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(3);
 time+=1;
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(4);
});
it('isolates pools, principals and drafts and checks access before reading',async()=>{
 await open();
 await open(make({...pool}));
 await open(make(pool,'bob'));
 await open(api,'other');
 expect(mock.validate).toHaveBeenCalledTimes(4);
 access.mockRejectedValueOnce(new OperationError('TEMPLATE_NOT_FOUND','id','denied'));
 expect((await api.get(id)).issues[0].code).toBe('TEMPLATE_NOT_FOUND');
 expect(mock.read).toHaveBeenCalledTimes(4);
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(5);
});
it('does not reuse uncommitted reads or legacy definitions and keeps full preview independent',async()=>{
 commitFails=true;
 expect((await api.get(id)).ok).toBe(false);
 commitFails=false;
 await open();
 expect((await api.get(id,true)).ok).toBe(true);
 expect(mock.preview).toHaveBeenCalledTimes(1);
 definition.schemaVersion=1;
 await open();
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(4);
});
it('limits proofs to 128 successful reads per pool',async()=>{
 for(let i=0;i<=128;i++)await open(api,String(i));
 await open(api,'128');
 await open(api,'0');
 expect(mock.validate).toHaveBeenCalledTimes(130);
});

it('binds scalar row metadata and falls back to Core when raw payloads are unavailable',async()=>{
 await open();
 position++;
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(2);
 unparsed=true;
 await open();
 await open();
 expect(mock.validate).toHaveBeenCalledTimes(4);
});

it('returns equivalent JSON for multiple verified sections and keeps object reads detached',async()=>{
 wireRows=true;
 definition.sections=[{body:['ไทย 🧾 "},\\"sections\\":[{}]',{nested:'\\\n',price:1.25}]},{},{body:[true,null]}];
 const first=await api.getEditorResponse(id);
 const again=await make().getEditorResponse(id);
 expect(again.ok).toBe(true);
 expect(JSON.parse(again.serialized)).toEqual(first);
 expect(await api.get(id)).toEqual(first);
 expect(mock.validate).toHaveBeenCalledTimes(1);
 for(const fn of [access,mock.read,mock.refs,mock.fonts])expect(fn).toHaveBeenCalledTimes(3);
 mock.refs.mockResolvedValueOnce(null);
 const missing=await api.getEditorResponse(id);
 expect(JSON.parse(missing.serialized).value.fontReadiness.status).toBe('incomplete');
 expect((await api.previewHead(id)).value).toBeNull();
});

it('does not serialize stale or unauthorized sections, even on the same revision',async()=>{
 wireRows=true;
 await open();
 definition.sections[0].body[0]='ใหม่';
 const changed=await api.getEditorResponse(id);
 expect(changed.value.definition.sections[0].body[0]).toBe('ใหม่');
 position++;
 expect((await api.getEditorResponse(id)).value).toBeDefined();
 expect(mock.validate).toHaveBeenCalledTimes(3);
 definition.sections[0].body[1]='overflow-number';
 mock.validate.mockReturnValueOnce({ok:false});
 expect(await api.getEditorResponse(id)).toMatchObject({ok:false,issues:[{code:'STORAGE_FAILED'}]});
 expect((await api.previewHead(id)).value).toBeNull();
 definition.sections[0].body[1]=null;
 await open();
 access.mockRejectedValueOnce(new OperationError('TEMPLATE_NOT_FOUND','id','denied'));
 expect(await api.getEditorResponse(id)).toMatchObject({ok:false,issues:[{code:'TEMPLATE_NOT_FOUND'}]});
 expect(mock.read).toHaveBeenCalledTimes(5);
});

it('checks expiry and never ships a partial draft on a missed proof or rollback',async()=>{
 wireRows=true;
 let time=100;
 vi.spyOn(Date,'now').mockImplementation(()=>time);
 const first=await api.getEditorResponse(id);
 time+=299999;
 expect(JSON.parse((await api.getEditorResponse(id)).serialized)).toEqual(first);
 time++;
 expect(await api.getEditorResponse(id)).toEqual(first);
 revision++;
 expect((await api.getEditorResponse(id)).value.revision).toBe(revision);
 unparsed=true;
 expect((await api.getEditorResponse(id)).value).toBeDefined();
 unparsed=false;
 await open();
 commitFails=true;
 expect((await api.getEditorResponse(id)).ok).toBe(false);
 commitFails=false;
 expect((await api.getEditorResponse(id)).value).toBeDefined();
 expect(mock.validate).toHaveBeenCalledTimes(6);
});

it('retains normal nested assembly for band schemas and legacy drafts',async()=>{
 wireRows=true;
 definition.sections[0].header={name:'ต้องประกอบ schema'};
 const first=await api.getEditorResponse(id);
 expect(await api.getEditorResponse(id)).toEqual(first);
 delete definition.sections[0].header;
 definition.schemaVersion=1;
 const legacy=await api.getEditorResponse(id);
 expect(legacy.value.definition.schemaVersion).toBe(1);
 expect(await api.getEditorResponse(id)).toEqual(legacy);
});
