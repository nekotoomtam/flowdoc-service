import type {Pool,PoolClient} from 'pg';
import type {TemplateDefinition} from '@flowdoc/core';

type Database = Pick<Pool | PoolClient,'query'>;
type Status = 'pending_review' | 'reviewed' | 'needs_resubmission' | 'superseded';
export type DraftSnapshot = {definition:TemplateDefinition;fingerprint:string;revision:number};
type SubmissionScope = {draftId:string} | {workspaceId:string;templateId:string};
export type Submission = {
  submissionId:string;
  draftId:string;
  draftRevision:number;
  sourceVersion:number;
  submittedAt:string;
  submittedBy:string;
  submittedKeyId:string|null;
  parentOrigin:string|null;
  externalJobId:string|null;
  status:Status;
};
export type ReviewMetadata = Submission & {actorAccountId:string|null};
export type ReviewSnapshot = ReviewMetadata & {
  definition:TemplateDefinition;
  fingerprint:string;
};

const metadata = `s.submission_id AS "submissionId",s.draft_id AS "draftId",s.draft_revision AS "draftRevision",
  v.tv_version AS "sourceVersion",s.submitted_at AS "submittedAt",COALESCE(s.submitted_key_name,a.pwa_login) AS "submittedBy",
  s.submitted_key_id AS "submittedKeyId",s.submitted_origin AS "parentOrigin",s.submitted_job_id AS "externalJobId",
  CASE WHEN EXISTS(SELECT 1 FROM editor_embed_review_submissions later
      WHERE later.draft_id=s.draft_id AND later.draft_revision>s.draft_revision) THEN 'superseded'
    WHEN c.tc_revision IS DISTINCT FROM s.draft_revision THEN 'needs_resubmission'
    WHEN s.reviewed_at IS NOT NULL THEN 'reviewed'
    ELSE 'pending_review' END AS status`;
const store = `FROM editor_embed_review_submissions s
  JOIN editor_embed_review_sources e ON e.submission_id=s.submission_id
  JOIN template_versions v ON v.tv_id=e.source_version_id
  LEFT JOIN perm_web_accounts a ON a.pwa_account_id=e.actor_account_id
  LEFT JOIN template_current c ON c.tc_template_id=s.draft_id`;

export async function listEmbedSubmissions(db:Database,scope:SubmissionScope):Promise<Submission[]> {
  const where = 'draftId' in scope ? ['s.draft_id=$1',[scope.draftId]] as const
    : ['e.workspace_id=$1 AND e.template_id=$2',[scope.workspaceId,scope.templateId]] as const;
  const {rows} = await db.query<Submission>(`SELECT ${metadata} ${store}
    WHERE ${where[0]} ORDER BY s.submitted_at DESC,s.submission_id DESC`, [...where[1]]);
  return rows;
}

export function readEmbedSubmission(db:Database,workspaceId:string,templateId:string,submissionId:string,withDefinition:true):Promise<ReviewSnapshot|undefined>;
export function readEmbedSubmission(db:Database,workspaceId:string,templateId:string,submissionId:string):Promise<ReviewMetadata|undefined>;
export async function readEmbedSubmission(db:Database,workspaceId:string,templateId:string,submissionId:string,withDefinition=false) {
  const {rows:[row]} = await db.query<ReviewMetadata|ReviewSnapshot>(`SELECT ${metadata}${withDefinition?',s.definition,s.fingerprint':''},
    e.actor_account_id AS "actorAccountId" ${store}
    WHERE e.workspace_id=$1 AND e.template_id=$2 AND s.submission_id=$3`, [workspaceId,templateId,submissionId]);
  return row;
}

// The caller holds the same draft lock as authoring.save.
export async function submitEmbedDraft(db:PoolClient,draftId:string,revision:number,snapshot:DraftSnapshot|undefined,key?:{id:string;name:string;parentOrigin:string;externalJobId:string}) {
  const {rows:[current]} = await db.query<{revision:number}>(
    'SELECT tc_revision AS revision FROM template_current WHERE tc_template_id=$1',[draftId]);
  if (current?.revision !== revision || snapshot?.revision !== revision) return;
  const lookup = () => db.query<Submission>(`SELECT ${metadata} ${store}
    WHERE s.draft_id=$1 AND s.draft_revision=$2`, [draftId,revision]);
  const {rows:[prior]} = await lookup();
  if (prior) return {submission:prior,created:false};
  await db.query(`INSERT INTO editor_embed_review_submissions(
    draft_id,draft_revision,definition,fingerprint,submitted_key_id,submitted_key_name,submitted_origin,submitted_job_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[draftId,revision,snapshot.definition,snapshot.fingerprint,
      key?.id,key?.name,key?.parentOrigin,key?.externalJobId]);
  const {rows:[submission]} = await lookup();
  if (!submission) throw new Error('Missing saved submission');
  return {submission,created:true};
}

// The caller locks the working draft and checks the current revision before approving.
export async function approveEmbedSubmission(db:PoolClient,id:string,reviewer:string) {
  await db.query(`UPDATE editor_embed_review_submissions SET reviewed_at=now(),reviewed_by=$2
    WHERE submission_id=$1 AND reviewed_at IS NULL`,[id,reviewer]);
}
