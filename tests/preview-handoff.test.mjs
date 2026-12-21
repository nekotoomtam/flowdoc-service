import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {resolve} from 'node:path';
import Fastify from 'fastify';
import {RowPreview} from '../dist/authoring/rowPreview.js';
import {SavedPreview} from '../dist/authoring/savedPreview.js';

const mock=vi.hoisted(()=>({spawn:vi.fn(),fork:vi.fn(),get:vi.fn(),fonts:vi.fn(),identity:vi.fn()}));
vi.mock('node:child_process',async load=>({...await load(),spawn:mock.spawn,fork:mock.fork}));
vi.mock('node:fs/promises',async load=>({...await load(),access:async()=>{},readFile:async()=>'{"sha256":"pin"}'}));
vi.mock('../dist/authoring/service.js',()=>({createAuthoring:()=>({savedPreview:mock.get})}));
vi.mock('../dist/fonts/snapshot.js',()=>({rendererIdentity:{version:'test',sha256:'pin'}}));
vi.mock('../dist/fonts/retention.js',()=>({readReferences:async()=>null,verifyReferences:()=>{}}));
vi.mock('../dist/fonts/readiness.js',()=>({resolveFontReadiness:mock.fonts}));
vi.mock('../trials/permission/company-library.mjs',()=>({documentAccess:vi.fn()}));
vi.mock('../trials/permission/scope-editor.mjs',()=>({ownerQuery:'test'}));
const worker=resolve('saved-worker.mjs');
vi.stubEnv('FLOWDOC_COMPANY_PREVIEW_WORKER',worker);
const {registerCompanyPreview,readForPreview,previewSource}=await import('../trials/permission/company-preview.mjs');
vi.unstubAllEnvs();

const id='22222222-2222-4222-8222-222222222222';
const fingerprint='a'.repeat(64),revision=3;
const record={revision,templateId:id,payload:{schemaVersion:2,styles:{body:{}}},sections:[{payloadText:'{"source":{}}'}]};
const trial={data:{},sections:[],images:[]};
const snapshot={definitionFingerprint:fingerprint,bindings:[{faceId:'face'}],legacy:[]};
let app,child,pool;
const ask=(extra={})=>app.inject({url:'/api/editor-phase1/drafts/'+id+'/preview',
  method:'POST',payload:{trial,expectedRevision:revision,fingerprint,...extra}});

function renderer(){
  const p=new EventEmitter();
  p.stdout=new EventEmitter();
  p.stdin=new EventEmitter();
  p.exitCode=p.signalCode=null;
  p.kill=vi.fn(()=>{p.signalCode='SIGTERM';p.emit('close',null);});
  p.send=vi.fn(()=>queueMicrotask(()=>p.emit('message',fingerprint)));
  p.stdin.end=vi.fn(()=>{
    p.stdout.emit('data',Buffer.from(JSON.stringify({status:200,body:{pageCount:1,fingerprint}})));
    p.exitCode=0;
    p.emit('close',0);
  });
  return p;
}
beforeEach(()=>{
  vi.resetAllMocks();
  // The bundled renderer is enabled only on the Linux x64 Service.
  vi.stubGlobal('process',Object.create(process,{platform:{value:'linux'},arch:{value:'x64'}}));
  vi.stubEnv('FLOWDOC_COMPANY_PREVIEW_WORKER',worker);
  child=renderer();
  mock.fork.mockReturnValue(child);
  mock.fonts.mockResolvedValue({snapshot});
  mock.identity.mockResolvedValue({principal:'personal:test'});
  mock.get.mockImplementation(async(templateId,session)=>{
    const {checked,fontSource}=SavedPreview.start(session,record);
    return {ok:true,value:{templateId,fontSource,revision,fingerprint:await checked,state:'ready'}};
  });
  app=Fastify();
  pool={};
  registerCompanyPreview(app,pool,undefined,mock.identity);
});
afterEach(async()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();await app.close();});

