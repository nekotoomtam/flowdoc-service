import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {FastifyInstance, FastifyReply, FastifyRequest} from 'fastify';
import type {Pool, PoolClient} from 'pg';
import {z} from 'zod/v4';
import {copyPublishedDraftInTransaction, createAuthoring} from '../authoring/service.js';
import {listEmbedSubmissions, submitEmbedDraft} from '../authoring/embed-submissions.js';
import {transaction} from '../db/connection.js';
import {OperationError} from '../errors.js';
import {fontCatalog} from '../fonts/catalog.js';
import {editorParentOrigin,editorOriginPolicy,type EditorOriginRow} from './editor-embed-config.js';
import {workspaceApiKeyDigest} from './workspace-api-credential.js';
import type {WorkspaceBrowserConfig} from './workspace-mode.js';

const launchAge = 120_000;
const editorAge = 30 * 60_000;
const maxEntries = 1000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const openScope = z.strictObject({
  templateId: z.string().min(1).max(128),
  sourceVersion: z.number().int().min(1).max(2147483647),
  parentOrigin: z.string().max(256).refine(editorParentOrigin)
});
const openRequest = z.union([
  openScope.extend({externalUserId: z.string().min(1).max(128)}),
  openScope.extend({externalJobId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/)
    .describe('Stable job reference issued by the parent backend for a Tag key')})
]);
const redeemRequest = z.strictObject({
  launchId: z.uuid(),
  ticket: z.string().regex(/^[\w-]{43}$/)
});
const submitRequest = z.strictObject({draftRevision:z.number().int().min(1).max(2147483647)});
const {$schema: openDialect, ...openSchema} = z.toJSONSchema(openRequest, {target:'draft-7',io:'input'});
type Access = z.infer<typeof openScope> & {
  keyId: string;
  epoch: number;
  originRevision: number;
  workspaceId: string;
  company: string;
} & ({mode:'direct'; accountId:string} | {mode:'tag'; externalJobId:string});
type Source = {id: string};
type Launch = {access: Access; ticketDigest: string; until: number};
type Session = {access: Access; sourceId: string; draftId: string; until: number};
type DraftRequest = FastifyRequest<{Params:{draftId:string}}>;

