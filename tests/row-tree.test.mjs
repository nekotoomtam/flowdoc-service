import {it,expect,vi} from 'vitest';
import {buildRowTree,readTreeRows,advanceTree} from '../dist/templates/rowTree.js';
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
 return {definition,locked,c,branches,state};
}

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