async function staged(){
  let parked;
  const service={getEditorResponse:async(key,session)=>{
    parked=session;
    session.warm(false);
    expect(child.send).not.toHaveBeenCalled();
    await SavedPreview.start(session,record).checked;
    return {ok:true,value:{revision,fingerprint,rowFingerprint:'rows-v1:'+'b'.repeat(64),fontReadiness:{status:'ready'}}};
  }};
  await readForPreview(service,id,{pool,principal:'personal:test'});
  expect(child.stdin.end).not.toHaveBeenCalled();
  return parked;
}
it('releases a suspended child only on the next turn and rejects a repeated page',async()=>{
  const session=await staged();
  child.connected=true;
  child.stdin.end.mockImplementation(()=>{});
  child.send.mockImplementation(()=>{});
  const done=session.layout(revision,fingerprint,trial,snapshot,undefined,true);
  expect(JSON.parse(child.stdin.end.mock.calls[0][0]).sliced).toBe(true);
  child.emit('message',{kind:'layout-paused',pages:1});
  expect(child.send).toHaveBeenCalledOnce();
  await new Promise(resolve=>setImmediate(resolve));
  expect(child.send.mock.calls[1][0]).toEqual({kind:'layout-resume',pages:1});
  child.emit('message',{kind:'layout-paused',pages:1});
  await expect(done).rejects.toThrow('Renderer unavailable');
  expect(child.kill).toHaveBeenCalledOnce();
});
it('closing an approved layout while paused prevents any resume',async()=>{
  const session=await staged();
  child.connected=true;
  child.stdin.end.mockImplementation(()=>{});
  const done=session.layout(revision,fingerprint,trial,snapshot,undefined,true);
  child.emit('message',{kind:'layout-paused',pages:2});
  session.close();
  await expect(done).rejects.toThrow('Renderer unavailable');
  await new Promise(resolve=>setImmediate(resolve));
  expect(child.send).toHaveBeenCalledOnce();
});
it('claims the same renderer once and rechecks access and fonts before layout',async()=>{
  const session=await staged();
  mock.get.mockImplementationOnce(async(key,selected)=>{
    expect(selected).toBe(session);
    return {ok:true,value:{revision,fingerprint,state:'ready',fontSource:record.payload}};
  });
  expect((await ask()).statusCode).toBe(200);
  expect(mock.identity).toHaveBeenCalledTimes(1);
  expect(mock.fonts).toHaveBeenCalledOnce();
  expect(child.send).toHaveBeenCalledOnce();
  const other=renderer();
  mock.fork.mockReturnValueOnce(other);
  expect((await ask()).statusCode).toBe(200);
  expect(other.send).toHaveBeenCalledOnce();
});
it('expires an abandoned renderer and frees the slot',async()=>{
  vi.useFakeTimers();
  await staged();
  vi.advanceTimersByTime(5001);
  expect(child.kill).toHaveBeenCalledOnce();
  expect(child.stdin.end).not.toHaveBeenCalled();
  child=renderer();
  mock.fork.mockReturnValueOnce(child);
  await staged();
});
it('does not give a different principal the prepared renderer',async()=>{
  const session=await staged();
  mock.identity.mockResolvedValueOnce({principal:'personal:other'});
  mock.get.mockResolvedValueOnce({ok:false,issues:[{code:'TEMPLATE_NOT_FOUND'}]});
  expect((await ask()).statusCode).toBe(404);
  expect(mock.get.mock.calls[0][1]).not.toBe(session);
  expect(child.stdin.end).not.toHaveBeenCalled();
});
it('rejects a changed source even with the same revision and fingerprint',async()=>{
  await staged();
  mock.get.mockResolvedValueOnce({ok:false,issues:[{code:'STALE_CURRENT'}]});
  expect((await ask()).statusCode).toBe(409);
  expect(child.stdin.end).not.toHaveBeenCalled();
  expect(child.kill).toHaveBeenCalledOnce();
});

