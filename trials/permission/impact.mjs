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
        const {rows:[k]}=await c.query(`SELECT k.pk_digest AS digest,k.pk_actor AS actor,k.pk_provider AS provider,
          m.pmk_assign_tags AS assign_tags,m.pmk_edit_provider_tags AS edit_provider_tags FROM perm_keys k
          JOIN perm_management_keys m ON m.pmk_digest=k.pk_digest WHERE k.pk_digest=$1`,[identify(req)]);
        if(!k)return {status:403};
        const {tag,action}=req.params;
        const global=k.edit_provider_tags && (await c.query('SELECT 1 FROM perm_provider_tag_editor_actions WHERE pptea_provider=$1 AND pptea_actor=$2 AND pptea_action=$3',[k.provider,k.actor,action])).rowCount===1;
        if(!global&&!k.assign_tags)return {status:403};
        if(mode==='apply'&&!global)return {status:403};
        const visible=(await c.query('SELECT customer FROM impact_visibility WHERE digest=$1',[k.digest])).rows.map(r=>r.customer);
        if(mode==='history'){
          if(!global)return {status:403};
          const history=await c.query('SELECT id,changed_at,actor,provider,tag,action FROM impact_history WHERE provider=$1 AND tag=$2 AND action=$3 ORDER BY id',[k.provider,tag,action]);
          return {body:history.rows};
        }
        const params=[k.provider,tag,action];
        const {rowCount}=await c.query('SELECT 1 FROM perm_tag_actions WHERE pta_provider=$1 AND pta_tag=$2 AND pta_action=$3',params);
        if(!rowCount)return {status:409};
        const {rows}=await c.query(`SELECT x.pas_customer AS customer,x.pas_actor AS actor, ARRAY(
          SELECT a.pas_tag FROM perm_assignments a JOIN perm_tag_actions g
            ON (g.pta_provider,g.pta_tag)=(a.pas_provider,a.pas_tag)
          JOIN perm_delegations d ON (d.pd_provider,d.pd_customer,d.pd_action)=(a.pas_provider,a.pas_customer,g.pta_action)
          WHERE (a.pas_provider,a.pas_customer,a.pas_actor)=(x.pas_provider,x.pas_customer,x.pas_actor)
            AND g.pta_action=$3 ORDER BY a.pas_tag) AS sources
          FROM perm_assignments x WHERE x.pas_provider=$1 AND x.pas_tag=$2 ORDER BY x.pas_customer,x.pas_actor`,params);
        const impact=rows.map(({customer,actor,sources})=>({customer,actor,before:sources,after:sources.filter(s=>s!==tag)}));
        const version=createHash('sha256').update(JSON.stringify([params,impact])).digest('hex');
        const shown=impact.filter(r=>visible.includes(r.customer));
        // Applying this trial change requires full impact visibility as well as edit authority.
        const canApply=global&&shown.length===impact.length;
        if(mode==='apply'){
          if(!canApply)return {status:403};
          if(req.body?.version!==version)return {status:409};
          await c.query('DELETE FROM perm_tag_actions WHERE pta_provider=$1 AND pta_tag=$2 AND pta_action=$3',params);
          await c.query('INSERT INTO impact_history(provider,tag,action,actor,impact) VALUES ($1,$2,$3,$4,$5)',[...params,k.actor,JSON.stringify(impact)]);
        }
        return {body:{impact:shown,canApply,...(canApply?{version}:{})}};
      });
      return reply.code(result.status??200).send(result.body??{});
    });
  }
}
