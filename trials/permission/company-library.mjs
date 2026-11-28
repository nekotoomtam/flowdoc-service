import {createAuthoring} from '../../dist/authoring/service.js';
import {OperationError} from '../../dist/errors.js';

export function registerCompanyLibrary(app,pool) {
  const base='/api/companies/:company';
  const permissions=`SELECT action FROM perm_workspace_action_sources
    WHERE key_digest=$1 AND company=$2`;
  app.get(base+'/catalog',async(req,reply)=>{
    const params=[req.webDigest,req.params.company];
    const {rows:[result]}=await pool.query(`
      SELECT 'view' IN (${permissions}) AS allowed,
        ARRAY(SELECT json_build_object('templateId',t.id,'docKey',t.doc_key,'name',t.name,
          'description',NULL::text,'revision',c.revision,'updatedAt',t.updated_at,'readOnly',true)
          FROM perm_owners o JOIN templates t ON t.id=o.template_id JOIN template_current c USING(template_id)
          WHERE o.customer=$2 AND 'view' IN (${permissions}) ORDER BY t.updated_at DESC,t.id) AS items`,params);
    return result.allowed?{items:result.items}:reply.code(403).send();
  });
  app.get(base+'/drafts/:id',async(req,reply)=>{
    const params=[req.webDigest,req.params.company,req.params.id];
    let canReview=false;
    const authorize=async client=>{
      const {rows:[owner]}=await client.query(`
        SELECT 'review' IN (${permissions}) AS review FROM perm_owners
        WHERE customer=$2 AND template_id=$3 AND 'view' IN (${permissions}) FOR SHARE`,params);
      if(!owner)throw new OperationError('TEMPLATE_NOT_FOUND','templateId','Draft not found');
      canReview=owner.review;
    };
    const service=createAuthoring(pool,'company:'+req.params.company,{imagesEnabled:false,maxOutstanding:1},authorize);
    const result=await service.get(req.params.id);
    if(!result.ok)return reply.code(result.issues[0]?.code==='TEMPLATE_NOT_FOUND'?404:503).send(result);
    return {...result,value:{...result.value,readOnly:true,canReview}};
  });
  app.post(base+'/drafts/:id/reviews',async(req,reply)=>{
    const revision=req.body?.revision;
    if(!Number.isSafeInteger(revision)||revision<1)return reply.code(400).send();
    const {rows:[result]}=await pool.query(`
      WITH allowed AS (SELECT 'view' IN (${permissions}) AND 'review' IN (${permissions}) AS ok),
      draft AS (SELECT c.template_id,c.revision FROM perm_owners o JOIN template_current c USING(template_id)
        WHERE o.customer=$2 AND o.template_id=$3 AND (SELECT ok FROM allowed) FOR SHARE OF o,c),
      saved AS (INSERT INTO perm_draft_reviews(template_id,revision,reviewer)
        SELECT d.template_id,d.revision,w.account_id FROM draft d CROSS JOIN perm_web_accounts w
        WHERE w.key_digest=$1 AND d.revision=$4 ON CONFLICT DO NOTHING RETURNING 1)
      SELECT (SELECT ok FROM allowed) AS allowed,(SELECT revision FROM draft) AS revision,
        EXISTS(SELECT FROM saved) AS created`,[req.webDigest,req.params.company,req.params.id,revision]);
    return reply.code(!result.allowed?403:result.revision==null?404:result.revision!==revision?409:result.created?201:200).send();
  });
}
