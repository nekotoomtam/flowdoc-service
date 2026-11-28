import {createAuthoring} from '../../dist/authoring/service.js';
import {OperationError} from '../../dist/errors.js';

export const scopedLibrary=process.env.PERMISSION_DOCUMENT_SCOPES==='1';
export function documentAccess(action,id){
  if(!scopedLibrary && ['edit','versions'].includes(action))return 'FALSE';
  if(scopedLibrary && action==='read')return '('+documentAccess('edit',id)+' OR '+scopeGrant('read',id)+')';
  if(scopedLibrary)return scopeGrant(action,id);
  const legacy=action==='review'?'review':'view';
  return `EXISTS (SELECT FROM perm_workspace_action_sources WHERE key_digest=$1 AND company=$2 AND action='${legacy}')`;
}
function scopeGrant(action,id){
  return `EXISTS (SELECT FROM scope_paths sp WHERE sp.key_digest=$1 AND sp.company=$2 AND sp.action='${action}' AND sp.template_id=${id})`;

}

export function registerCompanyLibrary(app,pool) {
  const base='/api/companies/:company';
  app.get(base+'/catalog',async(req,reply)=>{
    const params=[req.webDigest,req.params.company];
    const listAccess=documentAccess('list','t.id');
    const visible=scopedLibrary ? `o.trashed_at IS NULL AND (
      EXISTS(SELECT FROM perm_company_owners owner
        JOIN perm_company_access member USING(company,account_id)
        JOIN perm_web_accounts account USING(account_id)
        WHERE owner.company=$2 AND account.key_digest=$1 AND member.accepted_at IS NOT NULL)
      OR ${listAccess})` : listAccess;
    const {rows:[result]}=await pool.query(`
      SELECT ${scopedLibrary ? `(EXISTS(SELECT FROM perm_company_access m JOIN perm_web_accounts w USING(account_id) WHERE m.company=$2 AND w.key_digest=$1 AND m.accepted_at IS NOT NULL) OR EXISTS(SELECT FROM perm_workspace_action_sources WHERE company=$2 AND key_digest=$1))` : documentAccess('list','NULL')} AS allowed,
        ARRAY(SELECT json_build_object('templateId',t.id,'docKey',t.doc_key,'name',t.name,
          'description',NULL::text,'revision',c.revision,'updatedAt',t.updated_at,'readOnly',NOT ${documentAccess('edit','t.id')},'publishedVersions',CASE WHEN ${documentAccess('versions','t.id')} THEN ARRAY(SELECT version FROM template_versions v WHERE v.template_id=t.id ORDER BY version DESC) END,'canRead',${documentAccess('read','t.id')})
          FROM perm_owners o JOIN templates t ON t.id=o.template_id JOIN template_current c USING(template_id)
          WHERE o.customer=$2 AND ${visible} ORDER BY t.updated_at DESC,t.id) AS items`,params);
    return result.allowed?{items:result.items}:reply.code(403).send();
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
      const {rows:[row]}=await client.query(`SELECT t.doc_key,${documentAccess('edit','$3')} AS edit,${documentAccess('review','$3')} AS review
        FROM perm_owners o JOIN templates t ON t.id=o.template_id
        WHERE customer=$2 AND template_id=$3 AND ${documentAccess(save?'edit':'read','$3')} FOR UPDATE OF t`,params);
      if(!row)throw new OperationError('TEMPLATE_NOT_FOUND','templateId','Draft not found');
      rights=row;return row;
    };
    const service=createAuthoring(pool,'company:'+req.params.company+':'+req.webDigest,{imagesEnabled:false,maxOutstanding:1},authorize);
    const result=save?await service.save(req.params.id,req.body):await service.get(req.params.id);
    if(!result.ok)return reply.code(({TEMPLATE_NOT_FOUND:404,STALE_CURRENT:409,STORAGE_FAILED:503})[result.issues[0]?.code]??422).send(result);
    return {...result,value:{...result.value,readOnly:!rights.edit,canReview:rights.review}};
  }});
  app.post(base+'/drafts/:id/reviews',async(req,reply)=>{
    const revision=req.body?.revision;
    if(!Number.isSafeInteger(revision)||revision<1)return reply.code(400).send();
    const {rows:[result]}=await pool.query(`
      WITH allowed AS (SELECT ${documentAccess('read','$3')} AND ${documentAccess('review','$3')} AS ok),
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
