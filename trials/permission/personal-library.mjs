import {cachePreviewAsset,previewEngineType} from './preview-static-cache.mjs';
import {personalLayoutCapabilities} from './personal-body-columns.mjs';
import {readPersonalDraft} from './personal-draft-open.mjs';
import {permissionAccounts} from './permission-identity.mjs';
import {companyPreviewReady} from './company-preview.mjs';
import {fontCatalog} from '../../dist/fonts/catalog.js';
import {ownerQuery,createGrant} from './scope-editor.mjs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createAuthoring} from '../../dist/authoring/service.js';
import {registerCompanyLibrary,documentAccess} from './company-library.mjs';

export async function registerLibrary(app,pool,options={}){
  const dist=options.editorDist??process.env.PERSONAL_EDITOR_DIST;
  const ui=options.webRoot??process.env.PERMISSION_WEB_ROOT;
  async function identity(req){
    const {rows:[user]}=await pool.query(`SELECT account_id,login FROM ${permissionAccounts} WHERE key_digest=$1`,[req.webDigest]);
    return user && {accountId:user.account_id,principal:'personal:'+user.account_id,login:user.login};
  }
  const editorRoute=/^\/api\/(?:editor-phase1|companies\/:company)\/drafts(?:\/:id(?:\/(?:structure|access|preview|preview-view|working-preview|export)|\/preview-runs\/:run\/assets\/:asset)?)?$/;
  app.addHook('preHandler',async(req,reply)=>{
    const expected=req.headers['x-flowdoc-editor-account'];
    if(expected===undefined||!editorRoute.test(req.routeOptions.url))return;
    if((await identity(req))?.accountId!==expected)return reply.code(401).send();
  });
  registerCompanyLibrary(app,pool,{...options,personalIdentity:identity});
  for(const [url,file,type] of [['/','personal-login.html','text/html'],['/app.js','personal.js','text/javascript'],['/permission-history.mjs','permission-history.mjs','text/javascript'],['/team-tag-removal.js','team-tag-removal.js','text/javascript'],['/app.css','app.css','text/css'],['/company-offboarding.js','company-offboarding.js','text/javascript']]){
    app.get(url,async(_,reply)=>reply.type(type).send(await readFile(join(ui,file))));
  }
  app.get('/api/personal/me',async(req,reply)=>{
    const user=await identity(req);return user?{login:user.login}:reply.code(401).send();
  });
  for(const page of ['library.html','phase1-editor.html']){
    app.get('/'+page,async(req,reply)=>{
      const user=await identity(req);if(!user)return reply.code(401).send();
      if(page==='library.html' && req.query.phase1!=='1'){
        const url=new URL(req.url,'http://localhost');url.searchParams.set('phase1','1');
        return reply.redirect(url.pathname+url.search);
      }
      if(page==='phase1-editor.html'&&req.query.company&&req.query.new==='1'){
        if(process.env.PERMISSION_DOCUMENT_SCOPES!=='1'||(!(await pool.query(ownerQuery,[req.query.company,req.webDigest])).rowCount&&!(await pool.query(createGrant,[req.webDigest,req.query.company])).rowCount))return reply.code(403).send();
      }
      if(page==='phase1-editor.html' && req.query.id!==undefined){
        const submission=req.query.view==='preview'&&typeof req.query.submission==='string'&&typeof req.query.template==='string';
        const id=submission?req.query.template:req.query.id;
        const allowed=submission
          ? await pool.query(`SELECT 1 FROM editor_embed_review_submissions s
              JOIN editor_embed_review_sources e ON e.submission_id=s.submission_id
              JOIN workspaces w ON w.ws_id=e.workspace_id
              JOIN perm_owners o ON o.po_template_id=e.template_id AND o.po_customer=w.ws_legacy_workspace_key
              WHERE o.po_customer=$2 AND o.po_trashed_at IS NULL AND e.template_id=$3
                AND s.submission_id::text=$4 AND s.draft_id=$5
                AND ${documentAccess('read','$3')} AND ${documentAccess('review','$3')}`,
            [req.webDigest,req.query.company??null,id,req.query.submission,req.query.id])
          : req.query.company!==undefined
          ? await pool.query(`SELECT 1 FROM perm_owners WHERE po_template_id=$3 AND po_customer=$2 AND ${documentAccess(req.query.view==='paper'&&req.query.version?'versions':'read','$3')}
            `,[req.webDigest,req.query.company,id])
          : await pool.query('SELECT 1 FROM authoring_templates WHERE at_principal=$1 AND at_template_id=$2',[user.principal,req.query.id]);
        if(!allowed.rowCount)return reply.code(404).type('text/plain; charset=utf-8').send('ไม่พบโครงเอกสารในพื้นที่นี้');
      }
      let html=await readFile(join(dist,page),'utf8');
      if(!req.query.company&&process.env.PERMISSION_DOCUMENT_SCOPES==='1'&&await companyPreviewReady()){
        html=html.replace('<head>','<head><meta name="flowdoc-personal-preview" content="1">');
      }
      if(page==='library.html'){
        html=html.replace('</body>','<script type="module" src="/guide-navigation.js"></script></body>');
        html=html.replace('<head>',`<head><meta name="flowdoc-account" content="${encodeURIComponent(user.login)}">
          <style>html:has(#catalog-start) body>:not(#catalog-start){display:none!important}
          #catalog-start{margin:0;color:var(--ink);font:inherit}
          #catalog-start header{padding:16px 22px;background:var(--header,#123e35);color:white;font:bold 22px system-ui}
          #catalog-start p{margin:32px}</style>`)
          .replace(/(<body\b[^>]*>)/i,'$1<div id="catalog-start" role="status"><header>FlowDoc</header><p>กำลังเปิดคลังโครงเอกสาร…</p></div>');
      }else{
        if(req.query.view!=='paper')html=html.replace('<head>',`<head><meta name="flowdoc-editor-account" content="${encodeURIComponent(user.accountId)}"><meta name="flowdoc-editor-login" content="${encodeURIComponent(user.login)}">`);
        if(req.query.view!=='paper'&&typeof req.query.company==='string'&&(req.query.id!==undefined||req.query.new==='1')){
          const {rows:[space]}=await pool.query('SELECT ws_display_name FROM workspaces WHERE ws_legacy_workspace_key=$1',[req.query.company]);
          if(space)html=html.replace('<head>',`<head><meta name="flowdoc-workspace-name" content="${encodeURIComponent(space.ws_display_name)}">`);
        }
        if(req.query.company&&req.query.new==='1')html=html.replace('<head>','<head><meta name="flowdoc-cell-rules" content="1">');
        if(req.query.company&&req.query.new==='1'&&await companyPreviewReady()){
          html=html.replace('<head>','<head><meta name="flowdoc-working-preview" content="1">');
        }
        if(req.query.company&&req.query.view==='paper'){
          html=html.replace('<head>','<head><meta name="flowdoc-company-paper-access" content="1">');
        }
        html=html.replace('จัดการโครง UAT · FlowDoc','โครงเอกสาร · FlowDoc')
          .replace('UAT · ฉบับทดสอบ · จัดโครง','กำลังเปิดโครงเอกสาร');
      }
      return reply.type('text/html').send(html.replace('</body>','<script type="module" src="/app.js"></script></body>'));
    });
  }
  const types={js:'text/javascript',css:'text/css',woff2:'font/woff2',ttf:'font/ttf',png:'image/png',wasm:'application/wasm'};
  for(const folder of ['assets','wasm','library-covers']){
    app.get('/'+folder+'/:file',async(req,reply)=>{
      const file=req.params.file,ext=file.split('.').pop();
      if(!/^[A-Za-z0-9._-]+$/.test(file)||!Object.hasOwn(types,ext))return reply.code(404).send();
      try{
        const bytes=await readFile(join(dist,folder,file));
        if(folder==='assets')cachePreviewAsset(req,reply,bytes);
        return reply.type(types[ext]).send(bytes);
      }catch{return reply.code(404).send();}
    });
  }
  app.get('/worker-engine/:file',async(req,reply)=>{
    const type=req.params.file==='THIRD-PARTY-NOTICES.txt'?'text/plain':previewEngineType(req.params.file);
    if(!type)return reply.code(404).send();
    try{
      const bytes=await readFile(join(dist,'worker-engine',req.params.file));
      cachePreviewAsset(req,reply,bytes);
      return reply.type(type).send(bytes);
    }
    catch{return reply.code(404).send();}
  });
  for(const file of ['ui-colors.css','font-300.ttf','font-400.ttf','flowdoc-sample.png']){
    app.get('/'+file,async(_,reply)=>reply.type(types[file.split('.').pop()]).send(await readFile(join(dist,file))));
  }
  const api='/api/editor-phase1';
  const columns=await personalLayoutCapabilities(dist,companyPreviewReady);
  function advertiseColumns(reply){
    if(columns)reply.header('X-FlowDoc-Body-Columns','1');
    if(columns?.tablePosition)reply.header('X-FlowDoc-Table-Position','1');
    if(columns?.columnTables)reply.header('X-FlowDoc-Column-Tables','1');
  }
  app.get(api+'/fonts',async(_,reply)=>{
    if(process.env.PERMISSION_DOCUMENT_SCOPES!=='1')
      return reply.type('application/json').send(await readFile(process.env.PERSONAL_FONT_CATALOG));
    const value=await fontCatalog(pool);
    advertiseColumns(reply);
    return {ok:true,value};
  });
  app.get(api+'/catalog',async(req,reply)=>{
    const user=await identity(req);if(!user)return reply.code(401).send();
    const {rows}=await pool.query(`SELECT t.tpl_id AS "templateId", t.tpl_doc_key AS "docKey",t.tpl_name AS name,NULL::text AS description,
      c.tc_revision AS revision,t.tpl_updated_at AS "updatedAt" FROM authoring_templates a JOIN templates t ON t.tpl_id=a.at_template_id
      JOIN template_current c ON c.tc_template_id=t.tpl_id WHERE a.at_principal=$1 ORDER BY t.tpl_updated_at DESC,t.tpl_id`,[user.principal]);
    return {items:rows};
  });
  for(const [method,path,operation] of [['POST','/drafts','createInitial'],['GET','/drafts/:id','get'],['PUT','/drafts/:id/structure','save']]){
    app.route({method,url:api+path,async handler(req,reply){
      const user=await identity(req);if(!user)return reply.code(401).send();
      const service=createAuthoring(pool,user.principal,{imagesEnabled:false,maxOutstanding:1});
      const trial=process.env.FLOWDOC_PERSONAL_ROW_TRIAL==='1'?{pool,principal:user.principal}:undefined;
      const result=operation==='createInitial'?await service.createInitial(req.body):
        operation==='get'?await readPersonalDraft(service,req.params.id,req.headers,trial):
        trial&&req.body?.edits?await service.saveTableText(req.params.id,req.body,req.headers['x-flowdoc-row-ack']==='1'):
        await service.save(req.params.id,req.body);
      if(operation==='get'&&result.ok){
        advertiseColumns(reply);
        reply.header('Cache-Control','private, no-store');
        if(result.gzip)reply.header('Content-Encoding','gzip');
        if(result.serialized!==undefined)return reply.type('application/json; charset=utf-8').send(result.serialized);
      }
      const code=result.issues?.[0]?.code;
      return reply.code(result.ok?(method==='POST'?201:200):code==='TEMPLATE_NOT_FOUND'?404:code==='STORAGE_FAILED'?503:code==='STALE_CURRENT'||code==='TEMPLATE_IDENTITY_CONFLICT'?409:422).send(result);
    }});
  }
}
