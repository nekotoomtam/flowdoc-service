import {createHash} from 'node:crypto';
import {transaction} from '../../dist/db/connection.js';
import {bearerDigest} from './tag-management.mjs';

// Isolated removal trial. Both preview modes use the same eligibility query.
export function registerRemoval(app,pool,identify=bearerDigest) {
  for(const mode of ['preview','apply','history']){
    app.post('/impact/:tag/:action/'+mode,async(req,reply)=>{
      const result=await transaction(pool,async c=>{
        // Serialize the trial's short policy snapshots with all policy writes.
        await c.query('LOCK TABLE perm_tags,perm_tag_actions,perm_assignments,perm_delegations,perm_keys,perm_management_keys,perm_provider_tag_editor_actions,impact_visibility IN SHARE ROW EXCLUSIVE MODE');
        const {rows:[k]}=await c.query(`SELECT k.*,m.assign_tags,m.edit_provider_tags FROM perm_keys k
          JOIN perm_management_keys m USING(digest) WHERE k.digest=$1`,[identify(req)]);
        if(!k)return {status:403};
        const {tag,action}=req.params;
        const global=k.edit_provider_tags && (await c.query('SELECT 1 FROM perm_provider_tag_editor_actions WHERE provider=$1 AND actor=$2 AND action=$3',[k.provider,k.actor,action])).rowCount===1;
        if(!global&&!k.assign_tags)return {status:403};
        if(mode==='apply'&&!global)return {status:403};
        const visible=(await c.query('SELECT customer FROM impact_visibility WHERE digest=$1',[k.digest])).rows.map(r=>r.customer);
        if(mode==='history'){
          if(!global)return {status:403};
          const history=await c.query('SELECT id,changed_at,actor,provider,tag,action FROM impact_history WHERE provider=$1 AND tag=$2 AND action=$3 ORDER BY id',[k.provider,tag,action]);
          return {body:history.rows};
        }
        const params=[k.provider,tag,action];
        const {rowCount}=await c.query('SELECT 1 FROM perm_tag_actions WHERE provider=$1 AND tag=$2 AND action=$3',params);
        if(!rowCount)return {status:409};
        const {rows}=await c.query(`SELECT x.customer,x.actor, ARRAY(
          SELECT a.tag FROM perm_assignments a JOIN perm_tag_actions g USING(provider,tag)
          JOIN perm_delegations d USING(provider,customer,action)
          WHERE a.provider=x.provider AND a.customer=x.customer AND a.actor=x.actor AND g.action=$3 ORDER BY a.tag) AS sources
          FROM perm_assignments x WHERE x.provider=$1 AND x.tag=$2 ORDER BY x.customer,x.actor`,params);
        const impact=rows.map(({customer,actor,sources})=>({customer,actor,before:sources,after:sources.filter(s=>s!==tag)}));
        const version=createHash('sha256').update(JSON.stringify([params,impact])).digest('hex');
        const shown=impact.filter(r=>visible.includes(r.customer));
        // Applying this trial change requires full impact visibility as well as edit authority.
        const canApply=global&&shown.length===impact.length;
        if(mode==='apply'){
          if(!canApply)return {status:403};
          if(req.body?.version!==version)return {status:409};
          await c.query('DELETE FROM perm_tag_actions WHERE provider=$1 AND tag=$2 AND action=$3',params);
          await c.query('INSERT INTO impact_history(provider,tag,action,actor,impact) VALUES ($1,$2,$3,$4,$5)',[...params,k.actor,JSON.stringify(impact)]);
        }
        return {body:{impact:shown,canApply,...(canApply?{version}:{})}};
      });
      return reply.code(result.status??200).send(result.body??{});
    });
  }
}
