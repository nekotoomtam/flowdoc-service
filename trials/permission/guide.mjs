import {permissionAccounts} from './permission-identity.mjs';
import {registerGuideExamples} from './guide-schema-example.mjs';
import {readFile} from 'node:fs/promises';
import {postmanCollection} from './postman-collection.mjs';
import {listWorkspaces} from './company-spaces.mjs';
const file = name => new URL(name,import.meta.url);
const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const urlFor = (path,company) => path+(company?'?'+new URLSearchParams({company}):'');


function catalogWalkthrough(){
  const searchBody={q:'invoice',isPublished:true,limit:25};
  const summaryRequest='GET /flowdoc/v1/template-catalog/summary\nAuthorization: Bearer <API_KEY>';
  const searchRequest=body=>'POST /flowdoc/v1/templates/search\nAuthorization: Bearer <API_KEY>\nContent-Type: application/json\n\n'+JSON.stringify(body,null,2);
  const examples=[
    ['catalog-summary-request','ดูภาพรวมคลังโครงเอกสาร',summaryRequest],
    ['catalog-list-request','ค้นหาและกรองหน้าแรก',searchRequest(searchBody)],
    ['catalog-next-request','โหลดหน้าถัดไป',searchRequest({...searchBody,cursor:'<nextCursor>'})]
  ];
  const requests=examples.map(([id,title,request])=>
    '<div class="snippet"><div class="snippet-head"><strong>'+escape(title)+'</strong>'
      +'<button type="button" class="copy" data-copy="'+id+'" aria-label="คัดลอก '+escape(title)+'">คัดลอก</button></div>'
      +'<pre id="'+id+'">'+escape(request)+'</pre></div>').join('');
  return '<section id="catalog" data-topic tabindex="-1"><h2>อ่านคลังโครง</h2>'
    +'<p>ใช้ <a href="#api-searchTemplates">ค้นหาโครงเอกสาร</a> สำหรับรายการและ <a href="#api-summarizeTemplateCatalog">ภาพรวมคลัง</a> สำหรับจำนวนโครง '
    +'ส่งกุญแจ API ของพื้นที่ทำงานใน <code>Authorization</code> ทุกคำขอ</p>'
    +'<ul><li><strong>ภาพรวมคลัง</strong> คืนจำนวนโครงทั้งหมด โครงที่มีรุ่นเผยแพร่ และโครงที่ยังไม่มีรุ่นเผยแพร่ '
    +'ตัวเลขนับตามขอบเขตสิทธิ์ดูรายการของการเชื่อมต่อ</li>'
    +'<li><strong>ค้นหาโครงเอกสาร</strong> ส่ง JSON ว่าง <code>{}</code> เพื่อเปิดหน้าแรกได้เลย '
    +'ใส่ <code>q</code> เพื่อค้นบางส่วนของชื่อหรือรหัสโครง ใส่ <code>isPublished</code> เพื่อกรองตามว่ามีรุ่นเผยแพร่หรือยัง '
    +'และใส่ <code>limit</code> ตั้งแต่ 1 ถึง 100 เพื่อกำหนดจำนวนต่อหน้า ค่าเริ่มต้นคือ 25</li>'
    +'<li><code>items</code> คืน <code>templateId</code>, <code>docKey</code>, <code>name</code> และ <code>isPublished</code> ต่อโครง '
    +'โครงที่มีรุ่นเผยแพร่แล้วและกำลังแก้ร่างถัดไปมี <code>isPublished: true</code></li>'
    +'<li>ส่งค่า <code>nextCursor</code> เป็น <code>cursor</code> พร้อมคำค้น ตัวกรอง และ <code>limit</code> เดิม '
    +'เมื่อเปลี่ยนค่าเหล่านี้ให้เริ่มหน้าแรก ค่า <code>null</code> หมายถึงครบแล้ว</li></ul>'
    + requests + '</section>';
}

