import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it} from 'vitest';
import Fastify from 'fastify';
import {request} from 'node:http';
import {registerEditorEmbed} from '../dist/http/editor-embed.js';
import {readEditorEmbedConfig} from '../dist/http/editor-embed-config.js';
import {isolatedDatabase} from './isolatedDatabase.mjs';
import {migrate} from '../dist/db/migrate.js';
import {createWorkspaceAccount} from '../dist/db/workspace-account.js';
import {createServer} from '../dist/http/server.js';

const scopes=w=>'/api/companies/'+encodeURIComponent(w.company)+'/tag-scopes';
const keys=w=>'/api/workspaces/'+w.workspaceId+'/api-keys';
async function setTag(call,w,name,byAction,create=true){
  const path=scopes(w);
  const revision=create?'':(await call('GET',path+'?tag='+name,200)).revision;
  const rules=['list','read','review','edit','versions','publish','schema'].map(action=>{
    const value=byAction[action]??[];
    return Array.isArray(value)?{action,all:false,docs:value}:{action,all:true,docs:[],...value};
  });
  await call('PUT',path,204,{name,create,revision,rules});
  return (await call('GET',keys(w),200)).tags.find(t=>t.name===name).id;
}

async function checkTagAccess(call,api,w,a,b){
  const base=keys(w);
  const full={list:[a],read:[a],versions:[a],schema:[a]};
  const first=await setTag(call,w,'Full',full);
  const second=await setTag(call,w,'Limited',{list:[a,b],versions:[b]});
  const other=await call('POST','/api/companies',201,{name:'Second workspace',requestId:randomUUID()});
  const foreign=await setTag(call,other,'Full',{list:{}});
  const tagged={mode:'tag',name:'Tag client',tagIds:[second,first,first]};
  const direct={name:'Direct client',actions:['list'],templateIds:[a]};
  await call('POST',base,400,{...tagged,tagIds:[first,foreign]});
  await call('POST',base,400,{...tagged,actions:['read']});
  await call('POST',base,400,{...direct,tagIds:[first]});
  const preview=await call('GET',base,200);
  const find=id=>preview.tags.find(t=>t.id===id);
  assert.deepEqual(find(first).grants,{[a]:['list','read','schema','versions']});
  assert.deepEqual(find(second).grants,{[a]:['list'],[b]:['list','versions']});
  assert.ok(!find(foreign));
  await call('POST',base,409,{...tagged,expectedTagRevision:'stale'});
  const {item,key}=await call('POST',base,201,{...tagged,expectedTagRevision:preview.tagRevision});
  const linked=await call('GET',base,200);
  assert.deepEqual(linked.tags.find(t=>t.id===second).keyIds,[item.id]);
  assert.notEqual(linked.tagRevision,preview.tagRevision);
  await call('DELETE',scopes(w)+'/Full',409,undefined,undefined,{'if-match':'"'+preview.tagRevision+'"'});
  assert.equal((await call('GET',scopes(w)+'?tag=Full',200)).workspaceApi,true);
  assert.deepEqual(item.tagIds,[first,second].sort());
  assert.equal(item.mode,'tag');
  const path=base+'/'+item.id;
  const patch=(code,revision,tagIds)=>call('PATCH',path,code,{...tagged,tagIds,expectedRevision:revision});
  await call('PATCH',path,409,{...direct,expectedRevision:item.revision});
  await patch(400,item.revision,[foreign]);
  await api(key,a,[200,200,200,200,200],[a,b]);
  await api(key,b,[200,200,403,200,403],[a,b]);
  await api(key,a,[403,403,403,403,403],[],other.workspaceId);
  const changed=await patch(200,item.revision,[second]);
  await patch(409,item.revision,[first]);
  await api(key,a,[200,200,403,403,403],[a,b]);
  await setTag(call,w,'Limited',{list:[b],schema:[b]},false);
  await api(key,b,[200,200,403,403,200],[b]);
  await api(key,a,[200,200,404,404,404],[b]);
  const empty=await patch(200,changed.item.revision,[]);
  await api(key,b,[200,200,404,404,404],[]);
  const rebound=await patch(200,empty.item.revision,[first]);
  await call('DELETE',scopes(w)+'/Full',204);
  assert.notEqual(await setTag(call,w,'Full',full),first);
  await patch(409,rebound.item.revision,[second]);
  await api(key,a,[200,200,404,404,404],[]);
  const current=await call('GET',base,200);
  assert.deepEqual(current.items.find(i=>i.id===item.id).tagIds,[]);
  assert.ok(!JSON.stringify(current).includes(key));
  await patch(200,current.items.find(i=>i.id===item.id).revision,[second]);
  await call('DELETE',path,204);
  await api(key,b,[401,401,401,401,401],[]);
  return {first,foreign,other,keyId:item.id};
}

