import {expect,it,vi} from 'vitest';
import {gunzipSync} from 'node:zlib';
import {openingWindow,readPersonalDraft} from '../trials/permission/personal-draft-open.mjs';
import {applyTableText} from '../dist/authoring/service.js';
import {restoreRowSection,writeTableRows} from '../dist/templates/rowDraft.js';

function fixture(){
  const table={type:'table',id:'table',columns:[{}],rowIds:[]};
  const nodes={table,other:{type:'text-block',children:[{type:'text',text:'offscreen'}]}};
  for(let i=0;i<100;i++){
    table.rowIds.push('r'+i);
    nodes['r'+i]={type:'table-row',id:'r'+i,cellIds:['c'+i]};
    nodes['c'+i]={type:'table-cell',id:'c'+i,childIds:['t'+i]};
    nodes['t'+i]={type:'text-block',id:'t'+i,props:{textStyleId:'body'},
      children:[{type:'text',text:'แถว\n'+i},{type:'field-ref',scope:'section',key:'detail'}]};
  }
  const first={id:'s',source:{kind:'nodes',fragment:{rootIds:['table','other'],nodes}},
    inputSchema:{type:'object',fields:{detail:{type:'string'},unused:{type:'string'}}}};
  return {templateId:'id',name:'ร่าง',fingerprint:'fp',revision:2,
    definition:{schemaVersion:2,nodeModelVersion:20,sections:[first,{id:'other'}],
      examples:['offscreen'],styles:{body:{},unused:{}}}};
}

it('sends only the first rows and their dependencies in the read-only window',()=>{
  const draft=fixture(),before=structuredClone(draft);
  const head=openingWindow(draft,2);
  expect(head).toMatchObject({total:100,rows:2,draft:{revision:2,fingerprint:'fp',readOnly:true}});
  const {definition}=head.draft;
  expect(definition.sections).toHaveLength(1);
  const {nodes,rootIds}=definition.sections[0].source.fragment;
  expect(rootIds).toEqual(['table']);
  expect(nodes.table.rowIds).toEqual(['r0','r1']);
  expect(Object.keys(nodes)).toHaveLength(7);
  expect(JSON.stringify(head)).not.toMatch(/offscreen|unused|r99/);
  expect(definition.sections[0].inputSchema.fields.detail.type).toBe('string');
  expect(draft).toEqual(before);
});

it('extracts a bounded tail for the row index without changing other rows',()=>{
  const draft=fixture(),tail=openingWindow(draft,2,98);
  expect(tail.draft.definition.sections[0].source.fragment.nodes.table.rowIds).toEqual(['r98','r99']);
  for(const start of [-1,1.1,99,100])expect(openingWindow(draft,2,start)).toBeUndefined();
});

it('applies literal changes to a fresh definition and leaves all other content intact',()=>{
  const {definition}=fixture(),expected=structuredClone(definition);
  const edits=[0,99].map(n=>({nodeId:'t'+n,part:'inline:0',before:'แถว\n'+n,text:'แก้ '+n}));
  const result=applyTableText(definition,edits);
  expect(definition).toEqual(expected);
  for(const edit of edits)expected.sections[0].source.fragment.nodes[edit.nodeId].children[0].text=edit.text;
  expect(result).toEqual(expected);
});

it('rejects duplicate, stale, non-literal, out-of-table and empty edits',()=>{
  const {definition}=fixture();
  const edit={nodeId:'t0',part:'inline:0',before:'แถว\n0',text:'แก้'};
  for(const edits of [[],[edit,edit],[{...edit,part:'inline:1'}],[{...edit,nodeId:'other',before:'offscreen'}],
    [{...edit,text:' '}],[{...edit,before:'old'}],[{...edit,arbitrary:1}],[{...edit,nodeId:'__proto__'}]]){
    expect(()=>applyTableText(definition,edits)).toThrow();
  }
});

it('writes one physical row for two edits on that row and rejects a missing row',async()=>{
  const {definition}=fixture(),positions=new Set();
  definition.sections[0].source.fragment.nodes.t55.children.push({type:'text',text:'คู่'});
  const edited=applyTableText(definition,[
    {nodeId:'t55',part:'inline:0',before:'แถว\n55',text:'เปลี่ยน'},
    {nodeId:'t55',part:'inline:2',before:'คู่',text:'อีกช่อง'}
  ],positions);
  expect([...positions]).toEqual([55]);
  const query=vi.fn().mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rowCount:0});
  await writeTableRows({query},'id',edited,positions,100);
  const batch=JSON.parse(query.mock.calls[0][1][1]);
  expect(batch).toHaveLength(1);
  expect(batch[0].pos).toBe(55);
  expect(batch[0].body.parts.map(x=>x.id)).toEqual(['r55','c55','t55']);
  await expect(writeTableRows({query},'id',edited,positions,100)).rejects.toThrow();
});

