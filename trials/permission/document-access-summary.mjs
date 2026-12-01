import {companyAccess,permissionAccounts,workspaceActions} from './permission-identity.mjs';
import {createHash} from 'node:crypto';
import {transaction} from '../../dist/db/connection.js';
import {ownerQuery} from './scope-editor.mjs';

const actions=['list','read','edit','versions','review','publish','pin'];

// The same membership paths that make a company selectable in /api/workspaces.
const people=`SELECT w.login,w.account_id,w.key_digest FROM ${permissionAccounts} w
  WHERE EXISTS (SELECT FROM ${companyAccess} m WHERE m.company=$1 AND m.account_id=w.account_id AND m.accepted_at IS NOT NULL)
     OR EXISTS (SELECT FROM ${workspaceActions} s WHERE s.company=$1 AND s.key_digest=w.key_digest)`;
const match=(source,tag)=>source.issuer===tag.issuer&&source.tag===tag.tag&&
  (source.kind===tag.kind||(source.kind==='creator'&&tag.kind==='direct'));

// Review checks both read and review on submission. A grant to edit also grants read.
// Publish and pin represent permission to request the operation; publication preconditions
// (current revision, review policy, available version) are checked when it is submitted.
function effective(rows){
  const rules=actions.map(action=>{
    const sources=rows.filter(row=>{
      if(row.kind==='owner')return true;
      if(row.kind==='creator')return ['list','read','edit'].includes(action);
      return row.via===action||(action==='read'&&row.via==='edit');
    });
    return {action,allowed:sources.length>0,sources};
  });
  if(!rules.find(row=>row.action==='read').allowed)rules.find(row=>row.action==='review').allowed=false;
  return rules;
}

const sourceQuery=`SELECT sp_kind AS kind,sp_issuer AS issuer,sp_tag AS tag,sp_action AS via FROM scope_paths
  WHERE sp_company=$1 AND sp_key_digest=$2 AND sp_template_id=$3
  UNION ALL
  SELECT 'owner',$1,NULL,'owner' FROM perm_company_owners o JOIN ${companyAccess} m ON (m.company,m.account_id)=(o.pco_company,o.pco_account_id)
  WHERE o.pco_company=$1 AND o.pco_account_id=$4 AND m.accepted_at IS NOT NULL
  UNION ALL
  SELECT 'creator',$1,a.pcmt_tag,'create' FROM perm_company_member_tags a
  JOIN ${companyAccess} m ON (m.company,m.account_id)=(a.pcmt_company,a.pcmt_account_id)
  JOIN scope_bindings b ON b.sb_company=a.pcmt_company AND b.sb_issuer=a.pcmt_company AND b.sb_tag=a.pcmt_tag AND b.sb_action='create'
  JOIN authoring_templates t ON t.at_template_id=$3 AND t.at_principal='company:'||$1||':'||a.pcmt_account_id::text
  WHERE a.pcmt_company=$1 AND a.pcmt_account_id=$4 AND m.accepted_at IS NOT NULL ORDER BY 1,2,3,4`;
const tagQuery=`SELECT 'direct' AS kind,$1::text AS issuer,a.pcmt_tag AS tag,true AS "canApply" FROM perm_company_member_tags a
  JOIN ${companyAccess} m ON (m.company,m.account_id)=(a.pcmt_company,a.pcmt_account_id) WHERE a.pcmt_company=$1 AND a.pcmt_account_id=$2 AND m.accepted_at IS NOT NULL
  UNION ALL
  SELECT 'team',a.pas_provider,a.pas_tag,false FROM perm_assignments a JOIN perm_keys k
  ON (a.pas_provider,a.pas_actor,a.pas_customer)=(k.pk_provider,k.pk_actor,k.pk_customer)
  WHERE a.pas_customer=$1 AND k.pk_digest=$3 ORDER BY 1,2,3`;