function catalog(call){
  return async (key,id,expected,visible,workspaceId)=>{
    const path='/flowdoc/v1/templates/';
    const paths=[path+'search','/flowdoc/v1/template-catalog/summary',path+id,path+id+'/versions',path+id+'/schema'];
    const responses=[];
    for(const [i,url] of paths.entries()){
      const body=await call(i?'GET':'POST',url+(workspaceId?'?workspaceId='+workspaceId:''),expected[i],i?undefined:{limit:25},key);
      if(workspaceId)assert.equal(body.code,'WORKSPACE_MISMATCH');
      if(expected[i]===200){
        if(i===0)assert.deepEqual(body.items.map(item=>item.templateId).sort(),[...visible].sort());
        if(i===1)assert.equal(body.total,visible.length);
        if(i===2||i===3)assert.equal(body.templateId,id);
      }
      responses.push(body);
    }
    return responses;
  };
}

it('resolves per-document Tag grants for workspace keys at request time',async()=>{
  const db=isolatedDatabase(),{pool}=db;
  await db.setup();
  const origin='https://workspace.example.test';
  const integrations=[];
  const app=createServer({pool,outputs:{},isReady:()=>true,workspace:{origin,webRoot:'.',editorDist:'.',embed:integrations}});
  const dir=await mkdtemp(join(tmpdir(),'key-membership-'));
  const file=join(dir,'password'),password=randomBytes(24).toString('hex');
  try{
    assert.ok((await migrate(pool)).ok);
    await writeFile(file,password,{mode:0o600});
    const user=await createWorkspaceAccount(pool,'tag-owner',file);
    const headers={host:new URL(origin).host,origin};
    const login=await app.inject({method:'POST',url:'/login',headers,payload:{login:user.login,password}});
    assert.equal(login.statusCode,204);
    const cookie=login.headers['set-cookie'].split(';',1)[0];
    // Node supplies headersDistinct on a real HTTP request, unlike inject.
    const endpoint=await app.listen({host:'127.0.0.1',port:0});
    const call=async(method,url,status,payload,key,extra={})=>{
      if(key){
        const res=await fetch(endpoint+url,{method,headers:{authorization:'Bearer '+key,
          ...(payload?{'content-type':'application/json'}:{})},body:JSON.stringify(payload)});
        assert.equal(res.status,status,method+' '+url+' '+res.status);
        return res.json();
      }
      const res=await app.inject({method,url,payload,headers:{...headers,cookie,...extra}});
      assert.equal(res.statusCode,status,method+' '+url+' '+res.statusCode);
      return res.body?res.json():null;
    };
    const api=catalog(call);
    const w=await call('POST','/api/companies',201,{name:'Key workspace',requestId:randomUUID()});
    const base='/api/companies/'+w.company+'/drafts';
    async function draft(docKey,publish=true){
      const source=JSON.parse(await readFile('examples/contents-sections-template.json','utf8'));
      const definition={...source,name:docKey,docKey,examples:[]};
      const {value}=await call('POST',base,201,{definition,expectedRevision:0,idempotencyKey:randomUUID()});
      const {revision,fingerprint,templateId}=value;
      if(publish)await call('POST',base+'/'+templateId+'/publish-baseline',201,{revision,fingerprint,latest:0,requestId:randomUUID()});
      return templateId;
    }
    const a=await draft('editor-draft-first'),b=await draft('editor-draft-second');
    const {foreign,keyId}=await checkTagAccess(call,api,w,a,b);
    await assert.rejects(pool.query('INSERT INTO workspace_api_key_tags(wakt_workspace_id,wakt_key_id,wakt_tag_id) VALUES ($1,$2,$3)',
      [w.workspaceId,keyId,foreign]),{code:'23503'});
    await checkKeyDrafts(pool,call,w,a,b,dir,integrations);
    await checkMigration(pool,call,api,w,a,await draft('editor-draft-rollback'),foreign,user.accountId,integrations);
    const unpublished=await draft('editor-draft-unpublished',false);
    const id=await setTag(call,w,'Wide',{list:{},read:{}});
    const {key}=await call('POST',keys(w),201,{name:'Broad',mode:'tag',tagIds:[id]});
    await api(key,unpublished,[200,200,404,404,404],[a,b]);
    await pool.query('UPDATE perm_owners SET po_trashed_at=now(),po_trashed_by=$2 WHERE po_template_id=$1',[a,user.accountId]);
    await api(key,a,[200,200,404,404,404],[b]);
    await pool.query('UPDATE perm_owners SET po_trashed_at=NULL,po_trashed_by=NULL WHERE po_template_id=$1',[a]);
    await api(key,a,[200,200,404,404,404],[b]);
    await setTag(call,w,'Wide',{list:{apiRestoredDocs:[a]},read:{}},false);
    await api(key,a,[200,200,403,403,403],[a,b]);
    const wide=(await call('GET',keys(w),200)).tags.find(t=>t.id===id);
    assert.deepEqual(wide.grants,{[a]:['list'],[b]:['list','read']});
    assert.deepEqual(wide.allActions,['list','read']);
  }finally{
    await app.close();
    await db.close();
    await unlink(file);
    await rmdir(dir);
  }
},30000);

