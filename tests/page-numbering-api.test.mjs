import {generationJobsRead} from '../dist/jobs/column-projection.js';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {isolatedDatabase} from './isolatedDatabase.mjs';
import {migrate} from '../dist/db/migrate.js';
import {importCurrent,loadCurrent,saveCurrent} from '../dist/templates/current.js';
import {publishCurrent} from '../dist/templates/publish.js';
import {loadTemplate} from '../dist/templates/registry.js';
import {createUploads} from '../dist/uploads/service.js';
import {readUploadConfig} from '../dist/uploads/config.js';
import {createResourceFiles} from '../dist/storage/resource-files.js';
import {createPdfFiles} from '../dist/storage/pdf-files.js';
import {createOutputs} from '../dist/storage/outputs.js';
import {startProcessor} from '../dist/jobs/processor.js';
import {createServer} from '../dist/http/server.js';
const db=isolatedDatabase(),ok=r=>{expect(r.ok,JSON.stringify(r)).toBe(true);return r.value;};
const fixture=()=>JSON.parse(readFileSync('examples/page-numbering-template.json','utf8'));
let app,processor,uploads,root;
beforeAll(async()=>{
 await db.setup();ok(await migrate(db.pool));const t=fixture();t.sections[1].inputSchema.fields.title={type:'string',required:true};for(const section of t.sections){section.header.inputSchema.fields.photo={type:'image'};section.header.fragment.rootIds.push('image');section.header.fragment.nodes.image={id:'image',type:'image',props:{width:{value:40,unit:'pt'},height:{value:30,unit:'pt'},source:{scope:'header',key:'photo'}}};}ok(await importCurrent(db.pool,JSON.stringify(t)));ok(await publishCurrent(db.pool,{templateId:t.templateId,requestId:'v1'}));
 root=await mkdtemp(join(tmpdir(),'sections-api-'));const resources=await createResourceFiles(join(root,'staging')),files=await createPdfFiles(join(root,'pdf')),config=readUploadConfig({});
 uploads=createUploads({pool:db.pool,files:resources,config});processor=await startProcessor({pool:db.pool,files,policy:{retain:true,ttlHours:24,tempHours:24},resources:{files:resources,config}});
 app=createServer({pool:db.pool,uploads,outputs:createOutputs(db.pool,files,24),isReady:()=>true,imagesEnabled:true});
});
afterAll(async()=>{await app?.close();await processor?.stop();await uploads?.stop();await db.close();if(root)await rm(root,{recursive:true,force:true});});
async function upload(){
 const b=await sharp({create:{width:800,height:400,channels:3,background:'#2870a0'}}).jpeg().toBuffer();
 const u=ok((await app.inject({method:'POST',url:'/uploads',payload:{requestKey:randomUUID(),items:[{key:'photo',source:'upload',mediaType:'image/jpeg',byteSize:b.length}]}})).json());
 expect((await app.inject({method:'PUT',url:`/uploads/${u.uploadId}/items/${u.items[0].resourceId}/content`,headers:{'content-type':'application/octet-stream'},payload:b})).statusCode).toBe(200);
 ok((await app.inject({method:'POST',url:`/uploads/${u.uploadId}/finalize`})).json());return u;
}

