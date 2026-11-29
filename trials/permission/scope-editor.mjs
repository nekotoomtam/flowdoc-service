import {beginPermissionAudit,registerPermissionAudit} from './permission-audit.mjs';
import {transaction} from '../../dist/db/connection.js';

const actions=['list','read','review','edit','versions','publish'];
export const ownerQuery=`SELECT o.account_id FROM perm_company_owners o JOIN perm_web_accounts w USING(account_id)
  JOIN perm_company_access m USING(company,account_id) WHERE company=$1 AND key_digest=$2 AND accepted_at IS NOT NULL`;
const stateQuery=`SELECT b.tag,b.action,s.id,s.all_docs AS "all",ARRAY(SELECT template_id FROM scope_documents
  WHERE scope_id=s.id ORDER BY template_id) AS docs FROM scope_bindings b JOIN scope_sets s ON s.id=b.scope_id
  WHERE b.company=$1 AND b.issuer=$1 AND ($2::text IS NULL OR b.tag=$2) ORDER BY b.tag,b.action`;
export const createGrant=`SELECT member.account_id FROM perm_company_access member
  JOIN perm_web_accounts account USING(account_id)
  JOIN perm_company_member_tags assignment USING(company,account_id)
  JOIN scope_bindings binding ON binding.company=member.company AND binding.issuer=member.company
    AND binding.tag=assignment.tag AND binding.action='create'
  WHERE member.company=$2 AND account.key_digest=$1 AND member.accepted_at IS NOT NULL`;
const revision=rows=>rows.map(r=>r.id).join(',');

