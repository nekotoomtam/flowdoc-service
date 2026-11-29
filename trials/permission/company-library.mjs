import {transaction} from '../../dist/db/connection.js';
import {ownerQuery,createGrant} from './scope-editor.mjs';
import {registerCompanyImport} from './company-import.mjs';
import {registerCompanyMeasurements,companyMeasurementsAvailable} from './company-measurements.mjs';
import {registerCompanyPreview,companyPreviewReady} from './company-preview.mjs';
import {registerCompanyReleases} from './company-releases.mjs';
import {createAuthoring,createInitialInTransaction} from '../../dist/authoring/service.js';
import {OperationError,failure} from '../../dist/errors.js';

export const scopedLibrary=process.env.PERMISSION_DOCUMENT_SCOPES==='1';
export function documentAccess(action,id){
  if(scopedLibrary){
    // Ownership is inferred from accepted membership and applies only to live documents of that company.
    const owner=`EXISTS (SELECT FROM perm_company_owners owner
      JOIN perm_company_access member USING(company,account_id)
      JOIN perm_web_accounts account USING(account_id)
      JOIN perm_owners doc ON doc.customer=owner.company
      WHERE account.key_digest=$1 AND owner.company=$2 AND member.accepted_at IS NOT NULL
        AND doc.trashed_at IS NULL AND doc.template_id=${id})`;
    const actions=action==='read'?"'read','edit'":`'${action}'`;
    const creator=['list','read','edit'].includes(action)
      ? `EXISTS (SELECT FROM (${createGrant}) creator JOIN authoring_templates authorship
          ON authorship.principal='company:'||$2||':'||creator.account_id::text
          JOIN perm_owners created ON created.template_id=authorship.template_id
          WHERE created.customer=$2 AND created.template_id=${id} AND created.trashed_at IS NULL)` : 'FALSE';
    return `(${owner} OR ${creator} OR EXISTS (SELECT FROM scope_paths sp WHERE sp.key_digest=$1 AND sp.company=$2
      AND sp.action IN (${actions}) AND sp.template_id=${id}))`;
  }
  if(['edit','versions','publish'].includes(action))return 'FALSE';
  const legacy=action==='review'?'review':'view';
  return `EXISTS (SELECT FROM perm_workspace_action_sources WHERE key_digest=$1 AND company=$2 AND action='${legacy}')`;
}

const blockedReview=scopedLibrary?`perm_review_blocked($3,(SELECT revision FROM template_current WHERE template_id=$3),
  (SELECT account_id FROM perm_web_accounts WHERE key_digest=$1))`:'FALSE';