async function documentWalkthrough() {
  const {docKey,data,sections}=JSON.parse(await readFile(file('../../examples/contents-sections-request.json'),'utf8'));
  const payload=JSON.stringify({data,sections},null,2);
  const command='curl --fail -X POST "<DOCUMENT_SERVICE_URL>/documents" '
    +'-H "Authorization: Bearer <DOCUMENT_TOKEN>" -H "Doc-Key: '+docKey+'" -H "Document-Version: 1" '
    +'-H "Accept: application/pdf" --form "payload=<payload.json;type=application/json" --output document.pdf';
  const snippet=(id,label,value)=>'<div class="snippet"><div class="snippet-head"><strong>'+escape(label)+'</strong>'
    +'<button type="button" class="copy" data-copy="'+id+'" aria-label="คัดลอก '+escape(label)+'">คัดลอก</button></div>'
    +'<pre id="'+id+'">'+escape(value)+'</pre></div>';
  return '<section id="documents" data-topic tabindex="-1"><h2>ออกเอกสารจากรุ่นที่เผยแพร่</h2>'
    +'<p>ใช้ URL จากหน้า API ของโครง และใส่โทเค็นที่ได้รับสำหรับออกเอกสาร ส่ง <code>Doc-Key</code> ด้วย <code>docKey</code> จากรายการโครง '
    +'และส่ง <code>Document-Version</code> ด้วย <code>apiVersion</code> จาก Schema เพื่อให้คำขอใช้รุ่นเดียวกัน</p>'
    +'<p>ตัวอย่างนี้ใช้โครง <code>'+escape(docKey)+'</code> รุ่น 1 เมื่อเผยแพร่โครงตัวอย่างแล้ว ให้บันทึก JSON เป็น <code>payload.json</code> '
    +'แล้วส่งเป็นส่วน <code>payload</code> ในคำขอ multipart ตัวแปรส่วนกลางอยู่ใน <code>data</code> '
    +'ตัวแปรรายส่วนอยู่ใน <code>sections[].data</code> กำหนด <code>instanceKey</code> ให้ต่างกันในแต่ละรายการ</p>'
    +snippet('documents-payload','JSON สำหรับออกเอกสาร',payload)
    +snippet('documents-command','คำสั่งออกเอกสาร',command)+'</section>';
}