async function summary(client,company,login,id,query){
  const {rows:[person]}=await client.query('SELECT * FROM ('+people+') p WHERE login=$2',[company,login]);
  if(!person)return [404];
  const {rows:[record]}=await client.query(`SELECT t.tpl_id AS id,t.tpl_name AS name,c.tc_revision AS revision,
    o.po_review_required AS review_required,perm_review_blocked(t.tpl_id,c.tc_revision,$3) AS review_blocked,
    (SELECT max(r.pdr_revision) FROM perm_draft_reviews r JOIN ${permissionAccounts} w ON w.account_id=r.pdr_reviewer
      WHERE r.pdr_template_id=t.tpl_id AND NOT perm_review_blocked(r.pdr_template_id,r.pdr_revision,r.pdr_reviewer)) AS evidence_revision
    FROM perm_owners o JOIN templates t ON t.tpl_id=o.po_template_id
    LEFT JOIN template_current c ON c.tc_template_id=t.tpl_id
    WHERE o.po_customer=$1 AND t.tpl_id=$2 AND o.po_trashed_at IS NULL`,[company,id,person.account_id]);
  if(!record)return [404];
  const {rows}=await client.query(sourceQuery,[company,person.key_digest,id,person.account_id]);
  const {rows:removals}=await client.query(tagQuery,[company,person.account_id,person.key_digest]);
  const effectiveActions=effective(rows);
  const allowed=action=>effectiveActions.some(rule=>rule.action===action&&rule.allowed);
  const {revision,review_required,review_blocked,evidence_revision}=record;
  const blocker=revision===null?'no_draft':!allowed('read')?'missing_read':!allowed('review')?'review_not_granted':
    review_blocked?'independent_reviewer_required':null;
  const current={revision,review:{required:review_required,evidenceMatchesCurrent:revision!==null&&evidence_revision===revision,
    evidenceRevision:evidence_revision,blocker}};
  const response={document:{id:record.id,name:record.name},login,actions:effectiveActions,removals,current};
  const {removeKind,issuer,tag}=query;
  if(removeKind===undefined&&issuer===undefined&&tag===undefined)return [200,response];
  const remove=removals.find(r=>r.kind===removeKind&&r.issuer===issuer&&r.tag===tag);
  if(!remove)return [400];
  const after=effective(rows.filter(row=>!match(row,remove)));
  const result={...response,after};
  const [code,impact]=await memberRemovalImpact(client,{
    company,login,issuer:remove.issuer,kind:remove.kind,tag:remove.tag,viewerDigest:query.viewerDigest,owner:true
  });
  if(code!==200)return [code];
  result.companyImpact=impact;
  if(remove.canApply)result.impactToken=impact.impactToken;
  return [200,result];
}

// A direct assignment applies throughout the company. Hash the complete snapshot, including
// invisible documents; a manager can confirm aggregate counts without learning their names.
export async function memberRemovalImpact(client,{company,login,issuer,kind,tag,viewerDigest,owner,scoped=true}){
  const {rows:[person]}=await client.query(`SELECT account_id,key_digest FROM ${permissionAccounts} WHERE login=$1`,[login]);
  if(!person)return [404];
  const assigned=await client.query(tagQuery,[company,person.account_id,person.key_digest]);
  const removal=assigned.rows.find(item=>item.kind===kind&&item.issuer===issuer&&item.tag===tag);
  if(!removal)return [404];
  const {rows:docs}=await client.query(`SELECT t.tpl_id AS id,t.tpl_name AS name FROM perm_owners o JOIN templates t ON t.tpl_id=o.po_template_id
    WHERE o.po_customer=$1 ${scoped?'AND o.po_trashed_at IS NULL':''} ORDER BY t.tpl_id`,[company]);
  const byDoc=new Map(docs.map(d=>[d.id,[]]));
  let visible=new Set();
  let creatorTags=[],subjectOwner=false;
  if(scoped){
    const allSources=await client.query(`SELECT d.po_template_id AS template_id,src.kind,src.issuer,src.tag,src.via FROM perm_owners d
      CROSS JOIN LATERAL (${sourceQuery.replaceAll('$3','d.po_template_id').replaceAll('$4','$3')}) src
      WHERE d.po_customer=$1 AND d.po_trashed_at IS NULL ORDER BY 1,2,3,4,5`,[company,person.key_digest,person.account_id]);
    for(const {template_id,...source} of allSources.rows)byDoc.get(template_id).push(source);
    const {rows}=await client.query(`SELECT a.pcmt_tag AS tag FROM perm_company_member_tags a JOIN ${companyAccess} m ON (m.company,m.account_id)=(a.pcmt_company,a.pcmt_account_id)
      JOIN scope_bindings b ON b.sb_company=a.pcmt_company AND b.sb_issuer=a.pcmt_company AND b.sb_tag=a.pcmt_tag AND b.sb_action='create'
      WHERE a.pcmt_account_id=$2 AND a.pcmt_company=$1 AND m.accepted_at IS NOT NULL ORDER BY a.pcmt_tag`,[company,person.account_id]);
    creatorTags=rows.map(row=>row.tag);
    subjectOwner=Boolean((await client.query(ownerQuery,[company,person.key_digest])).rowCount);
    if(!owner){
      const {rows:listed}=await client.query(`SELECT sp_template_id AS template_id FROM scope_paths WHERE sp_company=$1 AND sp_key_digest=$2 AND sp_action='list'
        UNION SELECT t.at_template_id FROM authoring_templates t JOIN perm_owners d ON d.po_template_id=t.at_template_id
          JOIN ${permissionAccounts} w ON w.key_digest=$2 JOIN ${companyAccess} m ON m.account_id=w.account_id AND m.company=$1
          JOIN perm_company_member_tags a ON a.pcmt_company=m.company AND a.pcmt_account_id=m.account_id
          JOIN scope_bindings b ON b.sb_company=a.pcmt_company AND b.sb_issuer=a.pcmt_company AND b.sb_tag=a.pcmt_tag AND b.sb_action='create'
          WHERE d.po_customer=$1 AND d.po_trashed_at IS NULL AND m.accepted_at IS NOT NULL AND t.at_principal='company:'||$1||':'||w.account_id::text`,[company,viewerDigest]);
      visible=new Set(listed.map(row=>row.template_id));
    }
  }else{
    const {rows}=await client.query(`SELECT kind,issuer,tag,action FROM ${workspaceActions} WHERE company=$1 AND key_digest=$2 ORDER BY 1,2,3,4`,[company,person.key_digest]);
    const sources=rows.flatMap(({action,...source})=>(action==='view'?['list','read']:action==='review'?['review']:[]).map(via=>({...source,via})));
    for(const d of docs)byDoc.set(d.id,sources);
    if(!owner&&(await client.query(`SELECT FROM ${workspaceActions} WHERE company=$1 AND key_digest=$2 AND action='view'`,[company,viewerDigest])).rowCount)visible=new Set(byDoc.keys());
  }
  const groups={lost:[],retained:[],unchangedCount:0,hiddenLostCount:0,hiddenRetainedCount:0};
  const hash=createHash('sha256');
  hash.update(JSON.stringify([company,viewerDigest,person.account_id,removal,creatorTags,subjectOwner]));
  for(const d of docs){
    const rows=byDoc.get(d.id),afterRows=rows.filter(row=>!match(row,removal));
    const named=owner||visible.has(d.id);
    hash.update(JSON.stringify([d,named,rows]));
    if(rows.length===afterRows.length){groups.unchangedCount++;continue;}
    const before=effective(rows),after=effective(afterRows);
    const lost=[],retained=[];
    for(let i=0;i<before.length;i++){
      if(before[i].allowed&&!after[i].allowed)lost.push(before[i].action);
      else if(after[i].allowed&&after[i].sources.length<before[i].sources.length)retained.push(after[i].action);
    }
    if(lost.length){
      if(named)groups.lost.push({...d,actions:lost});
      else groups.hiddenLostCount++;
    }
    if(retained.length){
      if(named){
        const entry={...d,actions:retained};
        if(owner)entry.remainingSources=Object.fromEntries(after
          .filter(row=>retained.includes(row.action)).map(row=>[row.action,row.sources]));
        groups.retained.push(entry);
      }else groups.hiddenRetainedCount++;
    }
    if(!lost.length&&!retained.length)groups.unchangedCount++;
  }
  const create={before:subjectOwner||creatorTags.length>0,after:subjectOwner||creatorTags.some(t=>kind!=='direct'||tag!==t)};
  return [200,{groups,documentCount:docs.length,create,impactToken:hash.digest('hex')}];
}

