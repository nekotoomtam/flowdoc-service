import {afterEach,expect,it,vi} from 'vitest';
import {fingerprint} from '../dist/fonts/repository.js';
import {applyTableText} from '../dist/authoring/service.js';
import {advanceRowChecks,prepareRowChecks,readCheckedRows} from '../dist/templates/rowCheck.js';
import {writeTableRows} from '../dist/templates/rowDraft.js';

afterEach(()=>vi.unstubAllEnvs());

async function sample(){
 vi.stubEnv('FLOWDOC_PERSONAL_ROW_CHECKS','1');
 const table={id:'t',type:'table',rowIds:[]},nodes={t:table,other:{id:'other',label:'"ไทย"'}};
 const rows=[];
 for(let pos=0;pos<260;pos++){
  const key='r'+pos;
  table.rowIds.push(key);
  const parts=[{id:key,cellIds:['c'+pos]},{id:'c'+pos,childIds:['text'+pos]},
   {id:'text'+pos,type:'text-block',children:[{type:'text',text:'ก่อน'+pos}]}];
  for(const node of parts)nodes[node.id]=node;
  rows.push({pos,body:{key,parts}});
 }
 const def={templateId:'id',examples:[],styles:{body:{},unused:{}},
  sections:[{source:{fragment:{rootIds:['t','other'],nodes}}}]};
 const locked={total:rows.length,header:{revision:3,definition:{sections:[{source:{fragment:{nodes:{t:{...table,rowIds:[]}}}}}]}}};
 const blocks=[],writes=[];
 const c={query:vi.fn(async(sql,args)=>{
  if(sql.startsWith('INSERT INTO trial_row_checks')){
   const [,keys,data,targets,revision]=args;
   data.forEach((bytes,seq)=>blocks.push({seq,bytes,targets:targets[seq],first_id:keys[seq],revision:seq?null:revision}));
  }else if(sql.startsWith('SELECT seq'))return {rows:blocks};
  else if(sql.startsWith('SELECT pos'))return {rows:rows.filter(r=>args[1].includes(r.pos))};
  else if(sql.startsWith('UPDATE trial_row_parts'))return {rowCount:JSON.parse(args[1]).length};
  else if(sql.startsWith('UPDATE trial_row_checks'))writes.push(args);
  else throw Error(sql);
 })};
 const fp=fingerprint(def);
 expect(await prepareRowChecks(c,def,fp,3)).toBe(true);
 const edits=[259,2].map(n=>({nodeId:'text'+n,part:'inline:0',before:'ก่อน'+n,text:'ใหม่\n"🪷"'+n}));
 return {c,def,locked,blocks,fp,edits,writes};
}

it('maps nonadjacent rows back to real positions and preserves full canonical SHA-256',async()=>{
 const {c,def,locked,fp,edits,writes}=await sample();
 const scope=await readCheckedRows(c,'id',locked,edits);
 expect(scope.positions).toEqual([2,259]);
 expect(scope.definition.styles).toEqual(def.styles);
 const positions=new Set();
 const next=applyTableText(scope.definition,edits,positions);
 const expected=fingerprint(applyTableText(def,edits));
 expect(await advanceRowChecks(c,scope,next,fp)).toBe(expected);
 expect(writes.length).toBeGreaterThan(1);
 await writeTableRows(c,'id',next,positions,260,scope.positions);
 expect(JSON.parse(c.query.mock.calls.at(-1)[1][1]).map(row=>row.pos)).toEqual([259,2]);
});

it('falls back when the accelerator was evicted, superseded or not prepared',async()=>{
 const {c,locked,edits,blocks,def,fp}=await sample();
 expect(await prepareRowChecks(c,{...def,examples:[{}]},fp,3)).toBe(false);
 blocks[0].revision=2;
 expect(await readCheckedRows(c,'id',locked,edits)).toBeUndefined();
 blocks.length=0;
 expect(await readCheckedRows(c,'id',locked,edits)).toBeUndefined();
});

it('rejects an outside target or damaged bytes before advancing any proof',async()=>{
 const {c,locked,edits,blocks,fp,writes}=await sample();
 await expect(readCheckedRows(c,'id',locked,[{nodeId:'other'}])).rejects.toThrow();
 const scope=await readCheckedRows(c,'id',locked,edits);
 const next=applyTableText(scope.definition,edits);
 await expect(advanceRowChecks(c,scope,next,'0'.repeat(64))).rejects.toThrow();
 blocks[1].bytes=blocks[2].bytes;
 await expect(advanceRowChecks(c,scope,next,fp)).rejects.toThrow();
 expect(writes).toEqual([]);
});
