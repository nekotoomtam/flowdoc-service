import {generationJobsRead} from '../dist/jobs/column-projection.js';
import {taskColumns} from '../dist/tasks/task-column-projections.js';
import{readQueueMemory}from'../dist/tasks/queue-resources.js';
import{unitQueueResources}from'./helpers/unit-queue-headroom.mjs';
import{beforeAll,beforeEach,afterAll,it,expect}from'vitest';import{Readable}from'node:stream';import{readFileSync}from'node:fs';import{mkdtemp,writeFile,readFile}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';import{pathToFileURL}from'node:url';import{request}from'node:http';import{createHash}from'node:crypto';
import{isolatedDatabase}from'./isolatedDatabase.mjs';import{migrate}from'../dist/db/migrate.js';import{registerTemplate}from'../dist/templates/registry.js';import{createTaskIntake}from'../dist/tasks/intake.js';import{createTaskProcessing}from'../dist/tasks/processing.js';import{startProcessor}from'../dist/jobs/processor.js';import{createServer}from'../dist/http/server.js';
const{generateDocumentTask}=await import(pathToFileURL(join(process.env.STAGE5_PLUGIN_ROOT,'scripts/task-client.mjs')).href);
const db=isolatedDatabase(),pool=db.pool,sid='10000000-0000-4000-8000-000000000011',token='z'.repeat(40),auth='Bearer '+token;let intake,manager,processor,app,base,root,paused=true;
const identity=h=>h===auth?{ownerKey:'owner',principalId:'creator',taskRead:true,docKeys:['queue-api']}:null;
function template(){const t=JSON.parse(readFileSync('examples/area-document-template.json','utf8'));t.docKey=t.templateId='queue-api';t.nodeModelVersion=20;t.examples=[];t.globalSchema={type:'object',fields:{}};t.areaFormats={item:{key:'item',ownerAreaId:'parts',inputSchema:{type:'object',fields:{text:{type:'string',required:true}}},repeats:[],fragment:{rootIds:['text'],nodes:{text:{id:'text',type:'text-block',role:{role:'paragraph'},props:{textStyleId:'body'},children:[{id:'leaf',type:'field-ref',scope:'local',key:'text'}]}}}}};t.sections=[{id:sid,sectionKey:'task-section',label:'Queue1',nameBase:'Queue',inputSchema:{type:'object',fields:{parts:{type:'area',areaId:'parts'}}},source:{kind:'authored',repeats:[],fragment:{rootIds:['parts'],nodes:{parts:{id:'parts',type:'area',props:{areaId:'parts'}}}}}}];return t;}
const payload=n=>({data:{},sections:[{sectionKey:'task-section',instanceKey:'first',data:{parts:[{format:'item',data:{text:'QUEUE INPUT '+n}}]}}]}),multipart=n=>'--api-queue\r\nContent-Disposition: form-data; name="payload"\r\nContent-Type: application/json\r\n\r\n'+JSON.stringify(payload(n))+'\r\n--api-queue--\r\n';
const headers={authorization:auth,'doc-key':'queue-api','content-type':'multipart/form-data; boundary=api-queue',accept:'multipart/mixed'};
const until=async check=>{const end=Date.now()+15000;while(!await check()){if(Date.now()>end)throw Error('condition timeout');await new Promise(r=>setTimeout(r,10));}};
async function close(){await app?.close();await manager?.stop();await processor?.stop();await intake?.stop();app=manager=processor=intake=undefined;}
beforeAll(async()=>{await db.setup();expect((await migrate(pool)).ok).toBe(true);expect((await registerTemplate(pool,JSON.stringify(template()))).ok).toBe(true);});
beforeEach(async()=>{await close();paused=true;root=await mkdtemp(join(tmpdir(),'queue-api-'));intake=await createTaskIntake({pool,root:join(root,'tasks'),resolveCredential:identity,queueResources:{readMemory:async()=>({...await readQueueMemory(),...await unitQueueResources.readMemory()})},freeBytes:async()=>20_000_000_000});manager=await createTaskProcessing({pool,intake,workerReady:()=>paused||processor?.isReady()});app=createServer({pool,outputs:{},isReady:()=>true,authoring:{token,principal:'author'},tasks:{intake,processing:manager}});base=await app.listen({host:'127.0.0.1',port:0});});
afterAll(async()=>{await close();await db.close();});
const capability=async()=>{const r=await(await fetch(base+'/authoring/contract',{headers:{authorization:auth}})).json();return r.value.documents.queue;};
it('delivers terminal metric-loss feedback through HTTP and FlowDocMake for two processing tasks',async()=>{
 await close();let fault=false,entered=0;
 intake=await createTaskIntake({pool,root:join(root,'metric-worker-tasks'),resolveCredential:identity,freeBytes:async()=>20_000_000_000,queueResources:{sampleMs:10,readMemory:async()=>{if(fault)throw Error('metric loss');return{current:100*1048576,max:1024*1048576};}}});
 manager=await createTaskProcessing({pool,intake,workerReady:()=>true,render:async(_c,_r,_t,_f,signal)=>{entered++;return new Promise((_,reject)=>{const stopped=()=>reject(signal.reason);signal.addEventListener('abort',stopped,{once:true});if(signal.aborted)stopped();});}});
 app=createServer({pool,outputs:{},isReady:()=>true,authoring:{token,principal:'author'},tasks:{intake,processing:manager}});base=await app.listen({host:'127.0.0.1',port:0});
 const cap=await capability(),events=[[],[]],calls=[];for(let n=0;n<2;n++){const path=join(root,'metric-'+n+'.json');await writeFile(path,JSON.stringify(payload(n)));calls.push(generateDocumentTask({baseUrl:base,token,docKey:'queue-api',payloadPath:path,outputPath:join(root,'metric-'+n+'.pdf'),queueMode:true,queueCapability:cap,onFeedback:e=>events[n].push(e)}).catch(e=>e));}
 processor=await startProcessor({pool,tasks:manager,files:{writePdf:async()=>{throw Error('unexpected legacy');}},policy:{retain:false,ttlHours:1,tempHours:1},pollMs:10});paused=false;
 await until(()=>entered===2);fault=true;const results=await Promise.all(calls);expect(results.every(r=>!r.ok)).toBe(true);
 for(const es of events){expect(es.some(e=>e.type==='error'&&e.detail.code==='UNAVAILABLE')).toBe(true);expect(es.some(e=>e.type==='artifact')).toBe(false);const id=es.find(e=>e.type==='task').taskId;expect((await pool.query('SELECT task_terminal_reason AS terminal_reason FROM tasks WHERE task_id=$1',[id])).rows[0].terminal_reason).toBe('UNAVAILABLE');expect((await pool.query('SELECT count(*) n FROM task_usage WHERE tu_task_id=$1',[id])).rows[0].n).toBe('1');}
 expect(intake.queueSnapshot()).toMatchObject({workers:0,intakes:0,senders:0});
});
it('fails closed for old mode during transient metric loss while two queue pipelines hold grants, then recovers',async()=>{
 await close();let fault=false,release;const held=new Promise(r=>release=r);let entered=0;
 intake=await createTaskIntake({pool,root:join(root,'metric-tasks'),resolveCredential:h=>h==='Bearer other-metric-owner'?{ownerKey:'other-metric-owner',principalId:'other',taskRead:true,docKeys:['queue-api']}:identity(h),freeBytes:async()=>20_000_000_000,queueResources:{sampleMs:10,readMemory:async()=>{if(fault)throw Error('metric unavailable');return{current:128*1048576,max:1024*1048576};}}});
 manager=await createTaskProcessing({pool,intake,workerReady:()=>true});app=createServer({pool,outputs:{},isReady:()=>true,authoring:{token,principal:'author'},tasks:{intake,processing:manager}});base=await app.listen({host:'127.0.0.1',port:0});
 const tasks=await Promise.all([0,1].map(()=>intake.open({authorization:auth,docKey:'queue-api',contentType:headers['content-type'],queueMode:true})));
 const pending=tasks.map((t,n)=>intake.receiveQueued({authorization:auth,taskId:t.taskId,contentType:headers['content-type'],body:Readable.from([Buffer.from(multipart(n))]),onReceived:async()=>{entered++;await held;}}));pending.forEach(p=>p.catch(()=>{}));
 try{await until(()=>entered===2);expect(intake.queueSnapshot().intakes).toBe(2);fault=true;await until(()=>intake.queueCapability()===null);
 const r=await fetch(base+'/documents',{method:'POST',headers:{...headers,authorization:'Bearer other-metric-owner'},body:multipart(3)});if(r.status!==503)await r.body.cancel();expect(r.status).toBe(503);expect((await r.json()).error.code).toBe('UNAVAILABLE');expect(intake.queueSnapshot().intakes).toBe(2);
 fault=false;await until(()=>intake.queueCapability()!==null);expect(intake.queueSnapshot().intakes).toBe(2);
 }finally{fault=false;release();await Promise.all(pending);}
 expect(intake.queueSnapshot()).toMatchObject({intakes:0,waiters:0});
});
it('advertises opt-in duplex queue capacity and actual bounded two-worker count',async()=>{expect(await capability()).toMatchObject({mode:'queue-v1',earlyResponse:true,continuedUpload:true,maxOutstanding:10,maxOwnerTasks:10,maxIntakes:2,maxProcessing:2});expect(intake.queueSnapshot()).toMatchObject({memoryStat:{anon:expect.any(Number),file:expect.any(Number),kernel:expect.any(Number)},memoryEvents:{oom:0,oom_kill:0},memoryPeakBytes:expect.any(Number)});});
it('emits taskId while upload is incomplete and terminates disconnect without consuming a whole body',async()=>{let ended=false,id;const req=request(base+'/documents',{method:'POST',headers:{...headers,'task-mode':'queue-v1'}},res=>{res.on('data',b=>{const text=b.toString();if(text.includes('"type":"task"')){expect(ended).toBe(false);id=text.match(/"taskId":"([^"]+)"/)?.[1];req.destroy();}});res.on('error',()=>{});});req.on('error',()=>{});req.write('--api-queue\r\n');await until(()=>id);await until(async()=>{const t=(await pool.query(`SELECT ${taskColumns} FROM tasks WHERE task_id=$1`,[id])).rows[0];return t?.status==='failed'&&t.cleanup_status==='done';});expect((await pool.query('SELECT task_terminal_reason AS terminal_reason FROM tasks WHERE task_id=$1',[id])).rows[0].terminal_reason).toBe('CONNECTION_LOST');expect(intake.queueSnapshot()).toMatchObject({intakes:0,waiters:0});});
it('accepts nine HTTP uploads fully into the server queue before releasing serial processing',async()=>{
 const cap=await capability(),events=[],calls=[];
 for(let n=0;n<9;n++){const path=join(root,'input-'+n+'.json');await writeFile(path,JSON.stringify(payload(n)));calls.push(generateDocumentTask({baseUrl:base,token,docKey:'queue-api',payloadPath:path,outputPath:join(root,'result-'+n+'.pdf'),queueMode:true,queueCapability:cap,onFeedback:e=>events.push(e)}));}
 const all=Promise.all(calls);all.catch(()=>{});
 await until(async()=>Number((await pool.query("SELECT count(*) n FROM tasks WHERE task_status='queued'")).rows[0].n)===9);
 expect(new Set(events.filter(e=>e.type==='task').map(e=>e.taskId)).size).toBe(9);
 expect((await pool.query(`SELECT count(*) n FROM ${generationJobsRead} AS generation_jobs WHERE status='running'`)).rows[0].n).toBe('0');
 const held=(await pool.query('SELECT max(trr_storage_held_bytes) n FROM task_resource_reservations WHERE trr_queue_slot_held')).rows[0].n;expect(Number(held)).toBe(8*1048576);
 processor=await startProcessor({pool,tasks:manager,files:{writePdf:async()=>{throw Error('legacy unexpected');}},policy:{retain:false,ttlHours:1,tempHours:1},pollMs:5});paused=false;
 const results=await all;expect(results).toHaveLength(9);
 for(let n=0;n<9;n++){const r=results[n],b=await readFile(r.path);expect(b.subarray(0,5).toString()).toBe('%PDF-');expect(createHash('sha256').update(b).digest('hex')).toBe(r.sha256);if(process.env.FLOWDOC_TASK_PROOF_DIR)await writeFile(join(process.env.FLOWDOC_TASK_PROOF_DIR,'queue-nine-'+n+'.pdf'),b);}
 const ids=results.map(r=>r.taskId);
 await until(async()=>Number((await pool.query("SELECT count(*) n FROM tasks WHERE task_id=ANY($1::uuid[]) AND task_status='succeeded' AND task_cleanup_status='done'",[ids])).rows[0].n)===9);
 expect((await pool.query('SELECT count(*) n FROM task_usage WHERE tu_task_id=ANY($1::uuid[])',[ids])).rows[0].n).toBe('9');
 expect(Number((await pool.query('SELECT sum(trr_storage_held_bytes) n FROM task_resource_reservations WHERE trr_task_id=ANY($1::uuid[])',[ids])).rows[0].n)).toBe(0);
 expect(intake.queueSnapshot()).toMatchObject({intakes:0,waiters:0,creditsMiB:128});
},60000);
it('rejects unknown/duplicate queue selectors and unauthorized requests before creating tasks',async()=>{const before=Number((await pool.query('SELECT count(*) n FROM tasks')).rows[0].n);for(const[extra,code]of[[{'task-mode':'unknown'},400],[{'task-mode':'queue-v1',authorization:'Bearer bad'},401]]){const r=await fetch(base+'/documents',{method:'POST',headers:{...headers,...extra},body:multipart(0)});expect(r.status).toBe(code);}const status=await new Promise(resolve=>{const r=request(base+'/documents',{method:'POST',headers:{...headers,'task-mode':['queue-v1','queue-v1']}},res=>{res.resume();resolve(res.statusCode);});r.end(multipart(0));});expect(status).toBe(400);expect(Number((await pool.query('SELECT count(*) n FROM tasks')).rows[0].n)).toBe(before);});
it('preserves an unmodified old client without opting it into early response',async()=>{processor=await startProcessor({pool,tasks:manager,files:{writePdf:async()=>{throw Error('legacy unexpected');}},policy:{retain:false,ttlHours:1,tempHours:1},pollMs:5});paused=false;const old=await import(pathToFileURL('/legacy-plugin/scripts/task-client.mjs').href),path=join(root,'old.json');await writeFile(path,JSON.stringify(payload('OLD')));const r=await old.generateDocumentTask({baseUrl:base,token,docKey:'queue-api',payloadPath:path,outputPath:join(root,'old.pdf')});expect(r.ok).toBe(true);expect((await readFile(r.path)).subarray(0,5).toString()).toBe('%PDF-');},30000);
it('shares intake slots with old mode, reports receive waiting and expires the waiting HTTP task',async()=>{
 const requests=[];let thirdText='',thirdId,thirdEnded=false,oldResponse=false;
 try{
  const old=request(base+'/documents',{method:'POST',headers},res=>{oldResponse=true;res.resume();});old.on('error',()=>{});requests.push(old);old.write('--api-queue\r\n');
  await until(()=>intake.queueSnapshot().intakes===1);
  const second=request(base+'/documents',{method:'POST',headers:{...headers,'task-mode':'queue-v1'}},res=>{res.resume();res.on('error',()=>{});});second.on('error',()=>{});requests.push(second);second.write('--api-queue\r\n');
  await until(()=>intake.queueSnapshot().intakes===2);
  const third=request(base+'/documents',{method:'POST',headers:{...headers,'task-mode':'queue-v1'}},res=>{res.on('data',b=>{thirdText+=b;thirdId??=thirdText.match(/"taskId":"([^"]+)"/)?.[1];});res.on('end',()=>thirdEnded=true);res.on('error',()=>{});});third.on('error',()=>{});requests.push(third);third.write('--api-queue\r\n');
  await until(()=>thirdId&&intake.queueSnapshot().waiters===1);expect(oldResponse).toBe(false);expect(thirdText).toContain('"waitReason":"receive_slot"');
  expect((await pool.query('SELECT task_status AS status FROM tasks WHERE task_id=$1',[thirdId])).rows[0].status).toBe('awaiting_input');
  await pool.query('ALTER TABLE tasks DISABLE TRIGGER task_identity_guard');try{await pool.query("UPDATE tasks SET task_created_at=now()-interval '4 hours',task_expires_at=now()-interval '1 hour' WHERE task_id=$1",[thirdId]);}finally{await pool.query('ALTER TABLE tasks ENABLE TRIGGER task_identity_guard');}
  await intake.sweep();await until(()=>thirdEnded);expect(thirdText).toContain('"code":"TASK_EXPIRED"');expect(thirdText).toContain('"status":"expired"');expect(thirdText).not.toContain('Content-Type: application/pdf');
 }finally{for(const r of requests)r.destroy();await until(()=>intake.queueSnapshot().intakes===0&&intake.queueSnapshot().waiters===0);}
});