export function registerCompanyLibrary(app,pool,options={}) {
  const base='/api/companies/:company';
  const importer=scopedLibrary?registerCompanyImport(app,pool,options.companyImportOptions):undefined;
  if(scopedLibrary){
    for(const method of ['GET','PUT'])app.route({method,url:base+'/review-rules',async handler(req,reply){
      const company=req.params.company;
      const [code,body]=await transaction(pool,async c=>{
        if(!(await c.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest])).rowCount)return [403];
        const {rows:[rule]}=await c.query('SELECT independent_review AS independent FROM perm_company_spaces WHERE company=$1 FOR UPDATE',[company]);
        if(method==='GET')return [200,rule];
        const next=req.body?.independent;
        if(typeof next!=='boolean')return [400];
        if(next!==rule.independent){
          await c.query('UPDATE perm_company_spaces SET independent_review=$2 WHERE company=$1',[company,next]);
          const fact=value=>JSON.stringify([{kind:'independentReview',value}]);
          await c.query(`INSERT INTO permission_audit_events(company,actor_id,actor_name,action,subject,before_rows,after_rows,member_names,document_ids)
            SELECT $1,account_id::text,login,'company.review-rules','{"documents":[]}'::jsonb,$3,$4,'{}','{}' FROM perm_web_accounts WHERE key_digest=$2`,
            [company,req.webDigest,fact(rule.independent),fact(next)]);
        }
        return [200,{independent:next}];
      });
      return reply.code(code).send(body);
    }});
    registerCompanyReleases(app,pool);
    registerCompanyMeasurements(app,pool,importer.readSample);
    registerCompanyPreview(app,pool,importer.clearSample);
  }
  if(scopedLibrary)app.post(base+'/drafts',async(req,reply)=>{
    const company=req.params.company;
    try{
      const value=await transaction(pool,async client=>{
        const owner=await client.query(ownerQuery+' FOR SHARE OF m,o',[company,req.webDigest]);
        const actor=owner.rows[0]??(await client.query(createGrant+' FOR SHARE OF member,assignment,binding',[req.webDigest,company])).rows[0];
        if(!actor)throw new OperationError('ACCESS_DENIED','company','Draft creation is not allowed');
        const principal='company:'+company+':'+actor.account_id;
        const draft=await createInitialInTransaction(client,principal,req.body);
        await client.query('INSERT INTO perm_owners(template_id,customer) VALUES ($1,$2) ON CONFLICT(template_id) DO NOTHING',[draft.templateId,company]);
        const live=await client.query('SELECT FROM perm_owners WHERE template_id=$1 AND customer=$2 AND trashed_at IS NULL FOR SHARE',[draft.templateId,company]);
        if(!live.rowCount)throw new OperationError('TEMPLATE_NOT_FOUND','templateId','Draft unavailable');
        const {rows:[rights]}=await client.query(`SELECT ${documentAccess('review','$3')} AS review,${blockedReview} AS blocked`,[req.webDigest,company,draft.templateId]);
        return {...draft,readOnly:false,canReview:rights.review,reviewBlocked:rights.blocked};
      });
      const excelPreview=await companyPreviewReady();
      reply.header('X-FlowDoc-Cell-Rules','1');
      if(excelPreview)reply.header('X-FlowDoc-Working-Preview','1');
      return reply.code(201).send({ok:true,value:{...value,excelPreview,tableMeasurement:await companyMeasurementsAvailable()},warnings:[]});
    }catch(error){
      const result=error.result??failure(error),code=result.issues[0]?.code;
      return reply.code(({ACCESS_DENIED:403,TEMPLATE_NOT_FOUND:404,IDEMPOTENCY_CONFLICT:409,TEMPLATE_IDENTITY_CONFLICT:409,STORAGE_FAILED:503})[code]??422).send(result);
    }
  });
  app.get(base+'/catalog',async(req,reply)=>{
    const params=[req.webDigest,req.params.company];
    const listAccess=documentAccess('list','t.id');
    const {rows:[result]}=await pool.query(`
      SELECT ${scopedLibrary ? `(EXISTS(SELECT FROM perm_company_access m JOIN perm_web_accounts w USING(account_id) WHERE m.company=$2 AND w.key_digest=$1 AND m.accepted_at IS NOT NULL) OR EXISTS(SELECT FROM perm_workspace_action_sources WHERE company=$2 AND key_digest=$1))` : documentAccess('list','NULL')} AS allowed,
        ${scopedLibrary ? `EXISTS(SELECT FROM perm_company_owners o JOIN perm_company_access m USING(company,account_id) JOIN perm_web_accounts w USING(account_id) WHERE o.company=$2 AND w.key_digest=$1 AND m.accepted_at IS NOT NULL)` : 'FALSE'} AS "isOwner",
        ${scopedLibrary?`EXISTS(${createGrant})`:'FALSE'} AS "tagCanCreate",
        ARRAY(SELECT json_build_object('templateId',t.id,'docKey',t.doc_key,'name',t.name,
          'description',NULL::text,'revision',CASE WHEN ${documentAccess('read','t.id')} THEN c.revision END,'updatedAt',t.updated_at,'readOnly',NOT ${documentAccess('edit','t.id')},'publishedVersions',CASE WHEN ${documentAccess('versions','t.id')} THEN ARRAY(SELECT version FROM template_versions v WHERE v.template_id=t.id ORDER BY version DESC) END,'canPublish',${documentAccess('publish','t.id')},'canRead',${documentAccess('read','t.id')})
          FROM perm_owners o JOIN templates t ON t.id=o.template_id JOIN template_current c USING(template_id)
          WHERE o.customer=$2 AND ${listAccess} ORDER BY t.updated_at DESC,t.id) AS items`,params);
    return result.allowed?{items:result.items,isOwner:result.isOwner,canCreate:result.isOwner||result.tagCanCreate,canImport:result.isOwner&&Boolean(await importer?.available(req.params.company,req.webDigest))}:reply.code(403).send();
  });
  app.get(base+'/drafts/:id/access',async(req,reply)=>{
    const params=[req.webDigest,req.params.company,req.params.id];
    const {rows:[rights]}=await pool.query(`SELECT ${documentAccess('read','$3')} AS "canRead",
      NOT ${documentAccess('edit','$3')} AS "readOnly",${documentAccess('review','$3')} AS "canReview",${blockedReview} AS "reviewBlocked",
      ${documentAccess('versions','$3')} AS "canViewVersions"
      FROM perm_owners o WHERE o.customer=$2 AND o.template_id=$3`,params);
    if(!rights||(!rights.canRead&&!rights.canViewVersions))return reply.code(404).send();
    return {...rights,canReview:rights.canRead&&rights.canReview};
  });
  app.get(base+'/drafts/:id/versions/:version',async(req,reply)=>{
    const version=Number(req.params.version);
    if(!Number.isSafeInteger(version)||version<1)return reply.code(404).send();
    const {rows:[row]}=await pool.query(`SELECT t.id AS "templateId",t.doc_key AS "docKey",t.name,v.version AS revision,v.fingerprint,v.definition_json AS definition,true AS "readOnly"
      FROM perm_owners o JOIN templates t ON t.id=o.template_id JOIN template_versions v ON v.template_id=t.id
      WHERE o.customer=$2 AND t.id=$3 AND v.version=$4 AND ${documentAccess('versions','$3')}`,[req.webDigest,req.params.company,req.params.id,version]);
    return row?{ok:true,value:row}:reply.code(404).send();
  });
  for(const save of [false,true])app.route({method:save?'PUT':'GET',url:base+'/drafts/:id'+(save?'/structure':''),async handler(req,reply){
    const params=[req.webDigest,req.params.company,req.params.id];
    let rights;
    const authorize=async client=>{
      const {rows:[row]}=await client.query(`SELECT t.doc_key,${documentAccess('edit','$3')} AS edit,${blockedReview} AS blocked,${documentAccess('review','$3')} AS review
        FROM perm_owners o JOIN templates t ON t.id=o.template_id
        WHERE customer=$2 AND template_id=$3 AND ${documentAccess(save?'edit':'read','$3')} FOR UPDATE OF t FOR SHARE OF o`,params);
      if(!row)throw new OperationError('TEMPLATE_NOT_FOUND','templateId','Draft not found');
      rights=row;return row;
    };
    const service=createAuthoring(pool,'company:'+req.params.company+':'+req.webDigest,{imagesEnabled:false,maxOutstanding:1},authorize);
    const result=save?await service.save(req.params.id,req.body):await service.get(req.params.id);
    if(!result.ok)return reply.code(({TEMPLATE_NOT_FOUND:404,STALE_CURRENT:409,STORAGE_FAILED:503})[result.issues[0]?.code]??422).send(result);
    if(scopedLibrary&&save){
      const {rows:[policy]}=await pool.query(`SELECT ${blockedReview} AS blocked FROM perm_owners WHERE customer=$2 AND template_id=$3`,params);
      rights.blocked=policy?.blocked??true;
    }
    const excelPreview=scopedLibrary && await companyPreviewReady();
    if(scopedLibrary && rights.edit)reply.header('X-FlowDoc-Cell-Rules','1');
    if(excelPreview && rights.edit)reply.header('X-FlowDoc-Working-Preview','1');
    return {...result,value:{...result.value,readOnly:!rights.edit,canReview:rights.review,reviewBlocked:rights.blocked,...(scopedLibrary?{excelPreview,tableMeasurement:await companyMeasurementsAvailable()}:{})}};
  }});
  app.post(base+'/drafts/:id/reviews',async(req,reply)=>{
    const revision=req.body?.revision;
    if(!Number.isSafeInteger(revision)||revision<1)return reply.code(400).send();
    const record=async client=>{
      if(scopedLibrary)await client.query('SELECT FROM perm_company_spaces WHERE company=$1 FOR SHARE',[req.params.company]);
      return client.query(`
      WITH allowed AS (SELECT ${documentAccess('read','$3')} AND ${documentAccess('review','$3')} AND NOT ${blockedReview} AS ok),
      draft AS (SELECT c.template_id,c.revision FROM perm_owners o JOIN template_current c USING(template_id)
        WHERE o.customer=$2 AND o.template_id=$3 AND (SELECT ok FROM allowed) FOR SHARE OF o,c),
      saved AS (INSERT INTO perm_draft_reviews(template_id,revision,reviewer)
        SELECT d.template_id,d.revision,w.account_id FROM draft d CROSS JOIN perm_web_accounts w
        WHERE w.key_digest=$1 AND d.revision=$4 ON CONFLICT DO NOTHING RETURNING 1)
      SELECT (SELECT ok FROM allowed) AS allowed,(SELECT revision FROM draft) AS revision,
        EXISTS(SELECT FROM saved) AS created`,[req.webDigest,req.params.company,req.params.id,revision]);
    };
    const {rows:[result]}=scopedLibrary?await transaction(pool,record):await record(pool);
    return reply.code(!result.allowed?403:result.revision==null?404:result.revision!==revision?409:result.created?201:200).send();
  });
}
