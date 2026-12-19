import {it,expect,vi} from 'vitest';
import {buildRowTree,readTreeRows,advanceTree,previewPrefix,PreviewRows} from '../dist/templates/rowTree.js';
import {applyTableText} from '../dist/authoring/service.js';

function fixture(count){
 const nodes={table:{id:'table',type:'table',rowIds:[]},title:{id:'title',text:'ใบเสนอราคา'}};
 const rows=[];
 for(let pos=0;pos<count;pos++){
  const key='r'+pos;
  nodes.table.rowIds.push(key);
  const parts=[{id:key,cellIds:['c'+pos]},{id:'c'+pos,childIds:['n'+pos]},
   {id:'n'+pos,type:'text-block',children:[{type:'text',text:'ก่อน'}]}];
  for(const node of parts)nodes[node.id]=node;
  rows.push({pos,body:{key,parts}});
 }
 const definition={templateId:'id',styles:{body:{}},sections:[{source:{fragment:{rootIds:['table','title'],nodes}}}]};
 const {branches,shape,projection,token}=buildRowTree(definition);
 const state={base:1,baseFingerprint:'0'.repeat(64),shape,token};
 const locked={header:{definition:projection,fingerprint:token},total:count};
 const c={query:vi.fn(async(sql,args)=>{
  if(sql.startsWith('SELECT pos'))return {rows:rows.filter(r=>args[1].includes(r.pos))};
  if(sql.startsWith('SELECT slot'))return {rows:branches.filter(b=>b.level===args[1]&&args[2].includes(b.slot))};
  if(sql.startsWith('UPDATE trial_row_'))return {rowCount:1};
  throw Error(sql);
 })};
 return {definition,locked,c,branches,state,rows};
}

it.each(['ok','style','row','sibling','branch'])('checks the saved prefix and other roots without writing (%s)',async mode=>{
 const {definition,locked,c,branches,state,rows}=fixture(5000);
 const {table,title}=definition.sections[0].source.fragment.nodes;
 const fragment={rootIds:['table','title'],nodes:{table:{...table,rowIds:[]},title}};
 if(mode==='style')locked.header.definition.styles.body.size=21;
 if(mode==='row')rows[47].body.parts[2].children[0].text='changed';
 if(mode==='sibling')title.text='changed';
 if(mode==='branch')branches[0].hashes[0]^=1;
 c.query.mockResolvedValueOnce({rows:[{fragment}]}).mockResolvedValueOnce({rows:rows.slice(0,48)});
 const prefix=previewPrefix(c,'id',{...locked,tree:state,header:{...locked.header,templateId:'id'}});
 if(mode==='ok'){
  const result=await prefix;
  const f=result.sections[0].source.fragment;
  expect(f.nodes.table.rowIds).toEqual(table.rowIds.slice(0,48));
  expect(f.nodes.title).toEqual(title);
  expect(f.nodes.r48).toBeUndefined();
  expect(c.query.mock.calls.filter(([sql])=>sql.startsWith('SELECT slot'))).toHaveLength(3);
 }else await expect(prefix).rejects.toThrow();
 expect(c.query.mock.calls.every(([sql])=>sql.startsWith('SELECT')&&!sql.includes('FOR UPDATE'))).toBe(true);
});

