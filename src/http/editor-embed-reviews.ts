import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod/v4';
import {approveEmbedSubmission,listEmbedSubmissions,readEmbedSubmission,type ReviewMetadata,type ReviewSnapshot} from '../authoring/embed-submissions.js';
import {transaction} from '../db/connection.js';

type Reviewer = {workspaceId:string;accountId:string;independent:boolean};
type Original = {company:string;id:string};
type SubmissionParams = Original & {submissionId:string};
type ReviewRequest = FastifyRequest<{Params:SubmissionParams}>;
const verifiedRevision = z.strictObject({revision:z.number().int().min(1).max(2147483647)});
const uuid = z.uuid();
const unavailable = {code:'TEMPLATE_NOT_FOUND'};

export async function registerWorkspaceEmbedReviews(app:FastifyInstance,pool:Pool) {
  const libraryModule=new URL('../../trials/permission/company-library.mjs',import.meta.url).href;
  const {documentAccess}=await import(libraryModule) as {documentAccess(action:'read'|'review',id:string):string};
  const previewModule=new URL('../../trials/permission/company-preview.mjs',import.meta.url).href;
  const {registerCompanyPreview}=await import(previewModule) as {
    registerCompanyPreview:(app:FastifyInstance,pool:Pool,clearSample:undefined,personalIdentity:undefined,access:{
      base:string;
      scope(request:ReviewRequest):string|undefined;
      canRead(request:ReviewRequest):Promise<boolean>;
      loadDraft(request:ReviewRequest):Promise<unknown>;
    })=>void;
  };
  const base='/api/companies/:company/drafts/:id/review-submissions';
  const detail=base+'/:submissionId';

  async function reviewer(db:Pool|PoolClient,request:FastifyRequest<{Params:Original}>) {
    const digest=(request as typeof request & {webDigest?:string}).webDigest;
    if (!digest) return;
    const {company,id}=request.params;
    const {rows:[actor]}=await db.query<Reviewer>(`
      SELECT w.ws_id AS "workspaceId",a.pwa_account_id AS "accountId",s.pcs_independent_review AS independent
      FROM perm_owners o JOIN workspaces w ON w.ws_legacy_workspace_key=o.po_customer
      JOIN perm_company_spaces s ON s.pcs_company=o.po_customer
      JOIN perm_web_accounts a ON a.pwa_key_digest=$1
      WHERE o.po_customer=$2 AND o.po_template_id=$3 AND o.po_trashed_at IS NULL
        AND ${documentAccess('read','$3')} AND ${documentAccess('review','$3')}`,[digest,company,id]);
    return actor;
  }

  async function load(db:Pool|PoolClient,request:ReviewRequest) {
    const {id,submissionId}=request.params;
    if (!uuid.safeParse(submissionId).success) return;
    const actor=await reviewer(db,request);
    if (!actor) return;
    const snapshot=await readEmbedSubmission(db,actor.workspaceId,id,submissionId);
    if (snapshot) return {actor,snapshot};
  }

  const blocked=(snapshot:ReviewMetadata,actor:Reviewer)=>actor.independent&&snapshot.actorAccountId===actor.accountId;
  function access(snapshot:ReviewMetadata,actor:Reviewer) {
    const reviewBlocked=blocked(snapshot,actor);
    return {canRead:true,readOnly:true,reviewBlocked,canReview:!reviewBlocked&&snapshot.status==='pending_review'};
  }
  function draft(snapshot:ReviewSnapshot,actor:Reviewer,originalTemplateId:string) {
    const {draftId,draftRevision,definition,fingerprint,sourceVersion,submissionId,status}=snapshot;
    return {ok:true,value:{templateId:draftId,originalTemplateId,sourceVersion,submissionId,submissionStatus:status,
      revision:draftRevision,definition,fingerprint,docKey:definition.docKey,name:definition.name,...access(snapshot,actor)},warnings:[]};
  }
  async function loadDraft(request:ReviewRequest) {
    const {id,submissionId}=request.params;
    if (!uuid.safeParse(submissionId).success) return;
    const actor=await reviewer(pool,request);
    if (!actor) return;
    const snapshot=await readEmbedSubmission(pool,actor.workspaceId,id,submissionId,true);
    if (snapshot) return draft(snapshot,actor,id);
  }

  app.get<{Params:Original}>(base,async (request,reply)=>{
    const actor=await reviewer(pool,request);
    if (!actor) return reply.code(404).send(unavailable);
    return {items:await listEmbedSubmissions(pool,{workspaceId:actor.workspaceId,templateId:request.params.id})};
  });
  app.get<{Params:SubmissionParams}>(detail,async (request,reply)=>{
    return await loadDraft(request) ?? reply.code(404).send(unavailable);
  });
  app.get<{Params:SubmissionParams}>(detail+'/access',async (request,reply)=>{
    const found=await load(pool,request);
    return found ? {...access(found.snapshot,found.actor),submissionStatus:found.snapshot.status} : reply.code(404).send(unavailable);
  });
  app.post<{Params:SubmissionParams}>(detail+'/reviews',async (request,reply)=>{
    const input=verifiedRevision.safeParse(request.body);
    if (!input.success) return reply.code(400).send({code:'INVALID_REQUEST'});
    const status=await transaction(pool,async client=>{
      const candidate=await load(client,request);
      if (!candidate) return 404;
      // A customer save takes this same draft lock before changing its current revision.
      await client.query('SELECT tpl_id FROM templates WHERE tpl_id=$1 FOR UPDATE',[candidate.snapshot.draftId]);
      const current=await load(client,request);
      if (!current) return 404;
      const {actor,snapshot}=current;
      if (blocked(snapshot,actor)) return 403;
      if (input.data.revision!==snapshot.draftRevision ||
          (snapshot.status!=='pending_review'&&snapshot.status!=='reviewed')) return 409;
      if (snapshot.status==='reviewed') return 200;
      await approveEmbedSubmission(client,snapshot.submissionId,actor.accountId);
      return 204;
    });
    return status>=400
      ? reply.code(status).send({code:status===409?'STALE_SUBMISSION':status===403?'REVIEW_DENIED':'TEMPLATE_NOT_FOUND'})
      : reply.code(status).send();
  });

  registerCompanyPreview(app,pool,undefined,undefined,{
    base:detail,
    scope(request) {
      const digest=(request as ReviewRequest & {webDigest?:string}).webDigest;
      if (digest) return JSON.stringify([digest,request.params.company,request.params.id,request.params.submissionId]);
    },
    async canRead(request) {return !!await load(pool,request);},
    loadDraft
  });
}
