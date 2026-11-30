import {createHash,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import Fastify from 'fastify';
import {Pool} from 'pg';
import {registerTagManagement} from './tag-management.mjs';

const app=Fastify({logger:false,bodyLimit:process.env.PERMISSION_PERSONAL_LIBRARY==='1'?2097152:8192});
const pool=new Pool({connectionString:process.env.PERMISSION_TRIAL_DATABASE_URL});
const impactDemo=process.env.PERMISSION_IMPACT_DEMO==='1';
const personal=process.env.PERMISSION_PERSONAL_LIBRARY==='1';
const port=Number(process.env.PERMISSION_TRIAL_PORT || (personal?5420:impactDemo?5419:5418)), origin='http://127.0.0.1:'+port;
const cookieName=personal?(port===5420?'flowdoc_personal_lab':'flowdoc_personal_lab_'+port):impactDemo?'flowdoc_impact_lab':'flowdoc_perm_lab';
const sessions=new Map();
const derive=promisify(scrypt);
const hash=s=>createHash('sha256').update(s).digest('hex');
const ttl=30*60*1000;
const cookie=(value,age)=>cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age;
let attempts=0, windowEnd=0;
app.decorateRequest('webDigest',null);
app.addHook('onRequest',async(req,reply)=>{
  // The layout worker compiles the pinned WASM text engine in its own context.
  const workerScript=personal&&/^\/assets\/preview-layout-worker-[\w-]+\.js$/.test(req.url);
  reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
    .header('Content-Security-Policy',(personal?"style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; ":"")+(workerScript?"script-src 'self' 'wasm-unsafe-eval'; ":"")+"default-src 'self'; frame-ancestors "+(personal&&req.url.startsWith('/phase1-editor.html?')?"'self'":"'none'")+"; form-action 'self'; base-uri 'none'");
  if(req.headers.host!=='127.0.0.1:'+port || (!['HEAD','GET'].includes(req.method)&&req.headers.origin!==origin && !(personal && req.routeOptions.config.companyApi===true && !req.headers.origin))) return reply.code(403).send();
  if(personal && req.routeOptions.config.companyApi === true) return;
  if((!personal && req.url==='/') || ['/app.css','/app.js','/login'].includes(req.url)) return;
  const match=new RegExp('(?:^|; *)'+cookieName+'=([a-f0-9]{64})(?:;|$)').exec(req.headers.cookie??'');
  const sessionId=match&&hash(match[1]);
  const session=sessions.get(sessionId);
  if(!session||session.until<=Date.now()){
    if(personal && req.method==='GET' && req.url.split('?')[0]==='/guide.html'){
      const company=typeof req.query.company==='string'?req.query.company.slice(0,80):'';
      return reply.header('Set-Cookie',cookieName+'_guide='+encodeURIComponent(company)+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=300').redirect('/');
    }
    if(personal && req.url==='/') return;
    if(personal && req.method==='GET' && req.url.split('?')[0].endsWith('.html'))return reply.redirect('/');
    return reply.code(401).send();
  }
  req.webDigest=session.digest;
  const pendingGuide=req.headers.cookie?.match(new RegExp('(?:^|; *)'+cookieName+'_guide=([^;]*)'));
  if(personal && pendingGuide && req.url.split('?')[0]==='/library.html'){
    return reply.header('Set-Cookie',cookieName+'_guide=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')
      .redirect('/guide.html'+(pendingGuide[1]?'?company='+encodeURIComponent(decodeURIComponent(pendingGuide[1])):''));
  }
  if(personal && req.url==='/')return reply.redirect('/library.html?phase1=1');
  if(req.url==='/logout') sessions.delete(sessionId);
});
if(personal){
  const {registerLibrary}=await import('./personal-library.mjs');
  const {registerCompanySpaces}=await import('./company-spaces.mjs');
  await registerLibrary(app,pool);
  registerCompanySpaces(app,pool);
  if(process.env.PERMISSION_DOCUMENT_SCOPES==='1'){
    const {registerWorkspaceApiKeys}=await import('./workspace-api-keys.mjs');
    registerWorkspaceApiKeys(app,pool);
  }
  const {registerGuide}=await import('./guide.mjs');
  const {registerEzySuiteContext}=await import('../../dist/http/ezysuite-context.js');
  app.register(async routes=>{
    routes.addHook('onRoute',route=>{route.config={...route.config,companyApi:true};});
    const image=process.env.FLOWDOC_TRIAL_PDF_IMAGE;
    const renderer=image?(await import('./company-pdf-renderer.mjs')).companyPdfRenderer(image):undefined;
    registerEzySuiteContext(routes,pool,renderer);
  });
  registerGuide(app,pool,origin);
}
if(!personal) for(const [url,file,type] of [['/','index.html','text/html'],['/app.js','app.js','text/javascript'],['/app.css','app.css','text/css']]){
  app.get(url,async(_req,reply)=>reply.type(type).send(await readFile(join(process.env.PERMISSION_WEB_ROOT,file))));
}
app.post('/login',async(req,reply)=>{
  if(Date.now()>windowEnd){attempts=0;windowEnd=Date.now()+60000;}
  if(++attempts>25) return reply.code(429).send();
  const {login,password}=req.body??{};
  if(typeof login!=='string'||typeof password!=='string'||password.length>256)return reply.code(401).send();
  const {rows:[account]}=await pool.query('SELECT pwa_salt AS salt,pwa_verifier AS verifier,pwa_key_digest AS key_digest FROM perm_web_accounts WHERE pwa_login=$1',[login]);
  const proof=await derive(password,account?.salt??'unavailable-account',32);
  if(!account||!timingSafeEqual(account.verifier,proof)) return reply.code(401).send();
  for(const [id,session] of sessions) if(session.until<=Date.now())sessions.delete(id);
  const secret=randomBytes(32).toString('hex');
  sessions.set(hash(secret),{digest:account.key_digest,until:Date.now()+ttl});
  return reply.header('Set-Cookie',cookie(secret,ttl/1000)).code(204).send();
});
app.post('/logout',async(_req,reply)=>reply.header('Set-Cookie',cookie('',0)).code(204).send());
registerTagManagement(app,pool,req=>req.webDigest);
if(impactDemo){
  const {registerRemoval}=await import('./impact.mjs');
  registerRemoval(app,pool,req=>req.webDigest);
  for(const [url,file,type] of [['/tag-editor','tag-editor.html','text/html'],['/tag-editor.js','tag-editor.js','text/javascript']]){
    app.get(url,async(_req,reply)=>reply.type(type).send(await readFile(join(process.env.PERMISSION_WEB_ROOT,file))));
  }
}
if(!personal) app.get('/team',async(req,reply)=>{
  const {rows:[me]}=await pool.query(`SELECT k.pk_actor AS actor,k.pk_provider AS provider,k.pk_customer AS customer,coalesce(m.pmk_assign_tags,false) AS manager
    FROM perm_keys k LEFT JOIN perm_management_keys m ON m.pmk_digest=k.pk_digest WHERE k.pk_digest=$1`,[req.webDigest]);
  if(!me)return reply.code(401).send();
  const args=[me.provider,me.customer];
  const {rows:members}=await pool.query(`SELECT m.pm_actor AS actor, ARRAY(SELECT a.pas_tag FROM perm_assignments a
    WHERE a.pas_provider=m.pm_provider AND a.pas_actor=m.pm_actor AND a.pas_customer=$2 ORDER BY a.pas_tag) tags,
    ARRAY(SELECT DISTINCT d.pd_action FROM perm_assignments a JOIN perm_tag_actions g
      ON (g.pta_provider,g.pta_tag)=(a.pas_provider,a.pas_tag)
      JOIN perm_delegations d ON (d.pd_provider,d.pd_customer,d.pd_action)=(a.pas_provider,a.pas_customer,g.pta_action)
      WHERE a.pas_provider=m.pm_provider AND a.pas_actor=m.pm_actor AND a.pas_customer=$2 ORDER BY d.pd_action) actions
    FROM perm_members m WHERE m.pm_provider=$1 AND ($3 OR m.pm_actor=$4) ORDER BY m.pm_actor`,[...args,me.manager,me.actor]);
  const {rows:tags}=me.manager?await pool.query(`SELECT g.pta_tag AS tag, bool_and(a.paa_action IS NOT NULL) AS allowed
    FROM perm_tag_actions g LEFT JOIN perm_assignable_actions a ON a.paa_provider=g.pta_provider AND a.paa_actor=$3
    AND a.paa_customer=$2 AND a.paa_action=g.pta_action WHERE g.pta_provider=$1 GROUP BY g.pta_tag ORDER BY g.pta_tag`,[...args,me.actor]):{rows:[]};
  return {me,members,tags,impactEditor:impactDemo&&(me.manager||me.actor==='Owner')};
});
await app.listen({host:'127.0.0.1',port});
