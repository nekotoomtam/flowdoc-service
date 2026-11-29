import {readFile} from 'node:fs/promises';
import {postmanCollection} from './postman-collection.mjs';
import {listWorkspaces} from './company-spaces.mjs';
const file = name => new URL(name,import.meta.url);
const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const urlFor = (path,company) => path+(company?'?'+new URLSearchParams({company}):'');

export function registerGuide(app,pool,origin) {
  for(const [name,type] of [['guide.css','text/css'],['guide.js','text/javascript'],['guide-navigation.js','text/javascript']]){
    app.get('/'+name,async(_,reply)=>reply.type(type).send(await readFile(file(name))));
  }
  async function context(req){
    const {items}=await listWorkspaces(pool,req.webDigest,process.env.PERMISSION_DOCUMENT_SCOPES==='1');
    const company=req.query.company;
    return {items,company,space:items.find(s=>company===undefined?s.kind==='personal':s.company===company)};
  }
  const spec=()=>readFile(file('ezysuite.openapi.json'),'utf8');
  for(const format of ['openapi','postman']) {
    app.get('/guide/'+format+'.json',async(req,reply)=>{
      const {space}=await context(req);
      if(!space?.canReadGuide)return reply.code(403).send({code:'GUIDE_ACCESS_DENIED'});
      const document={...JSON.parse(await spec()),servers:[{url:origin}]};
      if(format==='openapi')return document;
      reply.header('Content-Disposition','attachment; filename="FlowDoc.postman_collection.json"');
      return postmanCollection(document);
    });
  }
  app.get('/guide.html',async(req,reply)=>{
    const {items,company,space}=await context(req);
    const denied=!space || (space.kind==='company'&&!space.canReadGuide);
    const label=s=>s.kind==='personal'?'พื้นที่ส่วนตัว':'บริษัท '+s.company;
    const menu=items.map(s=>'<option value="'+escape(urlFor('/guide.html',s.company))+'" '+(s===space?'selected':'')+'>'+escape(label(s))+'</option>').join('');
    const library=urlFor('/library.html',company)+(company?'&':'?')+'phase1=1';
    const doc=space?.canReadGuide?JSON.parse(await spec()):null;
    const operations=Object.entries(doc?.paths??{}).flatMap(([path,methods])=>Object.entries(methods).filter(([m])=>/^(get|put|post|delete|options|head|patch|trace)$/.test(m)).map(([method,op])=>({path,method:method.toUpperCase(),op})));
    const base=urlFor('/guide.html',company);
    const selected=operations.find(({op})=>op.operationId===req.query.operation)??(req.query.operation==='intro'?undefined:operations[0]);
    const links=operations.map(({method,op})=>'<a class="nav" aria-current="'+(selected?.op===op)+'" href="'+escape(base+'&operation='+encodeURIComponent(op.operationId))+'"><span class="method">'+escape(method)+'</span>'+escape(op.summary)+'</a>').join('');
    let body='<h1>ยังไม่มีการเชื่อมต่อ</h1><p>เมื่อพื้นที่ส่วนตัวมีการเชื่อมต่อ รายการ API จะปรากฏที่นี่</p>';
    if(denied)body='<h1>คุณไม่มีสิทธิ์ดูคู่มือ API ในพื้นที่นี้</h1><p>ขอสิทธิ์จากผู้ดูแลบริษัท หรือเลือกพื้นที่อื่นด้านบน</p>';
    if(doc){
      const download='<p><a class="link" href="'+escape(urlFor('/guide/postman.json',company))+'">ดาวน์โหลด Postman Collection</a></p><a class="link" download="openapi.json" href="'+escape(urlFor('/guide/openapi.json',company))+'">ดาวน์โหลด OpenAPI JSON</a>';
      body='<h1>เริ่มต้นเชื่อมต่อ</h1><p>ส่งคำขอจากหลังบ้านด้วยกุญแจของบริษัทและ UUID ของแท็กที่ได้รับ</p>'+download;
      if(selected){
        const {op,path,method}=selected;
        const params=[...(doc.paths[path].parameters??[]),...(op.parameters??[])];
        const security=(op.security??doc.security??[]).flatMap(rule=>Object.keys(rule)).map(key=>doc.components?.securitySchemes?.[key]).filter(Boolean);
        const authHeaders=security.filter(s=>s.scheme==='bearer').map(()=>'Authorization: Bearer <token>');
        const fields=params.map(p=>'<div class="row"><code>'+escape(p.name)+'</code>'+escape(p.description??p.in)+'</div>').join('');
        const answers=Object.entries(op.responses).map(([status,r])=>{
          const media=r.content?.['application/json'];
          const schema=media?.schema;
          const sample=media?.example??schema?.example??(schema?.properties?Object.fromEntries(Object.entries(schema?.properties??{}).map(([k,p])=>[k,p.enum?.[0]??(k==='company'?company:p.format==='uuid'?'4919402a-77e1-456c-9979-36ab1bd72515':'…')])):schema);
          return '<details '+(status==='200'?'open':'')+'><summary>'+escape(status)+'</summary><p>'+escape(r.description)+'</p><pre>'+escape(JSON.stringify(sample,null,2)??Object.keys(r.content??{}).join(', '))+'</pre></details>';
        }).join('');
        body='<h1>'+escape(op.summary)+'</h1><p>'+escape(op.description)+'</p><div class="path"><span class="method">'+escape(method)+'</span>'+escape(path)+'</div><div class="cols"><section><h2>ข้อมูลที่ต้องส่ง</h2>' +authHeaders.map(h=>'<div class="row"><code>'+escape(h)+'</code></div>').join('')+''+fields+'<h2>ตัวอย่างคำขอ</h2><pre>'+escape([method+' '+path,...authHeaders,...params.filter(p=>p.in==='header').map(p=>p.name+': <'+(p.schema?.format??p.schema?.type??'value')+'>'),...(op.requestBody?['Content-Type: '+Object.keys(op.requestBody.content??{}).join(', ')]:[])].join('\n'))+'</pre>'+download+'</section><section class="panel"><h2>ตัวอย่างคำตอบ</h2>'+answers+'</section></div>';
      }
    }
    const {rows:[user]}=await pool.query('SELECT login FROM perm_web_accounts WHERE key_digest=$1',[req.webDigest]);
    return reply.code(denied?403:200).type('text/html; charset=utf-8').send('<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>คู่มือ API · FlowDoc</title><link rel="stylesheet" href="/guide.css"><header><strong>FlowDoc</strong><select aria-label="เลือกพื้นที่">'+(!space?'<option selected disabled>เลือกพื้นที่</option>':'')+menu+'</select><small>บัญชี '+escape(user.login)+'</small></header><div class="shell"><div style="display:contents"><button class="mobile" aria-expanded="false" aria-controls="navigation">☰ สารบัญ API</button><aside class="closed" id="navigation"><b>คู่มือ API</b>'+(doc?'<a class="nav" href="'+escape(base+'&operation=intro')+'">เริ่มต้นเชื่อมต่อ</a><small>รายการ API</small>'+links:'')+'<hr><a class="link" href="'+escape(space?library:'/library.html?phase1=1')+'">กลับคลังโครงเอกสาร</a></aside></div><main><small>'+escape(space?label(space):'พื้นที่ทำงาน')+' / คู่มือ API</small>'+body+'</main></div><script defer src="/guide.js"></script></html>');
  });
}