export async function registerEditorEmbed(app: FastifyInstance, {pool,workspace}: {pool:Pool;workspace:WorkspaceBrowserConfig}) {
  const integrations = new Map(workspace.embed?.map(row => [row.keyId, row]));
  const origin = new URL(workspace.origin);
  const html = await readFile(join(workspace.editorDist, 'phase1-editor.html'), 'utf8');
  const launches = new Map<string, Launch>();
  const sessions = new Map<string, Session>();
  const moduleUrl = new URL('../../trials/permission/company-library.mjs', import.meta.url).href;
  const {documentAccess} = await import(moduleUrl) as {documentAccess(action: 'edit', id: string): string};
  const editAccess = documentAccess('edit', '$3');

  app.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff');
  });
  const fail = (reply: FastifyReply, status: number, code: string) => reply.code(status).send({code});
  function prune<T extends {until: number}>(entries: Map<string, T>) {
    for (const [key, value] of entries) if (value.until <= Date.now()) entries.delete(key);
  }

  async function source(db: Pool | PoolClient, access: Access): Promise<Source | undefined> {
    if (access.mode === 'tag') {
      // The allowlist is a ceiling. Resolve live grants for this exact source
      // at launch, redemption and every authorized draft/preview operation.
      const {rows} = await db.query<Source>(`
        SELECT v.tv_id AS id
        FROM workspace_api_keys k
        JOIN workspace_api_key_tags m ON m.wakt_key_id=k.wak_id AND m.wakt_workspace_id=k.wak_workspace_id
        JOIN workspace_tag_document_grants g ON g.workspace_id=k.wak_workspace_id AND g.tag_id=m.wakt_tag_id
        JOIN template_versions v ON v.tv_template_id=g.template_id AND v.tv_version=$4
        WHERE k.wak_id=$1 AND k.wak_workspace_id=$2 AND k.wak_mode='tag' AND k.wak_revoked_at IS NULL AND k.wak_mode_epoch=$5 AND k.wak_embed_revision=$6
          AND g.template_id=$3 AND g.action IN ('read','versions','edit')
        GROUP BY v.tv_id HAVING count(DISTINCT g.action)=3
      `, [access.keyId, access.workspaceId, access.templateId, access.sourceVersion, access.epoch, access.originRevision]);
      return rows[0];
    }
    const actor = await db.query<{digest:string}>(
      'SELECT pwa_key_digest AS digest FROM perm_web_accounts WHERE pwa_account_id=$1', [access.accountId]);
    if (!actor.rows[0]) return;
    const {rows} = await db.query<Source>(`
      SELECT v.tv_id AS id
      FROM templates t
      JOIN perm_owners o ON o.po_template_id=t.tpl_id AND o.po_customer=$2 AND o.po_trashed_at IS NULL
      JOIN template_versions v ON v.tv_template_id=t.tpl_id AND v.tv_version=$5
      JOIN workspace_api_key_grants g ON g.wakg_template_id=t.tpl_id AND g.wakg_action='versions'
      JOIN workspace_api_keys k ON k.wak_id=g.wakg_key_id AND k.wak_workspace_id=$4 AND k.wak_revoked_at IS NULL
      WHERE t.tpl_id=$3 AND t.tpl_workspace_id=$4 AND k.wak_id=$6 AND k.wak_mode='direct' AND k.wak_mode_epoch=$7 AND k.wak_embed_revision=$8 AND ${editAccess}
    `, [actor.rows[0].digest, access.company, access.templateId, access.workspaceId, access.sourceVersion, access.keyId, access.epoch, access.originRevision]);
    return rows[0];
  }

  const principal = (access: Access) => 'company:' + access.company + ':' +
    (access.mode === 'tag' ? 'api-key:' + access.keyId : access.accountId);

  function draftScope(access: Access, sourceId: string) {
    // Both queries and the open lock use the same server-resolved identity.
    const source = [access.workspaceId,access.templateId,sourceId];
    return access.mode === 'tag'
      ? {table:'editor_embed_key_drafts', columns:'workspace_id,template_id,source_version_id,key_id,parent_origin,external_job_id',
          values:[...source,access.keyId,access.parentOrigin,access.externalJobId]}
      : {table:'editor_embed_drafts', columns:'workspace_id,template_id,source_version_id,actor_account_id',
          values:[...source,access.accountId]};
  }
  // Mode changes, membership updates and revocation take the same row FOR UPDATE.
  async function lockDraftKey(client: PoolClient, access: Access) {
    const {rows:[key]}=await client.query<{name:string}>(`
      SELECT wak_name AS name FROM workspace_api_keys
      WHERE wak_workspace_id=$1 AND wak_id=$2 AND wak_mode=$3 AND wak_mode_epoch=$4 AND wak_embed_revision=$5 AND wak_revoked_at IS NULL
      FOR SHARE`,[access.workspaceId,access.keyId,access.mode,access.epoch,access.originRevision]);
    return key;
  }

  async function openDraft(access: Access) {
    return transaction(pool, async client => {
      if (!await lockDraftKey(client,access)) return;
      const published = await source(client, access);
      if (!published) return;
      const {table,columns,values}=draftScope(access,published.id);
      const params=values.map((_,index)=>'$'+(index+1)).join(',');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([table,...values])]);
      const {rows:[existing]} = await client.query<{draft_id:string}>(`
        SELECT draft_id FROM ${table} WHERE (${columns})=(${params})`, values);
      if (existing) return {sourceId: published.id, draftId: existing.draft_id};
      const {rows:[snapshot]} = await client.query<{definition:unknown;fingerprint:string}>(`
        SELECT tv_definition_json AS definition, tv_fingerprint AS fingerprint
        FROM template_versions WHERE tv_id=$1 AND tv_template_id=$2`, [published.id, access.templateId]);
      if (!snapshot) return;
      const draftId = await copyPublishedDraftInTransaction(client, principal(access), snapshot.definition, snapshot.fingerprint);
      await client.query(`INSERT INTO ${table} (${columns},draft_id) VALUES (${params},$${values.length+1})`,
        [...values,draftId]);
      return {sourceId: published.id, draftId};
    });
  }

  app.post('/flowdoc/v1/editor-sessions', {
    attachValidation: true,
    validatorCompiler: () => raw => {
      const input = openRequest.safeParse(raw);
      return input.success ? {value:input.data} : {error:input.error};
    },
    schema: {
      summary: 'Open the embedded Editor for a published version',
      tags: ['โครงเอกสาร'],
      security: [{serviceToken: []}],
      body: openSchema,
      response: {
        201: {
          type:'object', additionalProperties:false, required:['launchUrl','expiresAt'],
          properties:{launchUrl:{type:'string'},expiresAt:{type:'string',format:'date-time'}}
        }
      }
    }
  }, async (request, reply) => {
    const keyDigest = workspaceApiKeyDigest(request.raw.headersDistinct?.authorization);
    if (!keyDigest) return fail(reply, 401, 'INVALID_CREDENTIAL');
    const input = openRequest.safeParse(request.body);
    if (!input.success) return fail(reply, 400, 'INVALID_REQUEST');
    const {rows:[key]} = await pool.query<EditorOriginRow & {id:string;workspaceId:string;company:string;mode:string;epoch:number}>(`
      SELECT k.wak_id AS id, k.wak_mode AS mode, k.wak_mode_epoch AS epoch,
        k.wak_embed_revision AS "originRevision", k.wak_embed_mode AS "originMode",
        k.wak_embed_origins AS origins, w.ws_id AS "workspaceId", w.ws_legacy_workspace_key AS company
      FROM workspace_api_keys k JOIN workspaces w ON w.ws_id=k.wak_workspace_id
      WHERE k.wak_digest=$1 AND k.wak_revoked_at IS NULL AND w.ws_kind='company'`, [keyDigest]);
    if (!key) return fail(reply, 401, 'INVALID_CREDENTIAL');
    const integration = integrations.get(key.id);
    const {parentOrigin,templateId,sourceVersion}=input.data;
    if (!integration || integration.workspaceId !== key.workspaceId ||
      !integration.templateIds.includes(templateId))
      return fail(reply, 403, 'EDITOR_EMBED_DENIED');
    const policy=editorOriginPolicy(integration,key);
    if (policy.mode==='closed' && !policy.origins.includes(parentOrigin))
      return fail(reply, 403, 'EDITOR_EMBED_DENIED');
    const target={keyId:key.id,epoch:key.epoch,originRevision:key.originRevision,workspaceId:key.workspaceId,company:key.company,parentOrigin,templateId,sourceVersion};
    let access: Access;
    if ('externalJobId' in input.data && 'mode' in integration && key.mode==='tag') {
      access={...target,mode:'tag',externalJobId:input.data.externalJobId};
    } else if ('externalUserId' in input.data && 'users' in integration && key.mode==='direct') {
      const user=input.data.externalUserId;
      const accountId=Object.hasOwn(integration.users,user) ? integration.users[user] : undefined;
      if (!accountId) return fail(reply, 403, 'EDITOR_EMBED_DENIED');
      access={...target,mode:'direct',accountId};
    } else return fail(reply, 403, 'EDITOR_EMBED_DENIED');
    if (!await source(pool, access)) return fail(reply, 403, 'EDITOR_EMBED_DENIED');
    prune(launches);
    if (launches.size >= maxEntries) return fail(reply, 503, 'EDITOR_EMBED_BUSY');
    const launchId = randomUUID();
    const ticket = secret();
    const until = Date.now() + launchAge;
    launches.set(launchId, {access, ticketDigest:digest(ticket), until});
    return reply.code(201).send({
      launchUrl: origin.origin + '/embed/editor/' + launchId + '#ticket=' + ticket,
      expiresAt: new Date(until).toISOString()
    });
  });

  app.get<{Params:{launchId:string}}>('/embed/editor/:launchId', async (request, reply) => {
    const launch = launches.get(request.params.launchId);
    if (request.headers.host !== origin.host || request.headers['sec-fetch-dest'] !== 'iframe' ||
      !launch || launch.until <= Date.now()) return fail(reply, 404, 'EDITOR_LAUNCH_UNAVAILABLE');
    return reply.header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; " +
      "base-uri 'none'; form-action 'none'; frame-ancestors " + launch.access.parentOrigin)
      .type('text/html').send(html);
  });

  app.post('/api/editor/embed/redeem', async (request, reply) => {
    if (request.headers.host !== origin.host || request.headers.origin !== origin.origin)
      return fail(reply, 403, 'EDITOR_EMBED_DENIED');
    const input = redeemRequest.safeParse(request.body);
    if (!input.success) return fail(reply, 400, 'INVALID_REQUEST');
    const {launchId,ticket} = input.data;
    const launch = launches.get(launchId);
    if (!launch || launch.until <= Date.now() || launch.ticketDigest !== digest(ticket))
      return fail(reply, 410, 'EDITOR_LAUNCH_UNAVAILABLE');
    prune(sessions);
    if (sessions.size >= maxEntries) return fail(reply, 503, 'EDITOR_EMBED_BUSY');
    // Consume synchronously before any awaited database work.
    launches.delete(launchId);
    const draft = await openDraft(launch.access);
    if (!draft) return fail(reply, 403, 'EDITOR_EMBED_DENIED');
    const sessionToken = secret();
    sessions.set(digest(sessionToken), {...draft, access:launch.access, until:Date.now() + editorAge});
    return {
      sessionToken,
      canSubmitReview: true,
      draftId: draft.draftId,
      sourceVersion: launch.access.sourceVersion,
      templateId: launch.access.templateId
    };
  });

  function editorSession(request: FastifyRequest) {
    if (request.headers.host !== origin.host || (request.method !== 'GET' && request.headers.origin !== origin.origin)) return;
    const key = workspaceApiKeyDigest(request.raw.headersDistinct?.authorization);
    const session = key && sessions.get(key);
    return session && session.until > Date.now() ? session : undefined;
  }

  function draftSession(request: DraftRequest) {
    const session = editorSession(request);
    return session?.draftId === request.params.draftId ? session : undefined;
  }

  app.get<{Params:{draftId:string}}>('/api/editor/embed/drafts/:draftId/access', async (request,reply) => {
    const session = editorSession(request);
    if (!session) return fail(reply, 401, 'EDITOR_SESSION_UNAVAILABLE');
    if (session.draftId !== request.params.draftId || (await source(pool,session.access))?.id !== session.sourceId)
      return fail(reply, 404, 'TEMPLATE_NOT_FOUND');
    return reply.code(204).send();
  });

  function authorizeDraft(session: Session) {
    const {access,draftId} = session;
    return async (client:PoolClient) => {
      const key=await lockDraftKey(client,access);
      if (!key) throw new OperationError('TEMPLATE_NOT_FOUND','draftId','Draft unavailable');
      const {table,columns,values}=draftScope(access,session.sourceId);
      const params=values.map((_,index)=>'$'+(index+1)).join(',');
      const {rows:[draft]} = await client.query<{doc_key:string}>(`
        SELECT t.tpl_doc_key AS doc_key FROM templates t
        JOIN (SELECT draft_id FROM ${table} WHERE (${columns})=(${params})) e ON e.draft_id=t.tpl_id
        WHERE t.tpl_id=$${values.length+1} FOR UPDATE OF t`, [...values,draftId]);
      if (!draft) throw new OperationError('TEMPLATE_NOT_FOUND','draftId','Draft unavailable');
      const published = await source(client,access);
      if (published?.id !== session.sourceId) throw new OperationError('TEMPLATE_NOT_FOUND','draftId','Draft unavailable');
      return {...draft,keyName:key.name};
    };
  }

  function draftAuthoring(session: Session) {
    return createAuthoring(pool,principal(session.access),{imagesEnabled:false,maxOutstanding:1},authorizeDraft(session));
  }

  app.get('/api/editor/embed/fonts', async (request,reply) => {
    const session = editorSession(request);
    if (!session || !await source(pool,session.access)) return fail(reply, 401, 'EDITOR_SESSION_UNAVAILABLE');
    return {ok:true,value:await fontCatalog(pool)};
  });
  for (const method of ['GET','PUT'] as const) {
    const save = method === 'PUT';
    app.route<{Params:{draftId:string}}>({
      method, url:'/api/editor/embed/drafts/:draftId'+(save?'/structure':''),
      async handler(request,reply) {
        const session = editorSession(request);
        if (!session) return fail(reply, 401, 'EDITOR_SESSION_UNAVAILABLE');
        const {draftId} = request.params;
        if (draftId !== session.draftId) return fail(reply, 404, 'TEMPLATE_NOT_FOUND');
        const authoring = draftAuthoring(session);
        const result = save ? await authoring.save(draftId,request.body) : await authoring.get(draftId);
        if (!result.ok) return reply.code(({TEMPLATE_NOT_FOUND:404,STALE_CURRENT:409,STORAGE_FAILED:503} as Record<string,number>)[result.issues[0]?.code??'']??422).send(result);
        return {...result,value:{...result.value,draftId,originalTemplateId:session.access.templateId,sourceVersion:session.access.sourceVersion}};
      }
    });
  }
  const submissions='/api/editor/embed/drafts/:draftId/review-submissions';
  app.get<{Params:{draftId:string}}>(submissions,async (request,reply) => {
    const session=draftSession(request);
    if (!session || (await source(pool,session.access))?.id!==session.sourceId)
      return fail(reply,404,'TEMPLATE_NOT_FOUND');
    return {items:await listEmbedSubmissions(pool,{draftId:session.draftId})};
  });
  app.post<{Params:{draftId:string}}>(submissions,async (request,reply) => {
    const session=draftSession(request);
    if (!session) return fail(reply,404,'TEMPLATE_NOT_FOUND');
    const input=submitRequest.safeParse(request.body);
    if (!input.success) return fail(reply,400,'INVALID_REQUEST');
    const current=await draftAuthoring(session).get(session.draftId);
    if (!current.ok) return fail(reply,current.issues[0]?.code==='TEMPLATE_NOT_FOUND'?404:503,current.issues[0]?.code??'UNAVAILABLE');
    try {
      const submitted=await transaction(pool,async client => {
        const {access}=session;
        const {keyName}=await authorizeDraft(session)(client);
        const sender=access.mode==='tag' ? {id:access.keyId,name:keyName,parentOrigin:access.parentOrigin,externalJobId:access.externalJobId} : undefined;
        return submitEmbedDraft(client,session.draftId,input.data.draftRevision,current.value,sender);
      });
      if (!submitted) return fail(reply,409,'STALE_CURRENT');
      return reply.code(submitted.created?201:200).send(submitted.submission);
    } catch (error) {
      if (error instanceof OperationError && error.code==='TEMPLATE_NOT_FOUND') return fail(reply,404,error.code);
      throw error;
    }
  });
  const previewModule = new URL('../../trials/permission/company-preview.mjs', import.meta.url).href;
  const {registerCompanyPreview} = await import(previewModule) as {
    registerCompanyPreview: (app:FastifyInstance,pool:Pool,clearSample:undefined,personalIdentity:undefined,access:{
      scope(request:DraftRequest):string|undefined;
      canRead(request:DraftRequest):Promise<boolean>;
      loadDraft(request:DraftRequest):Promise<unknown>;
    })=>void;
  };
  registerCompanyPreview(app,pool,undefined,undefined,{
    scope(request) {
      return draftSession(request) ? workspaceApiKeyDigest(request.raw.headersDistinct?.authorization) : undefined;
    },
    async canRead(request) {
      const session=draftSession(request);
      return !!session && (await source(pool,session.access))?.id===session.sourceId;
    },
    async loadDraft(request) {
      const session=draftSession(request);
      if (session) return draftAuthoring(session).get(session.draftId);
    }
  });
}