export function registerGuide(app,pool,origin,{sharedTheme=false}={}) {
  for(const [name,type] of [['guide.css','text/css'],['guide.js','text/javascript'],['guide-schema.js','text/javascript'],['guide-navigation.js','text/javascript']]){
    app.get('/'+name,async(_,reply)=>reply.type(type).send(await readFile(file(name))));
  }
  async function context(req){
    const {items}=await listWorkspaces(pool,req.webDigest,process.env.PERMISSION_DOCUMENT_SCOPES==='1');
    const company=req.query.company;
    return {items,company,space:items.find(s=>company===undefined?s.kind==='personal':s.company===company)};
  }
  registerGuideExamples(app,pool,context);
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
    const label=s=>s.kind==='personal'?'พื้นที่ส่วนตัว':'บริษัท '+s.displayName;
    const menu=items.map(s=>'<option value="'+escape(urlFor('/guide.html',s.company))+'" '+(s===space?'selected':'')+'>'+escape(label(s))+'</option>').join('');
    const library=urlFor('/library.html',company)+(company?'&':'?')+'phase1=1';
    const doc=space?.canReadGuide?JSON.parse(await spec()):null;
    const operations=Object.entries(doc?.paths??{}).flatMap(([path,methods])=>Object.entries(methods).filter(([m])=>/^(get|put|post|delete|options|head|patch|trace)$/.test(m)).map(([method,op])=>({path,method:method.toUpperCase(),op})));
    const hasCatalog=operations.some(({op})=>op.operationId==='summarizeTemplateCatalog');
    const groups=new Map((doc?.tags??[]).map(tag=>[tag.name,[]]));
    for(const entry of operations){
      const category=entry.op.tags?.[0]??'ทั่วไป';
      if(!groups.has(category))groups.set(category,[]);
      groups.get(category).push(entry);
    }
    const anchor=({op,method,path})=>'api-'+(op.operationId??method+'-'+path);
    const links=[...groups].filter(([,entries])=>entries.length).map(([category,entries])=>
      '<small>'+escape(category)+'</small>'+entries.map(entry=>
        '<a class="nav" href="#'+escape(encodeURIComponent(anchor(entry)))+'"><span class="method">'+escape(entry.method)+'</span>'+escape(entry.op.summary??entry.path)+'</a>').join('')
    ).join('');
    let body='<h1>ยังไม่มีการเชื่อมต่อ</h1><p>เมื่อพื้นที่ส่วนตัวมีการเชื่อมต่อ รายการ API จะปรากฏที่นี่</p>';
    if(denied)body='<h1>คุณไม่มีสิทธิ์ดูคู่มือ API ในพื้นที่นี้</h1><p>ขอสิทธิ์จากผู้ดูแลบริษัท หรือเลือกพื้นที่อื่นด้านบน</p>';
    if(doc){
      const download='<details class="exports"><summary>ส่งออกคู่มือ</summary><a class="link" href="'+escape(urlFor('/guide/postman.json',company))+'">Postman Collection</a> · <a class="link" download="openapi.json" href="'+escape(urlFor('/guide/openapi.json',company))+'">OpenAPI JSON</a></details>';
      body='<section id="intro" data-topic><h1>การเชื่อมต่อ API กับ FlowDoc</h1>'
        +'<p>เก็บกุญแจ API ของพื้นที่ทำงาน (Workspace API Key) ไว้ในระบบหลังบ้าน และส่งใน <code>Authorization: Bearer &lt;API_KEY&gt;</code> '
        +'สำหรับอ่านคลังโครง รายละเอียด รุ่น และ Schema</p>'
        +'<p>เริ่มจาก <a href="#api-searchTemplates">ค้นหาโครงเอกสาร</a> แล้วเปิด <a href="#api-getTemplateInputSchema">Schema</a> เพื่อดูตัวแปรของรุ่นเผยแพร่ '
        +'เมื่อกรอกค่าแล้วให้ใช้ <a href="#documents">คำขอออกเอกสาร</a> ผ่าน <code>POST /documents</code> ด้วยโทเค็นสำหรับออกเอกสาร</p>'
        +'<p>ใช้ <a href="#api-listTemplateVersions">ดูรุ่นที่เผยแพร่</a> เมื่อต้องตรวจว่ามีรุ่นใดให้เลือก</p></section>';
      if(hasCatalog)body+=catalogWalkthrough();
      body+=await documentWalkthrough();
      for(const [category,entries] of groups){
        if(!entries.length)continue;
        body+='<h2 class="category">'+escape(category)+'</h2>';
        for(const entry of entries){
        const {op,path,method}=entry;
        const id=escape(anchor(entry)), prefix='sample-'+operations.indexOf(entry)+'-';
        const params=[...(doc.paths[path].parameters??[]),...(op.parameters??[])];
        const security=(op.security??doc.security??[]).flatMap(rule=>Object.keys(rule)).map(key=>doc.components?.securitySchemes?.[key]).filter(Boolean);
        const authHeaders=security.filter(s=>s.scheme==='bearer').map(()=>'Authorization: Bearer <API_KEY>');
        const fields=params.map(p=>'<div class="row"><code>'+escape(p.name)+'</code>'+escape(p.description??p.in)+'</div>').join('');
        const answers=Object.entries(op.responses).map(([status,r])=>{
          const media=r.content?.['application/json'];
          const schema=media?.schema;
          const sample=media?.example??schema?.example??(schema?.properties?Object.fromEntries(Object.entries(schema?.properties??{}).map(([k,p])=>[k,p.enum?.[0]??(k==='company'?company:p.format==='uuid'?'4919402a-77e1-456c-9979-36ab1bd72515':'…')])):schema);
          return '<details '+(status.startsWith('2')?'open':'')+'><summary>'+escape(status)+'</summary><p>'+escape(r.description)+'</p><button type="button" class="copy" data-copy="'+prefix+'response-'+escape(status)+'">คัดลอกตัวอย่าง</button><pre id="'+prefix+'response-'+escape(status)+'">'+escape(JSON.stringify(sample,null,2)??Object.keys(r.content??{}).join(', '))+'</pre></details>';
        }).join('');
        const url = new URL(path, origin);
        for(const p of params.filter(p=>p.in==='query' && p.required)){
          url.searchParams.set(p.name,p.example??p.schema?.example??'<value>');
        }
        const requestUrl=url.href.replace(/%7B([^/]+?)%7D/gi,(_,name)=>'<'+name+'>');
        const headers=[...authHeaders,...params.filter(p=>p.in==='header' && p.required).map(p=>p.name+': '+(p.example??p.schema?.example??'<'+(p.schema?.format??p.schema?.type??'value')+'>'))];
        const content=Object.entries(op.requestBody?.content??{})[0];
        if(content)headers.push('Content-Type: '+content[0]);
        const example=content?.[1]?.example??content?.[1]?.schema?.example??content?.[1]?.schema?.examples?.[0]??Object.values(content?.[1]?.examples??{})[0]?.value;
        const json=example===undefined?null:JSON.stringify(example);
        const quoted=json===null?null:"'"+json.replaceAll("'","'\\''")+"'";
        const command=['curl','-X',method,JSON.stringify(requestUrl),...headers.flatMap(h=>['-H',JSON.stringify(h)]),...(content?['--data-binary',quoted??'"@request-body"']:[])].join(' ');
        const copy=(id,label)=>'<button type="button" class="copy" data-copy="'+prefix+id+'" aria-label="'+label+'">'+label+'</button>';
        body+='<article data-topic tabindex="-1" id="'+id+'"><h3 class="operation-title">'+escape(op.summary??path)+'</h3><h4>ใช้ทำอะไร</h4><p>'+escape(op['x-overview'])+'</p><p>'+escape(op.description)+'</p>'
          +(op.operationId==='getTemplateInputSchema'?'<section id="schema-builder"><h2>ตัวแปรของรุ่นที่เผยแพร่</h2><label>โครงเอกสาร<select name="template"><option value="">เลือกโครงเอกสาร</option></select></label><p role="status"></p><div class="schema-result schema-table" hidden><table><thead><tr><th>ช่องข้อมูล</th><th>ชนิดค่า</th><th>ต้องส่งเมื่อไหร่</th></tr></thead><tbody></tbody></table></div></section>':'')
          +'<div class="path"><span class="method">'+escape(method)+'</span><code id="'+prefix+'endpoint">'+escape(requestUrl)+'</code>'+copy('endpoint','คัดลอก URL')+'</div>'
          +'<div class="cols"><section><h2>ส่งคำขอ</h2><p>คัดลอก cURL ไปวางใน Terminal หรือ Postman › Import › Raw text แล้วแทนค่าภายใน &lt; &gt; ด้วยค่าของคุณ</p>'
          +'<div class="snippet"><div class="snippet-head"><strong>cURL</strong>'+copy('command','คัดลอก cURL')+'</div><pre id="'+prefix+'command">'+escape(command)+'</pre></div>'
          +'<h2>ข้อมูลที่ต้องส่ง</h2>'+authHeaders.map(()=>'<div class="row"><code>Authorization</code>ใส่ Bearer ตามด้วยกุญแจของระบบลูกค้าที่ผู้ดูแลออกให้</div>').join('')+fields
          +(json?'<div class="snippet"><div class="snippet-head"><strong>Body · JSON</strong>'+copy('body','คัดลอก Body')+'</div><pre id="'+prefix+'body">'+escape(JSON.stringify(example,null,2))+'</pre></div>':content?'<p>ใส่ข้อมูลคำขอในไฟล์ request-body ตามชนิด '+escape(content[0])+'</p>':'')
          +'</section><section class="panel"><h2>ตัวอย่างคำตอบ</h2>'+answers+'</section></div></article>';
        }

      }
      body+=download;
    }
    const {rows:[user]}=await pool.query(`SELECT login FROM ${permissionAccounts} WHERE key_digest=$1`,[req.webDigest]);
    if(!user)return reply.code(401).send();
    const themeMeta=sharedTheme?'<meta name="flowdoc-account" content="'+escape(encodeURIComponent(user.login))+'">':'';
    const themeStyles=sharedTheme?'<link rel="stylesheet" href="/ui-colors.css">':'';
    const themeScript=sharedTheme?'<script type="module" src="/assets/flowdoc-ui-theme.js"></script>':'';
    return reply.code(denied?403:200).type('text/html; charset=utf-8').send(
      '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      +'<title>คู่มือ API · FlowDoc</title>'+themeMeta+themeStyles+'<link rel="stylesheet" href="/guide.css">'+themeScript
      +'<header><strong>FlowDoc</strong><select aria-label="เลือกพื้นที่">'+(!space?'<option selected disabled>เลือกพื้นที่</option>':'')+menu+'</select><small>บัญชี '+escape(user.login)+'</small></header>'
      +'<div class="shell"><div style="display:contents"><button class="mobile" aria-expanded="false" aria-controls="navigation">☰ สารบัญ API</button><aside class="closed" id="navigation"><b>คู่มือ API</b>'
      +(doc?'<a class="nav" href="#intro">เริ่มต้นเชื่อมต่อ</a>'+(hasCatalog?'<a class="nav" href="#catalog">อ่านคลังโครง</a>':'')
        +'<a class="nav" href="#documents">ออกเอกสาร</a>'+links:'')
      +'<hr><a class="link" href="'+escape(space?library:'/library.html?phase1=1')+'">กลับคลังโครงเอกสาร</a></aside></div>'
      +'<main><small>'+escape(space?label(space):'พื้นที่ทำงาน')+' / คู่มือ API</small>'+body+'</main></div>'
      +'<script defer src="/guide.js"></script><script defer src="/guide-schema.js"></script></html>');
  });
}