export function registerScopeEditor(app,pool,cleanName){
  registerPermissionAudit(app,pool);
  const path='/api/companies/:company/tag-scopes';
  app.get(path,async(req,reply)=>{
    const {company}=req.params, tag=req.query.tag??'';
    if(!(await pool.query(ownerQuery,[company,req.webDigest])).rowCount)return reply.code(403).send();
    const {rows:docs}=await pool.query('SELECT t.id,t.name FROM templates t JOIN perm_owners o ON o.template_id=t.id WHERE o.customer=$1 AND o.trashed_at IS NULL ORDER BY t.name,t.id',[company]);
    const {rows}=await pool.query(stateQuery,[company,tag]);
    const references=(await pool.query(stateQuery,[company,null])).rows;
    const createAvailable=(await pool.query("SELECT FROM scope_actions WHERE action='create'")).rowCount>0;
    const schemaAvailable=(await pool.query("SELECT FROM scope_actions WHERE action='schema'")).rowCount>0;
    const renderAvailable=(await pool.query("SELECT FROM scope_actions WHERE action='render'")).rowCount>0;
    return {actions:[...actions,...(createAvailable?['create']:[]),...(schemaAvailable?['schema']:[]),...(renderAvailable?['render']:[])],docs,rules:rows,revision:revision(rows),references};
  });
  app.delete(path+'/:tag',async(req,reply)=>{
    const {company,tag}=req.params;
    const result=await transaction(pool,async c=>{
      if(!(await c.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest])).rowCount)return 403;
      const args=[company,tag];
      if(!(await c.query('SELECT FROM perm_tags WHERE provider=$1 AND tag=$2 FOR UPDATE',args)).rowCount)return 404;
      const shared=await c.query(`SELECT FROM scope_bindings WHERE issuer=$1 AND tag=$2 AND company<>$1
        UNION ALL SELECT FROM perm_assignments WHERE provider=$1 AND tag=$2 AND customer<>$1`,args);
      if(shared.rowCount)return 409;
      const audit=await beginPermissionAudit(c,{company,actorDigest:req.webDigest,action:'tag.delete',tag,issuer:company});
      const removed=await c.query('DELETE FROM scope_bindings WHERE issuer=$1 AND tag=$2 RETURNING scope_id',args);
      for(const id of new Set(removed.rows.map(row=>row.scope_id))){
        const inUse=await c.query('SELECT FROM scope_bindings WHERE scope_id=$1 UNION ALL SELECT FROM scope_ceilings WHERE scope_id=$1',[id]);
        if(!inUse.rowCount){
          await c.query('DELETE FROM scope_documents WHERE scope_id=$1',[id]);
          await c.query('DELETE FROM scope_sets WHERE id=$1',[id]);
        }
      }
      await c.query('DELETE FROM perm_tags WHERE provider=$1 AND tag=$2',args);
      await audit.record();
      return 204;
    });
    return reply.code(result).send();
  });
  app.put(path,async(req,reply)=>{
    const {company}=req.params,{name,create,revision:expected,rules}=req.body??{};
    // Edits identify an existing tag by its stored name. Only creation names a new tag.
    const tag=create ? cleanName(name) : (typeof name==='string' ? name : '');
    if(!tag||typeof create!=='boolean'||typeof expected!=='string'||!Array.isArray(rules)||(new Set(rules.map(r=>r?.action)).size!==rules.length||rules.some(r=>![...actions,'create','schema','render'].includes(r?.action)))||
       rules.some(r=>r?.action==='create'&&r.docs?.length)||
       !actions.every(a=>rules.some(r=>r?.action===a))||rules.some(r=>typeof r.all!=='boolean'||!Array.isArray(r.docs)||
       r.docs.some(id=>typeof id!=='string')||new Set(r.docs).size!==r.docs.length||(r.all&&r.docs.length)))return reply.code(400).send();
    const result=await transaction(pool,async c=>{
      const owner=await c.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest]);
      if(!owner.rowCount)return 403;
      const ids=[...new Set(rules.flatMap(r=>r.docs))];
      if((await c.query('SELECT template_id FROM perm_owners WHERE customer=$1 AND trashed_at IS NULL AND template_id=ANY($2::text[]) FOR SHARE',[company,ids])).rowCount!==ids.length)return 400;
      const args=[company,tag];
      const audit=await beginPermissionAudit(c,{company,actorDigest:req.webDigest,action:create?'tag.create':'tag.edit',tag,issuer:company});
      if(!create&&!(await c.query('SELECT FROM perm_tags WHERE provider=$1 AND tag=$2 FOR UPDATE',args)).rowCount)return 404;
      const {rows}=await c.query(stateQuery,args);
      if(revision(rows)!==expected)return 409;
      // Keep the legacy action definition intact for tags shared across customer workspaces.
      if(rows.some(row=>!rules.some(rule=>rule.action===row.action)))return 409;
      if(rules.some(rule=>rule.action==='schema') && !(await c.query("SELECT FROM scope_actions WHERE action='schema'")).rowCount)return 400;
      if(rules.some(rule=>rule.action==='render') && !(await c.query("SELECT FROM scope_actions WHERE action='render'")).rowCount)return 400;
      const active=rules.filter(r=>r.all||r.docs.length);
      const legacy=[...new Set(active.filter(r=>r.action!=='create').map(r=>['review','edit','publish','schema','render'].includes(r.action)?r.action:'view'))];
      if((await c.query(`SELECT FROM perm_delegations WHERE provider=$1 AND customer<>$1 AND action=ANY($3::text[])
        AND action NOT IN(SELECT action FROM perm_tag_actions WHERE provider=$1 AND tag=$2)`,[...args,legacy])).rowCount)return 409;
      if(create){
        if(!(await c.query('INSERT INTO perm_tags VALUES ($1,$2) ON CONFLICT DO NOTHING',args)).rowCount)return 409;
        await c.query('INSERT INTO perm_company_tag_managers VALUES ($1,$3,$2)',[...args,owner.rows[0].account_id]);
      }
      await c.query('INSERT INTO perm_tag_actions SELECT $1,$2,unnest($3::text[]) ON CONFLICT DO NOTHING',[...args,legacy]);
      await c.query('DELETE FROM scope_bindings WHERE company=$1 AND issuer=$1 AND tag=$2',args);
      for(const rule of active){
        const {rows:[scope]}=await c.query('INSERT INTO scope_sets(company,all_docs) VALUES ($1,$2) RETURNING id',[company,rule.all]);
        await c.query('INSERT INTO scope_documents SELECT $1,$2,unnest($3::text[])',[scope.id,company,rule.docs]);
        await c.query('INSERT INTO scope_bindings VALUES ($1,$1,$2,$3,$4)',[...args,rule.action,scope.id]);
      }
      await audit.record();
      return 204;
    });
    return reply.code(result).send();
  });
}