const change=row=>({nodeId:'n'+row,part:'inline:0',before:'ก่อน',text:'แก้ไทย\n"✦"',row});
for(const [total,targets,pathCount] of [[500,[499],2],[5000,[0],3],[5000,[31,32,4999],6]]){
 it('matches rebuilding the full tree for '+total+' rows at '+targets,async()=>{
  const {definition,locked,c,state}=fixture(total);
  const scope=await readTreeRows(c,'id',locked,targets.map(change),state);
  expect(scope.positions).toEqual(targets);
  const updated=applyTableText(scope.definition,scope.changes);
  const result=await advanceTree(c,scope,updated);
  expect(result).toBe(buildRowTree(applyTableText(definition,scope.changes)).token);
  expect(result).not.toBe(state.token);
  expect(c.query.mock.calls.filter(([sql])=>sql.startsWith('UPDATE trial_row_branches'))).toHaveLength(pathCount);
 });
}
it('binds row order and roots outside the table',()=>{
 const {definition,state}=fixture(97);
 const nodes=definition.sections[0].source.fragment.nodes;
 nodes.table.rowIds.reverse();
 expect(buildRowTree(definition).token).not.toBe(state.token);
 nodes.table.rowIds.reverse();
 nodes.title.text='changed';
 expect(buildRowTree(definition).token).not.toBe(state.token);
});
it('rejects forged positions, altered sibling digests and missing branches before writing',async()=>{
 const {locked,c,state,branches}=fixture(100);
 await expect(readTreeRows(c,'id',locked,[{...change(2),row:5}],state)).rejects.toThrow();
 const scope=await readTreeRows(c,'id',locked,[change(2)],state);
 const updated=applyTableText(scope.definition,scope.changes);
 branches[0].hashes[0]^=1;
 await expect(advanceTree(c,scope,updated)).rejects.toThrow();
 branches.shift();
 await expect(advanceTree(c,scope,updated)).rejects.toThrow();
 expect(c.query.mock.calls.some(([sql])=>sql.startsWith('UPDATE'))).toBe(false);
});

it.each(['ok','swapped','changed'])('reads a bounded nonzero range against the original tree (%s)',async mode=>{
 const {definition,locked,c,state,rows}=fixture(5000);
 const {table,title}=definition.sections[0].source.fragment.nodes;
 const fragment={rootIds:['table','title'],nodes:{table:{...table,rowIds:[]},title}};
 const batch=rows.slice(4960);
 if(mode==='swapped')batch.reverse();
 if(mode==='changed')batch[0].body.parts[2].children[0].text='แก้ไข';
 c.query.mockResolvedValueOnce({rows:[{fragment}]}).mockResolvedValueOnce({rows:batch});
 const promise=previewPrefix(c,'id',{...locked,tree:state,header:{...locked.header,templateId:'id'}},4960,48);
 if(mode==='ok'){
  const page=await promise;
  expect(page.sections[0].source.fragment.nodes.table.rowIds).toEqual(table.rowIds.slice(4960));
  expect(c.query.mock.calls[1][1]).toEqual(['id',4960,5000]);
 }else await expect(promise).rejects.toThrow();
});

it('shares only verified overlapping rows within one reader and generation',async()=>{
 const {definition,locked,c,branches,state,rows}=fixture(500);
 const {table,title}=definition.sections[0].source.fragment.nodes;
 const cache=new PreviewRows(),ranges=[];
 const query=c.query.getMockImplementation();
 c.query.mockImplementation(async(sql,args)=>{
  if(sql.startsWith('SELECT jsonb_set'))return {rows:[{fragment:{rootIds:['table','title'],nodes:{table:{...table,rowIds:[]},title}}}]};
  if(!sql.startsWith('SELECT pos'))return query(sql,args);
  ranges.push(args.slice(1));
  return {rows:structuredClone(rows.slice(args[1],args[2]))};
 });
 const read=(start,count,principal='a',generation='1',revision=2)=>previewPrefix(c,'id',{
  ...locked,generation,tree:{...state,resumable:true},header:{...locked.header,templateId:'id',revision}
 },start,count,{cache,principal});
 try{
  const first=await read(0,64);
  first.sections[0].source.fragment.nodes.n0.children[0].text='changed';
  expect((await read(0,72)).sections[0].source.fragment.nodes.n0.children[0].text).toBe('ก่อน');
  await read(58,40);
  await read(54,48);
  await read(54,48);
  expect(ranges.splice(0)).toEqual([[0,64],[64,72],[72,98],[54,58],[98,102]]);
  await read(54,48,'b');
  await read(54,48,'a','2');
  await read(54,48,'a','2',3);
  expect(ranges.splice(0)).toEqual([[54,102],[54,102],[54,102]]);
  await read(490,48);
  await read(491,48);
  expect(ranges.splice(0)).toEqual([[490,500]]);
  cache.clear();
  await read(0,64);
  branches[0].hashes[0]^=1;
  await expect(read(0,64)).rejects.toThrow();
  expect(ranges).toEqual([[0,64]]);
 }finally{cache.clear();}
});
