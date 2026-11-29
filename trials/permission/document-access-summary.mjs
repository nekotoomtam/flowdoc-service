import {createHash} from 'node:crypto';
import {transaction} from '../../dist/db/connection.js';
import {ownerQuery} from './scope-editor.mjs';

const actions=['list','read','edit','versions','review','publish','pin'];

// The same membership paths that make a company selectable in /api/workspaces.
const people=`SELECT w.login,w.account_id,w.key_digest FROM perm_web_accounts w
  WHERE EXISTS (SELECT FROM perm_company_access m WHERE m.company=$1 AND m.account_id=w.account_id AND m.accepted_at IS NOT NULL)
     OR EXISTS (SELECT FROM perm_workspace_action_sources s WHERE s.company=$1 AND s.key_digest=w.key_digest)`;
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

const sourceQuery=`SELECT kind,issuer,tag,action AS via FROM scope_paths
  WHERE company=$1 AND key_digest=$2 AND template_id=$3
  UNION ALL
  SELECT 'owner',$1,NULL,'owner' FROM perm_company_owners o JOIN perm_company_access m USING(company,account_id)
  WHERE o.company=$1 AND o.account_id=$4 AND m.accepted_at IS NOT NULL
  UNION ALL
  SELECT 'creator',$1,a.tag,'create' FROM perm_company_member_tags a
  JOIN perm_company_access m USING(company,account_id)
  JOIN scope_bindings b ON b.company=a.company AND b.issuer=a.company AND b.tag=a.tag AND b.action='create'
  JOIN authoring_templates t ON t.template_id=$3 AND t.principal='company:'||$1||':'||a.account_id::text
  WHERE a.company=$1 AND a.account_id=$4 AND m.accepted_at IS NOT NULL ORDER BY 1,2,3,4`;
const tagQuery=`SELECT 'direct' AS kind,$1::text AS issuer,a.tag,true AS "canApply" FROM perm_company_member_tags a
  JOIN perm_company_access m USING(account_id,company) WHERE a.company=$1 AND a.account_id=$2 AND m.accepted_at IS NOT NULL
  UNION ALL
  SELECT 'team',a.provider,a.tag,false FROM perm_assignments a JOIN perm_keys k
  ON (a.provider,a.actor,a.customer)=(k.provider,k.actor,k.customer)
  WHERE a.customer=$1 AND k.digest=$3 ORDER BY 1,2,3`;

async function summary(client,company,login,id,query){
  const {rows:[person]}=await client.query('SELECT * FROM ('+people+') p WHERE login=$2',[company,login]);
  if(!person)return [404];
  const {rows:[document]}=await client.query(`SELECT t.id,t.name FROM perm_owners o JOIN templates t ON t.id=o.template_id
    WHERE o.customer=$1 AND t.id=$2 AND o.trashed_at IS NULL`,[company,id]);
  if(!document)return [404];
  const {rows}=await client.query(sourceQuery,[company,person.key_digest,id,person.account_id]);
  const {rows:removals}=await client.query(tagQuery,[company,person.account_id,person.key_digest]);
  const current={document,login,actions:effective(rows),removals};
  const {removeKind,issuer,tag}=query;
  if(removeKind===undefined&&issuer===undefined&&tag===undefined)return [200,current];
  const remove=removals.find(r=>r.kind===removeKind&&r.issuer===issuer&&r.tag===tag);
  if(!remove)return [400];
  const after=effective(rows.filter(row=>!match(row,remove)));
  const result={...current,after};
  if(remove.canApply){
    const token=createHash('sha256').update(JSON.stringify([company,id,person.account_id,remove,result])).digest('hex');
    result.impactToken=token;
  }
  return [200,result];
}

export async function verifyDirectRemoval(client,req){
  const {company,login,tag}=req.params;
  const {impactToken,templateId}=req.body;
  if(typeof impactToken!=='string'||!/^[0-9a-f]{64}$/.test(impactToken)||typeof templateId!=='string')return 400;
  await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
  if(!(await client.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest])).rowCount)return 403;
  const [status,state]=await summary(client,company,login,templateId,{removeKind:'direct',issuer:company,tag});
  return status===200&&impactToken===state.impactToken?200:409;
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
    const {rows:docs}=await client.query(`SELECT t.id,t.name FROM perm_owners o JOIN templates t ON t.id=o.template_id
      WHERE o.customer=$1 AND o.trashed_at IS NULL ORDER BY t.name,t.id`,[company]);
    return [200,{members,docs}];
  });
  read('/members/:login/document-access/:id',(client,company,req)=>
    summary(client,company,req.params.login,req.params.id,req.query));
}