it('bounds full reads and refuses gaps, mismatched keys or duplicate nodes',async()=>{
  const ids=Array.from({length:520},(_,i)=>'row'+i);
  const shell=()=>({source:{fragment:{rootIds:['table'],nodes:{table:{rowIds:ids}}}}});
  const rows=ids.map((key,pos)=>({pos,body:{key,parts:[{id:key}]}}));
  const query=vi.fn(async(sql,[id,start,end])=>({rows:rows.slice(start,end)}));
  const got=await restoreRowSection({query},'id',shell(),520);
  expect(query).toHaveBeenCalledTimes(3);
  expect(Object.keys(got.source.fragment.nodes)).toHaveLength(521);
  for(const replacement of [[],[{id:'other'}],[{id:'row0'},{id:'table'}]]){
    rows[0].body.parts=replacement;
    await expect(restoreRowSection({query},'id',shell(),520)).rejects.toThrow();
  }
  await expect(restoreRowSection({query:async()=>({rows:[]})},'id',shell(),520)).rejects.toThrow();
});

it('does not let unsupported or malformed continuations read the whole draft',async()=>{
  const service={getEditorResponse:vi.fn()};
  for(const header of ['slice=25,16','slice=0,65','slice=0,-1','slice=0,1,0,bad']){
    const r=await readPersonalDraft(service,'id',{'x-flowdoc-draft-open':header},{});
    expect(r.issues[0].code).toBe('STALE_CURRENT');
  }
  expect(service.getEditorResponse).not.toHaveBeenCalled();
});

it('falls back for unbounded requests, short tables, spans and dependent content',()=>{
  for(const n of [0,-1,1.2,65])expect(openingWindow(fixture(),n)).toBeUndefined();
  for(const mutate of [
    s=>{s.source.fragment.nodes.table.rowIds.length=4;},s=>{s.header={};},
    s=>{s.source.fragment.nodes.c0.props={rowSpan:2};},s=>{s.source.repeats=[{}];},
    s=>{s.source.fragment.nodes.table.props={headerRowCount:1};},
    s=>{s.source.fragment.nodes.t0.children[0].type='image';},
    s=>{s.inputSchema.fields.detail.type='array';}
  ]){
    const draft=fixture();mutate(draft.definition.sections[0]);
    expect(openingWindow(draft,2)).toBeUndefined();
  }
});

it('preserves the normal HTTP read and never projects denied requests',async()=>{
  const denied={ok:false,issues:[{code:'NOT_FOUND'}]};
  const service={getEditorResponse:vi.fn(()=>denied),get:vi.fn(()=>denied)};
  for(const mode of [undefined,'rows=0','rows=65','rows=1.2','complete'])
    expect(await readPersonalDraft(service,'id',{'x-flowdoc-draft-open':mode})).toBe(denied);
  expect(service.getEditorResponse).toHaveBeenCalledTimes(5);
  expect(await readPersonalDraft(service,'id',{'x-flowdoc-draft-open':'rows=4'})).toBe(denied);
  expect(service.get).toHaveBeenCalledExactlyOnceWith('id');
});

it('authorizes both reads, preserves the full draft and respects gzip negotiation',async()=>{
  for(const [encoding,compressed] of [['br, gzip',true],['gzip;q=0',false],[undefined,false]]){
    const record={ok:true,value:fixture(),warnings:[]};
    const get=vi.fn(()=>record);
    const service={get,getEditorResponse:vi.fn(()=>({ok:true,serialized:Buffer.from(JSON.stringify(record))}))};
    const read=part=>readPersonalDraft(service,'id',{'x-flowdoc-draft-open':part,'accept-encoding':encoding});
    const head=await read('rows=4'),draft=await read('complete');
    expect(!!head.gzip).toBe(compressed);
    expect(!!draft.gzip).toBe(compressed);
    const unpack=r=>r.serialized?JSON.parse(r.gzip?gunzipSync(r.serialized):r.serialized):r;
    expect(unpack(head).opening.rows).toBe(4);
    expect(unpack(draft)).toEqual(record);
    expect(get).toHaveBeenCalledExactlyOnceWith('id');
    expect(service.getEditorResponse).toHaveBeenCalledExactlyOnceWith('id');
  }
});