async function directImpact(client,req,scoped){
  const {company,login,tag}=req.params;
  const {rows:[actor]}=await client.query(`SELECT EXISTS (SELECT FROM perm_company_owners o WHERE o.pco_company=m.company AND o.pco_account_id=m.account_id) AS owner,
    EXISTS (SELECT FROM perm_company_tag_managers g WHERE g.pctm_company=m.company AND g.pctm_account_id=m.account_id AND g.pctm_tag=$3) AS manager
    FROM ${companyAccess} m JOIN ${permissionAccounts} w USING(account_id) WHERE m.company=$1 AND w.key_digest=$2 AND m.accepted_at IS NOT NULL`,[company,req.webDigest,tag]);
  if(!actor?.owner&&!actor?.manager)return [403];
  return memberRemovalImpact(client,{company,login,issuer:company,kind:'direct',tag,viewerDigest:req.webDigest,owner:actor.owner,scoped});
}

export async function verifyDirectRemoval(client,req,scoped){
  await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
  const [status,impact]=await directImpact(client,req,scoped);
  if(status!==200)return status===404?409:status;
  const token=req.body?.impactToken;
  if(typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token))return 428;
  return token===impact.impactToken?200:409;
}

export function registerDirectImpact(app,pool,scoped){
  app.get('/api/companies/:company/members/:login/tags/:tag/removal-impact',async(req,reply)=>{
    const [status,body]=await transaction(pool,async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      return directImpact(client,req,scoped);
    });
    return reply.code(status).send(body);
  });
}
export function registerDocumentAccessSummary(app,pool){
  const path='/api/companies/:company';
  function read(route,handler){
    app.get(path+route,async(req,reply)=>{
      const result=await transaction(pool,async client=>{
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        const company=req.params.company;
        if(!(await client.query(ownerQuery,[company,req.webDigest])).rowCount)return [403];
        return handler(client,company,req);
      });
      return reply.code(result[0]).send(result[1]);
    });
  }
  read('/access-directory',async(client,company)=>{
    const {rows:members}=await client.query('SELECT login FROM ('+people+') p ORDER BY login',[company]);
    const {rows:docs}=await client.query(`SELECT t.tpl_id AS id,t.tpl_name AS name FROM perm_owners o JOIN templates t ON t.tpl_id=o.po_template_id
      WHERE o.po_customer=$1 AND o.po_trashed_at IS NULL ORDER BY t.tpl_name,t.tpl_id`,[company]);
    return [200,{members,docs}];
  });
  read('/members/:login/document-access/:id',(client,company,req)=>
    summary(client,company,req.params.login,req.params.id,{...req.query,viewerDigest:req.webDigest}));
}
