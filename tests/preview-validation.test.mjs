import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import {registerCompanyPreview} from '../trials/permission/company-preview.mjs';

const mocks=vi.hoisted(()=>({
  get:vi.fn(),validate:vi.fn(),read:vi.fn(),verify:vi.fn(),resolve:vi.fn(),identity:vi.fn()
}));
vi.mock('../dist/authoring/service.js',()=>({createAuthoring:()=>({get:mocks.get})}));
vi.mock('../dist/fonts/snapshot.js',()=>({rendererIdentity:{version:'test'}}));
vi.mock('../dist/fonts/retention.js',()=>({readReferences:mocks.read,verifyReferences:mocks.verify}));
vi.mock('../dist/fonts/readiness.js',()=>({resolveFontReadiness:mocks.resolve}));
vi.mock('../trials/permission/company-library.mjs',()=>({documentAccess:vi.fn()}));
vi.mock('../trials/permission/scope-editor.mjs',()=>({ownerQuery:'test'}));
vi.mock('@flowdoc/core',()=>({validateTemplate:mocks.validate}));

const id='22222222-2222-4222-8222-222222222222',docKey='saved';
const draft={templateId:id,docKey,revision:7,fingerprint:'server',state:'ready',definition:{templateId:id,docKey}};
const payload={expectedRevision:7,fingerprint:'server',firstPage:true,trial:{data:{},images:[],sections:[]}};
const personal='/api/editor-phase1/drafts/'+id,company='/api/companies/test/drafts/'+id;
const invalid={ok:false,issues:[{code:'INVALID_TEMPLATE',path:'definition'}]};
let app,pool;
const post=(url,body={})=>app.inject({url,method:'POST',payload:{...payload,...body}});
beforeEach(()=>{
  vi.resetAllMocks();
  pool={query:vi.fn().mockResolvedValue({rows:[]})};
  mocks.identity.mockResolvedValue({principal:'personal:test'});
  mocks.get.mockResolvedValue({ok:true,value:draft});
  mocks.read.mockResolvedValue({definitionFingerprint:'server'});
  mocks.resolve.mockResolvedValue({snapshot:{legacy:[],bindings:[{faceId:'face'}]}});
  mocks.validate.mockReturnValue(invalid);
  app=Fastify();
  registerCompanyPreview(app,pool,undefined,mocks.identity);
});
afterEach(async()=>{await app.close()});

it.each([personal,company])('uses only the saved preview returned by get on %s',async base=>{
  const res=await post(base+'/preview',{definition:{untrusted:true}});
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({firstPage:true,fingerprint:'server',revision:7});
  expect(mocks.validate).not.toHaveBeenCalled();
  expect(mocks.verify).toHaveBeenCalledWith(draft.definition,'server',{definitionFingerprint:'server'});
  expect(mocks.resolve.mock.calls[0].slice(1,3)).toEqual([draft.definition,'server']);
  mocks.get.mockResolvedValueOnce({ok:false,issues:[{code:'TEMPLATE_NOT_FOUND'}]});
  expect((await post(base+'/preview',{firstPage:false})).statusCode).toBe(404);
  expect(mocks.get.mock.calls).toEqual([[id,false],[id,true]]);
  expect(mocks.resolve).toHaveBeenCalledTimes(1);
});
it('still checks identity, revision, fingerprint and font references for every request',async()=>{
  const url=personal+'/preview';
  mocks.identity.mockResolvedValueOnce(null);
  expect((await post(url)).statusCode).toBe(401);
  expect((await post(url,{expectedRevision:6})).statusCode).toBe(409);
  expect((await post(url,{fingerprint:'old'})).statusCode).toBe(409);
  mocks.verify.mockImplementationOnce(()=>{throw Error('changed references');});
  expect((await post(url)).statusCode).toBe(422);
  mocks.resolve.mockResolvedValueOnce({});
  expect((await post(url,{firstPage:false})).statusCode).toBe(422);
  expect(mocks.identity).toHaveBeenCalledTimes(5);
  expect(mocks.get).toHaveBeenCalledTimes(4);
  expect(mocks.resolve).toHaveBeenCalledTimes(1);
});
it('rejects empty drafts via the original validation path',async()=>{
  mocks.get.mockResolvedValueOnce({ok:true,value:{...draft,revision:0,state:'empty',definition:null,fingerprint:null}});
  const res=await post(personal+'/preview',{expectedRevision:0,fingerprint:null});
  expect(res.statusCode).toBe(422);
  expect(mocks.validate).toHaveBeenCalledWith(null);
});
it.each([personal+'/export',company+'/working-preview'])('keeps validation on %s',async url=>{
  const definition={templateId:id,docKey,edited:true};
  const res=await post(url,{definition});
  expect(res.statusCode).toBe(422);
  expect(mocks.get).toHaveBeenCalledWith(id,false);
  expect(mocks.validate).toHaveBeenCalledWith(url.endsWith('/export')?draft.definition:definition);
  expect(mocks.resolve).not.toHaveBeenCalled();
});
it('checks changed working drafts against their new fingerprint and keeps the original references',async()=>{
  mocks.validate.mockReturnValueOnce({ok:true,value:{fingerprint:'edited'}});
  mocks.resolve.mockResolvedValueOnce({});
  const definition={templateId:id,docKey,edited:true};
  expect((await post(company+'/working-preview',{definition})).statusCode).toBe(422);
  expect(mocks.verify).toHaveBeenCalledWith(draft.definition,'server',{definitionFingerprint:'server'});
  expect(mocks.resolve.mock.calls[0].slice(1,4)).toEqual([definition,'edited',{definitionFingerprint:'edited'}]);
});