it('sizes the renderer by combined section length without decoding the bodies',async()=>{
  const session=new SavedPreview({});
  try{
    const sections=Array(2).fill({payloadText:'x'.repeat(1000000)});
    await SavedPreview.start(session,{...record,sections}).checked;
    expect(mock.fork.mock.calls[0][2].execArgv).toEqual(['--max-semi-space-size=8','--heap-growing-percent=30']);
  }finally{session.close();}
});
it('sends the saved rows once, then only approved input to the same process',async()=>{
  const result=await ask({definition:{untrusted:true}});
  expect(result.statusCode).toBe(200);
  expect(result.json().pageCount).toBe(1);
  expect(mock.fork).toHaveBeenCalledTimes(1);
  expect(mock.fork.mock.calls[0][2].execArgv).toEqual([]);
  expect(mock.fork.mock.calls[0][2].env).not.toHaveProperty('DATABASE_URL');
  expect(child.send).toHaveBeenCalledTimes(1);
  expect(child.send.mock.calls[0][0]).toBe(record);
  expect(mock.fonts.mock.calls[0][1]).toEqual({schemaVersion:2,styles:record.payload.styles});
  expect(child.stdin.end).toHaveBeenCalledTimes(1);
  expect(JSON.parse(child.stdin.end.mock.calls[0][0])).toEqual({revision,fingerprint,trial,snapshot});
  expect(child.send.mock.invocationCallOrder[0]).toBeLessThan(mock.fonts.mock.invocationCallOrder[0]);
  expect(mock.fonts.mock.invocationCallOrder[0]).toBeLessThan(child.stdin.end.mock.invocationCallOrder[0]);
});
it.each([[{expectedRevision:4},409],[{fingerprint:'stale'},409],[{trialPatch:{}},409],[{trial:{}},422],[{},422]])(
  'disposes the waiting process without approving a rejected request %j',async(extra,status)=>{
    mock.fonts.mockResolvedValueOnce({});
    expect((await ask(extra)).statusCode).toBe(status);
    expect(child.stdin.end).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledTimes(1);
  });
it('keeps the original empty-draft errors and never launches a renderer',async()=>{
  mock.get.mockResolvedValueOnce({ok:true,value:{state:'empty',revision:0,fingerprint:null,definition:null}});
  const result=await ask({expectedRevision:0,fingerprint:null});
  expect(result.statusCode).toBe(422);
  expect(result.json().issues).toBeDefined();
  expect(mock.fork).not.toHaveBeenCalled();
});
it('does not send an inaccessible draft to a child',async()=>{
  mock.identity.mockResolvedValueOnce(null);
  expect((await ask()).statusCode).toBe(401);
  mock.get.mockResolvedValueOnce({ok:false,issues:[{code:'TEMPLATE_NOT_FOUND'}]});
  expect((await ask()).statusCode).toBe(404);
  expect(mock.fork).not.toHaveBeenCalled();
});
it('rejects a different fingerprint and does not let a session approve twice',async()=>{
  const session=new SavedPreview({});
  try{
    await SavedPreview.start(session,record).checked;
    await expect(session.layout(revision,'wrong',trial,snapshot)).rejects.toThrow();
    await session.layout(revision,fingerprint,trial,snapshot);
    await expect(session.layout(revision,fingerprint,trial,snapshot)).rejects.toThrow();
    expect(child.stdin.end).toHaveBeenCalledTimes(1);
  }finally{session.close();}
});
it('fails closed on abort and on a validation timeout',async()=>{
  vi.useFakeTimers();
  for(const abort of [true,false]){
    const session=new SavedPreview({});
    const stalled=renderer();
    stalled.send.mockImplementation(()=>{});
    mock.fork.mockReturnValueOnce(stalled);
    const pending=SavedPreview.start(session,record).checked;
    if(abort)session.close();
    else vi.advanceTimersByTime(30001);
    await expect(pending).rejects.toThrow();
    expect(stalled.kill).toHaveBeenCalledTimes(1);
    expect(stalled.stdin.end).not.toHaveBeenCalled();
  }
});