async function checkKeyDrafts(pool,call,w,a,b,dir,integrations){
  const source=await setTag(call,w,'Source',{read:[a,b],versions:[a,b]});
  const edit=await setTag(call,w,'Designer',{edit:[a]});
  const issue=name=>call('POST',keys(w),201,{name,mode:'tag',tagIds:[source,edit]});
  const one=await issue('First portal'),two=await issue('Second portal');
  const origin='https://embed.example.test',parentOrigin='https://partner.example.test';
  const other='https://alternate.example.test';
  const entries=[one,two].map(({item})=>({mode:'tag',keyId:item.id,workspaceId:w.workspaceId,
    parentOrigins:[parentOrigin,other],templateIds:[a,b]}));
  assert.throws(()=>readEditorEmbedConfig(JSON.stringify([{...entries[0],users:{}}])));
  const pendingRegistration={...entries[0],parentOrigins:[]};
  assert.throws(()=>readEditorEmbedConfig(JSON.stringify([pendingRegistration])));
  assert.deepEqual(readEditorEmbedConfig(JSON.stringify([{...pendingRegistration,ownerManagedOrigins:true}]))[0].parentOrigins,[]);
  entries[0].ownerManagedOrigins=true;
  const embed=readEditorEmbedConfig(JSON.stringify(entries));
  integrations.push(...embed);
  const html=join(dir,'phase1-editor.html');
  await writeFile(html,'<html></html>');
  const app=Fastify();
  try{
    await app.register(registerEditorEmbed,{pool,workspace:{origin,editorDist:dir,embed}});
    const endpoint=await app.listen({host:'127.0.0.1',port:0});
    async function send(path,status,{token,body,method=body?'POST':'GET'}={}){
      const headers={host:new URL(origin).host,origin};
      if(body)headers['content-type']='application/json';
      if(token)headers.authorization='Bearer '+token;
      const res=await new Promise((resolve,reject)=>{
        const req=request(endpoint+path,{method,headers},resolve);
        req.on('error',reject);
        req.end(body?JSON.stringify(body):undefined);
      });
      let out='';
      for await(const chunk of res)out+=chunk;
      assert.equal(res.statusCode,status,method+' '+path+' '+res.statusCode);
      return out?JSON.parse(out):null;
    }
    const launch=async(overrides={},status=201,token=one.key)=>{
      const body={templateId:a,sourceVersion:1,parentOrigin,externalJobId:'order-1',...overrides};
      const result=await send('/flowdoc/v1/editor-sessions',status,{token,body});
      if(status!==201)return;
      const url=new URL(result.launchUrl);
      return {launchId:url.pathname.split('/').at(-1),ticket:new URLSearchParams(url.hash.slice(1)).get('ticket')};
    };
    const redeem=(body,status=200)=>send('/api/editor/embed/redeem',status,{body});
    {
      const policy=keys(w)+'/'+one.item.id+'/iframe';
      const fixed=keys(w)+'/'+two.item.id+'/iframe';
      const third='https://branch.example.test:8443';
      const open={mode:'open',expectedRevision:0};
      const closed={mode:'closed',origins:[other,parentOrigin,other],expectedRevision:1};
      assert.deepEqual(await call('GET',policy,200),
        {registered:true,editable:true,mode:'closed',origins:[parentOrigin,other],revision:0});
      await call('PUT',fixed,403,open);
      await launch({parentOrigin:third},403);
      for(const invalid of ['*','https://*.example.test','https://bad;host','https://a,b','https://name@portal.example',
          'http://portal.example','https://portal.example/path','null','https://portal.example?x']){
        await call('PUT',policy,400,{...closed,expectedRevision:0,origins:[invalid]});
        await launch({parentOrigin:invalid},400);
      }
      const pending=await launch();
      const prior=await redeem(await launch());
      const opened=await call('PUT',policy,200,open);
      assert.equal(opened.mode,'open');
      assert.equal(opened.revision,1);
      await call('PUT',policy,409,open);
      await launch({parentOrigin:third},403,two.key);
      await launch({templateId:b,parentOrigin:third},403);
      await launch({templateId:'outside',parentOrigin:third},403);
      await launch({sourceVersion:2,parentOrigin:third},403);
      const outside=await launch({parentOrigin:third});
      const closing=await launch({parentOrigin:third});
      const external=await redeem(outside);
      assert.notEqual(external.draftId,prior.draftId);
      const saved=await call('PUT',policy,200,closed);
      assert.equal(saved.mode,'closed');
      assert.equal(saved.revision,2);
      assert.deepEqual(saved.origins,[other,parentOrigin].sort());
      assert.deepEqual(await call('PUT',policy,200,{...closed,expectedRevision:2}),saved);
      await redeem(closing,403);
      await redeem(pending,403);
      for(const x of [prior,external]){
        await send('/api/editor/embed/drafts/'+x.draftId,404,{token:x.sessionToken});
      }
      await launch({parentOrigin:third},403);
      const audit=await pool.query("SELECT pae_before_rows,pae_after_rows FROM permission_audit_events WHERE pae_action='api-key.iframe' AND pae_subject->>'keyId'=$1 ORDER BY pae_id",[one.item.id]);
      assert.equal(audit.rowCount,2);
      assert.equal(audit.rows[0].pae_after_rows[0].value,'open');
      assert.ok(!JSON.stringify(audit.rows).includes(one.key));
    }
    await launch({templateId:b},403);
    await launch({parentOrigin:'https://unlisted.example.test'},403);
    await launch({externalJobId:''},400);
    await launch({externalUserId:'member'},400);
    await launch({externalJobId:undefined,externalUserId:'member'},403);
    await launch({sourceVersion:2},403);
    const ticket=await launch();
    const [first,again]=await Promise.all([redeem(ticket),redeem(await launch())]);
    assert.equal(first.draftId,again.draftId);
    assert.equal(first.canSubmitReview,true);
    await redeem(ticket,410);
    const token=first.sessionToken,path='/api/editor/embed/drafts/'+first.draftId;
    const elsewhere=await redeem(await launch({externalJobId:'order-2'}));
    const site=await redeem(await launch({parentOrigin:other}));
    const second=await redeem(await launch({},201,two.key));
    assert.equal(new Set([first,elsewhere,site,second].map(row=>row.draftId)).size,4);
    await send(path,404,{token:second.sessionToken});
    const {value}=await send(path,200,{token});
    const body={definition:{...value.definition,name:'Edited portal draft'},expectedRevision:value.revision,idempotencyKey:randomUUID()};
    const saved=await send(path+'/structure',200,{token,method:'PUT',body});
    assert.equal(saved.value.revision,value.revision+1);
    const reopened=await redeem(await launch());
    assert.equal((await send(path,200,{token:reopened.sessionToken})).value.definition.name,body.definition.name);
    const reviews=path+'/review-submissions',requestBody={draftRevision:saved.value.revision};
    for(const other of [elsewhere,site,second]){
      await send(reviews,404,{token:other.sessionToken,body:requestBody});
      await send(reviews,404,{token:other.sessionToken});
    }
    await send(reviews,400,{token,body:{...requestBody,submittedBy:'Someone else'}});
    await send(reviews,409,{token,body:{draftRevision:value.revision}});
    const sent=await send(reviews,201,{token,body:requestBody});
    assert.equal(sent.submittedKeyId,one.item.id);
    assert.equal(sent.submittedBy,'First portal');
    assert.equal(sent.parentOrigin,parentOrigin);
    assert.equal(sent.externalJobId,'order-1');
    assert.equal(sent.status,'pending_review');
    const update=(name,tagIds,expectedRevision)=>call('PATCH',keys(w)+'/'+one.item.id,200,{name,mode:'tag',tagIds,expectedRevision});
    const renamed=await update('New name',[source,edit],one.item.revision);
    assert.deepEqual(await send(reviews,200,{token:reopened.sessionToken,body:requestBody}),sent);
    assert.deepEqual((await send(reviews,200,{token})).items,[sent]);
    await assert.rejects(pool.query('UPDATE editor_embed_review_submissions SET submitted_key_id=$1 WHERE submission_id=$2',
      [two.item.id,sent.submissionId]),{code:'23503'});
    const waiting=await launch();
    await update('New name',[source],renamed.item.revision);
    await send(reviews,404,{token,body:requestBody});
    await send(reviews,404,{token});
    await redeem(waiting,403);
    await launch({},403);
    await send(path,404,{token});
    await send(path+'/structure',404,{token,method:'PUT',body});
    await call('DELETE',keys(w)+'/'+two.item.id,204);
    await launch({},401,two.key);
    await send('/api/editor/embed/drafts/'+second.draftId,404,{token:second.sessionToken});
    await send('/api/editor/embed/drafts/'+second.draftId+'/review-submissions',404,{token:second.sessionToken,body:{draftRevision:1}});
    assert.equal((await pool.query('SELECT FROM editor_embed_review_submissions WHERE draft_id=$1',[first.draftId])).rowCount,1);
  }finally{
    await app.close();
    await unlink(html);
  }
}