const request=()=>JSON.parse(readFileSync('examples/page-numbering-request.json','utf8'));
async function waitJob(id){let view;for(let i=0;i<400;i++){view=ok((await app.inject('/jobs/'+id)).json());if(['succeeded','failed'].includes(view.status))break;await new Promise(r=>setTimeout(r,25));}return view;}
it('returns scoped contracts without graphs and retains old published labels',async()=>{
 const url='/templates/page-numbering/contract?version=1',before=ok((await app.inject(url)).json());expect(before.sections.map(s=>s.sectionKey)).toEqual(['S0001','S0002','S0003']);expect(before.sections[0].header.fields.photo.type).toBe('image');expect(JSON.stringify(before)).not.toContain('rootIds');expect(JSON.stringify(before)).not.toContain('system-page-field');expect(JSON.stringify(before)).not.toContain('page.current');
 let current=ok(await loadCurrent(db.pool,'4ce9dcfe-10d7-5a36-82ec-fc2f3f2b6fd3'));current.sections[0].label='renamed';ok(await saveCurrent(db.pool,current,current.revision));ok(await publishCurrent(db.pool,{templateId:current.templateId,requestId:'new'}));expect(ok((await app.inject(url)).json())).toEqual(before);
});
it('rejects mixed and sole unknown sections with no new jobs and precise required paths',async()=>{
 const before=(await db.pool.query(`SELECT count(*) FROM ${generationJobsRead} AS generation_jobs`)).rows[0].count;
 for(const sections of [[{sectionKey:'typo',instanceKey:'unknown'}],[{sectionKey:'S0001',instanceKey:'known',data:{}},{sectionKey:'typo',instanceKey:'unknown'}]]){const r=request();r.sections=sections;const res=await app.inject({method:'POST',url:'/jobs',payload:r});expect(res.statusCode,res.body).toBe(422);expect(res.json().issues.some(i=>i.code==='SECTION_KEY_UNKNOWN'&&i.path.endsWith('.sectionKey'))).toBe(true);}
 const missing=request();missing.sections[1].data={};const response=await app.inject({method:'POST',url:'/jobs',payload:missing});expect(response.statusCode).toBe(422);expect(response.json().issues.some(i=>i.path==='sections[1].data.title')).toBe(true);
 expect((await db.pool.query(`SELECT count(*) FROM ${generationJobsRead} AS generation_jobs`)).rows[0].count).toBe(before);
});
it('reloads direct and staged scoped requests, claims each section image and leaves originals unchanged',async()=>{
 for(const staged of [false,true]){const r=request();r.version=1;r.sections.reverse();
 if(staged){const resources=[];const u=await upload();resources.push(u);r.uploadId=u.uploadId;for(const key of Object.keys(r.sections))r.sections[key].header={name:'band '+key,photo:u.items[0].resourceId};}
 const res=await app.inject({method:'POST',url:'/jobs',payload:r});expect(res.statusCode,res.body).toBe(202);const id=ok(res.json()).jobId,view=await waitJob(id);expect(view.status,JSON.stringify(view)).toBe('succeeded');const pdf=await app.inject('/jobs/'+id+'/pdf');expect(pdf.statusCode).toBe(200);expect(pdf.rawPayload.subarray(0,5).toString()).toBe('%PDF-');if(staged)expect(pdf.rawPayload.toString('latin1')).toContain('/Subtype /Image');
 expect((await db.pool.query(`SELECT original_input FROM ${generationJobsRead} AS generation_jobs WHERE id=$1`,[id])).rows[0].original_input).toEqual(r);
 }
},30000);
it('rejects caller page values and fails overflow without publishing a PDF',async()=>{
 const generate=async(r)=>{const res=await app.inject({method:'POST',url:'/jobs',payload:r});expect(res.statusCode,res.body).toBe(202);const id=ok(res.json()).jobId;return {id,view:await waitJob(id),pdf:await app.inject('/jobs/'+id+'/pdf')};};
 const clean=request();clean.version=1;const forged=structuredClone(clean);for(const s of Object.values(forged.sections)){s.data.current='9999';s.data.total='9999';}
 const a=await generate(clean);expect(a.view.status).toBe('succeeded');const count=(await db.pool.query(`SELECT count(*) FROM ${generationJobsRead} AS generation_jobs`)).rows;const bad=await app.inject({method:'POST',url:'/jobs',payload:forged});expect(bad.statusCode).toBe(422);expect(bad.json().issues.every(i=>i.code==='INVALID_DATA')).toBe(true);expect((await db.pool.query(`SELECT count(*) FROM ${generationJobsRead} AS generation_jobs`)).rows).toEqual(count);
 const current=ok(await loadCurrent(db.pool,'4ce9dcfe-10d7-5a36-82ec-fc2f3f2b6fd3'));for(const section of current.sections)for(const n of Object.values(section.payload.header.fragment.nodes))for(const c of n.children??[])if(c.type==='system-page-field')c.width={value:0.01,unit:'pt'};
 ok(await saveCurrent(db.pool,current,current.revision));const published=ok(await publishCurrent(db.pool,{templateId:current.templateId,requestId:'narrow'}));const r=request();r.version=published.version;const failed=await generate(r);expect(failed.view.status,JSON.stringify(failed.view)).toBe('failed');expect(failed.pdf.statusCode).not.toBe(200);
},30000);
it('rejects corrupted prepared section input on worker reload',async()=>{
 await processor.stop();processor=undefined;const res=await app.inject({method:'POST',url:'/jobs',payload:request()});expect(res.statusCode).toBe(202);const accepted=ok(res.json()).jobId;
 await expect(db.pool.query("UPDATE generation_jobs SET gj_prepared_input=jsonb_set(gj_prepared_input,'{sections,0,data,title}','\"FORGED\"') WHERE gj_id=$1",[accepted])).rejects.toBeDefined();
 const id=(await db.pool.query("INSERT INTO generation_jobs(gj_id,gj_template_version_id,gj_original_input,gj_prepared_input,gj_warnings_json,gj_skipped_indices) SELECT uuidv7(),gj_template_version_id,gj_original_input,jsonb_set(gj_prepared_input,'{sections,0,data,title}','\"FORGED\"'),gj_warnings_json,gj_skipped_indices FROM generation_jobs WHERE gj_id=$1 RETURNING gj_id AS id",[accepted])).rows[0].id;

 processor=await startProcessor({pool:db.pool,files:await createPdfFiles(join(root,'pdf')),policy:{retain:true,ttlHours:24,tempHours:24},resources:{files:await createResourceFiles(join(root,'staging')),config:readUploadConfig({})}});expect((await waitJob(id)).status).toBe('failed');expect((await app.inject('/jobs/'+id+'/pdf')).statusCode).not.toBe(200);
},30000);