it('prioritizes the visible page and its neighbor, waking a pending background interval',async()=>{
  const session=await staged();
  child.connected=true;
  child.stdin.end.mockImplementation(()=>{});
  child.send.mockImplementation(()=>{});
  vi.useFakeTimers();
  expect(session.view(1,0)).toBe(true);
  const done=session.layout(revision,fingerprint,trial,snapshot,undefined,true);
  const pause=pages=>child.emit('message',{kind:'layout-paused',pages});
  pause(1);
  vi.advanceTimersByTime(1);
  expect(child.send.mock.calls.at(-1)[0]).toEqual({kind:'layout-resume',pages:1,until:2});
  pause(2);
  vi.advanceTimersByTime(2);
  expect(child.send).toHaveBeenCalledTimes(2);
  expect(session.view(2001,1)).toBe(false);
  expect(session.view(4,2)).toBe(true);
  expect(session.view(1,1)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(child.send.mock.calls.at(-1)[0]).toEqual({kind:'layout-resume',pages:2,until:5});
  expect(session.view(1,3)).toBe(true);
  pause(5);
  vi.advanceTimersByTime(8);
  expect(child.send.mock.calls.at(-1)[0]).toEqual({kind:'layout-resume',pages:5,until:13});
  pause(13);
  session.close();
  vi.advanceTimersByTime(20);
  expect(child.send).toHaveBeenCalledTimes(4);
  expect(session.view(2,4)).toBe(false);
  await expect(done).rejects.toThrow('Renderer unavailable');
});

it('routes live hints only to the matching personal draft, revision and renderer',async()=>{
  vi.stubEnv('FLOWDOC_PERSONAL_LAYOUT_SLICES','1');
  vi.stubEnv('FLOWDOC_PERSONAL_VIEWPORT','1');
  const session=await staged(),view=vi.spyOn(session,'view');
  mock.get.mockImplementationOnce(async(key,selected)=>{
    expect(selected).toBe(session);
    return {ok:true,value:{revision,fingerprint,state:'ready',fontSource:record.payload}};
  });
  const ready=Promise.withResolvers();
  child.stdin.end.mockImplementation(()=>ready.resolve());
  const full=ask({view:{run:id,page:2}}).then(r=>r.statusCode);
  await ready.promise;
  expect(view).toHaveBeenCalledWith(2,0);
  const move=(change={})=>app.inject({method:'POST',url:'/api/editor-phase1/drafts/'+id+'/preview-view',
    payload:{run:id,expectedRevision:revision,fingerprint,page:4,sequence:1,...change}});
  pool.query=vi.fn().mockResolvedValue({rowCount:1});
  await move({run:'33333333-2222-4222-8222-222222222222'});
  await move({expectedRevision:revision+1});
  await move({fingerprint:'b'.repeat(64)});
  mock.identity.mockResolvedValueOnce({principal:'personal:other'});
  await move();
  pool.query.mockResolvedValueOnce({rowCount:0});
  await move();
  expect(view).toHaveBeenCalledTimes(1);
  expect((await move()).statusCode).toBe(204);
  expect(view).toHaveBeenLastCalledWith(4,1);
  session.close();
  expect(await full).toBe(503);
  await move({sequence:2});
  expect(view).toHaveBeenCalledTimes(2);
});

it('pins a zero-based page window only on an approved and opted-in renderer',async()=>{
  const session=await staged();
  expect(session.view(1,0)).toBe(true);
  expect(session.view(3,1)).toBe(true);
  await session.layout(revision,fingerprint,trial,snapshot,undefined,true,true);
  expect(JSON.parse(child.stdin.end.mock.calls[0][0])).toMatchObject({sliced:true,windowIndex:2});
});
it('ignores a page window request when layout slices are disabled',async()=>{
  const session=await staged();
  session.view(3,0);
  await session.layout(revision,fingerprint,trial,snapshot,undefined,false,true);
  expect(JSON.parse(child.stdin.end.mock.calls[0][0])).not.toHaveProperty('windowIndex');
});

function windowRequests(){
  vi.stubEnv('FLOWDOC_PERSONAL_LAYOUT_SLICES','1');
  vi.stubEnv('FLOWDOC_PERSONAL_VIEWPORT','1');
  const kill=vi.fn();
  vi.stubGlobal('process',Object.create(process,{kill:{value:kill}}));
  const jobs=[];
  mock.spawn.mockImplementation(()=>{
    const job=renderer();
    job.stdin.end.mockImplementation(()=>{});
    job.pid=4100+jobs.length;
    jobs.push(job);
    return job;
  });
  const render=vi.spyOn(RowPreview.prototype,'window').mockImplementation((_pool,_owner,run)=>run({segment:{}}));
  let handler;
  registerCompanyPreview({addHook(){},delete(){},get(){},post(url,_options,fn){
    if(url==='/api/editor-phase1/drafts/:id/preview')handler=fn;
  }},{},undefined,mock.identity);
  function start(run){
    const reply={raw:new EventEmitter(),header:vi.fn(),hijack:vi.fn(),code:vi.fn().mockReturnThis(),send:vi.fn()};
    const done=handler({params:{id},body:{trial,expectedRevision:revision,fingerprint:'rows-v1:'+fingerprint,
      view:{run,page:1,window:true}}},reply);
    return {reply,done};
  }
  return {start,jobs,kill,render};
}
it('stops only the disconnected window group and keeps its slot until close',async()=>{
  const {start,jobs,kill,render}=windowRequests();
  try{
    const a=start(id),b=start('a'+id.slice(1));
    await vi.waitFor(()=>expect(jobs).toHaveLength(2));
    expect(mock.spawn).toHaveBeenCalledWith(process.execPath,[worker],expect.objectContaining({detached:true}));
    a.reply.raw.emit('close');
    jobs[0].stdin.emit('error',Error('EPIPE'));
    expect(kill).toHaveBeenCalledExactlyOnceWith(-jobs[0].pid,'SIGKILL');
    const busy=start('b'+id.slice(1));
    await busy.done;
    expect(busy.reply.code).toHaveBeenCalledWith(429);
    jobs[0].emit('close',null,'SIGKILL');
    await a.done;
    expect(a.reply.hijack).toHaveBeenCalledOnce();
    expect(a.reply.send).not.toHaveBeenCalled();
    const again=start(id);
    await vi.waitFor(()=>expect(jobs).toHaveLength(3));
    jobs[1].stdout.emit('data',Buffer.from('{"pages":[1]}'));
    jobs[1].emit('close',0);
    expect(await b.done).toMatchObject({pages:[1]});
    expect(b.reply.raw.listenerCount('close')).toBe(0);
    jobs[2].emit('close',1);
    await again.done;
    expect(again.reply.code).toHaveBeenCalledWith(503);
    expect(kill).toHaveBeenCalledOnce();
  }finally{render.mockRestore();}
});
it('does not launch a window after disconnect during the row read',async()=>{
  const {start,render}=windowRequests();
  try{
    const gate=Promise.withResolvers();
    render.mockImplementationOnce(async(_pool,_owner,run)=>{await gate.promise;return run({});});
    const a=start(id);
    await vi.waitFor(()=>expect(render).toHaveBeenCalledOnce());
    a.reply.raw.emit('close');
    gate.resolve();
    await a.done;
    expect(mock.spawn).not.toHaveBeenCalled();
    expect(a.reply.hijack).toHaveBeenCalledOnce();
  }finally{render.mockRestore();}
});

it('keeps embedded and personal Preview ownership separate on one pool',async()=>{
  const source=previewSource(pool);
  expect(source).toBeDefined();
  const loadDraft=vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ok:true,value:{templateId:id,revision,fingerprint}});
  registerCompanyPreview(app,pool,undefined,undefined,{loadDraft,scope:()=>id,canRead:()=>false});
  expect(previewSource(pool)).toBe(source);
  const submit=extra=>app.inject({url:'/api/editor/embed/drafts/'+id+'/preview',method:'POST',
    payload:{trial,expectedRevision:revision,fingerprint,...extra}});
  expect((await submit({})).statusCode).toBe(404);
  expect((await submit({definition:{}})).statusCode).toBe(422);
  expect((await submit({firstPage:true,trialPatch:{}})).statusCode).toBe(422);
  expect((await submit({expectedRevision:revision-1})).statusCode).toBe(409);
  expect(mock.get).not.toHaveBeenCalled();
  expect(mock.identity).not.toHaveBeenCalled();
  expect(mock.fork).not.toHaveBeenCalled();
  expect((await ask()).statusCode).toBe(200);
  expect(mock.get).toHaveBeenCalledOnce();
});