async function checkMigration(pool,call,api,w,a,b,foreign,actor,integrations){
  const base=keys(w);
  const {item,key}=await call('POST',base,201,{name:'Legacy',templateIds:[a,b],actions:['list','versions']});
  const tag=await setTag(call,w,'Replacement',{list:[a],read:[a]});
  const path=base+'/'+item.id+'/migration';
  const payload={expectedRevision:item.revision,mode:'tag',tagIds:[tag]};
  const preview=(data,status=200)=>call('POST',path+'/preview',status,data);
  const migrate=(data,plan,status=200)=>call('POST',path,status,{...data,confirmation:plan.confirmation});
  await preview({...payload,tagIds:[foreign]},400);
  await preview({...payload,tagIds:[]},400);
  await preview({...payload,expectedRevision:'0'.repeat(64)},409);
  const integration={keyId:item.id,workspaceId:w.workspaceId,templateIds:[a],parentOrigins:['https://partner.example.test'],users:{external:actor}};
  integrations.push(integration);
  assert.equal((await preview(payload,409)).code,'EDITOR_TRANSITION_REQUIRED');
  integration.mode='transition';
  const original=await preview(payload);
  const before=original.documents.find(d=>d.id===a);
  assert.deepEqual(before.before.actions,['list','versions']);
  assert.deepEqual(before.after.actions,['list','read']);
  assert.equal(before.before.iframe,'account');
  assert.equal(before.after.iframe,null);
  await api(key,b,[200,200,403,200,403],[a,b]);
  await migrate(payload,{},409);
  await setTag(call,w,'Replacement',{list:[a],read:[a],schema:[a]},false);
  await migrate(payload,original,409);
  const next=await preview(payload);
  const switched=await migrate(payload,next);
  assert.equal(switched.item.id,item.id);
  assert.equal(switched.item.canRestoreDirect,true);
  assert.deepEqual(switched.item.templateIds,[]);
  assert.ok(!JSON.stringify([switched,next]).includes(key));
  await api(key,a,[200,200,200,403,200],[a]);
  await api(key,b,[200,200,404,404,404],[a]);
  const undo={mode:'direct',tagIds:[],expectedRevision:switched.item.revision};
  const back=await preview(undo);
  const restored=await migrate(undo,back);
  assert.deepEqual(restored.item.templateIds,item.templateIds);
  assert.deepEqual(restored.item.actions,item.actions);
  assert.equal(restored.item.id,item.id);
  assert.notEqual(restored.item.revision,item.revision);
  await api(key,b,[200,200,403,200,403],[a,b]);
  await migrate(payload,next,409);
  const moveAgain={...payload,expectedRevision:restored.item.revision};
  const tagged=await migrate(moveAgain,await preview(moveAgain));
  const restore={...undo,expectedRevision:tagged.item.revision};
  const stale=await preview(restore);
  await pool.query('UPDATE perm_owners SET po_trashed_at=now(),po_trashed_by=$2 WHERE po_template_id=$1',[b,actor]);
  await pool.query('UPDATE perm_owners SET po_trashed_at=NULL,po_trashed_by=NULL WHERE po_template_id=$1',[b]);
  await migrate(restore,stale,409);
  assert.deepEqual((await migrate(restore,await preview(restore))).item.templateIds,[a]);
  await api(key,b,[200,200,404,404,404],[a]);
  await call('DELETE',base+'/'+item.id,204);
  await migrate(moveAgain,next,409);
  const native=await call('POST',base,201,{name:'Native',mode:'tag',tagIds:[tag]});
  await call('POST',base+'/'+native.item.id+'/migration/preview',409,{...undo,expectedRevision:native.item.revision});
}
