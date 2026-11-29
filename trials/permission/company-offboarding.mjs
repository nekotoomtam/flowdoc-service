import {transaction} from '../../dist/db/connection.js';
import {ownerQuery} from './scope-editor.mjs';
import {beginPermissionAudit} from './permission-audit.mjs';

export function registerCompanyOffboarding(app,pool){
  const base='/api/companies/:company/offboarding';
  app.get(base+'/teams',async(req,reply)=>{
    const company=req.params.company;
    if(!(await pool.query(ownerQuery,[company,req.webDigest])).rowCount)return reply.code(403).send();
    const {rows}=await pool.query('SELECT provider, count(*)::int AS actions FROM perm_delegations WHERE customer=$1 GROUP BY provider ORDER BY provider',[company]);
    return {teams:rows};
  });

  function terminate(path,remove){
    app.delete(base+path,async(req,reply)=>{
      try{
        const code=await transaction(pool,async client=>{
          await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          if(!(await client.query(ownerQuery+' FOR SHARE OF m,o',[req.params.company,req.webDigest])).rowCount)return 403;
          return remove(client,req);
        });
        return reply.code(code).send();
      }catch(error){
        if(['40001','40P01'].includes(error.code))return reply.code(409).send();
        throw error;
      }
    });
  }
  terminate('/members/:login',async(client,req)=>{
    const {company,login}=req.params;
    const {rows:[person]}=await client.query(`SELECT m.account_id,m.invitation_id,m.accepted_at,
      EXISTS(SELECT FROM perm_company_owners o WHERE o.company=m.company AND o.account_id=m.account_id) AS owner
      FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
      WHERE m.company=$1 AND w.login=$2 FOR UPDATE OF m`,[company,login]);
    if(!person)return 404;
    if(person.owner)return 403;
    // A replacement invitation or newly accepted membership requires a new confirmation.
    if(req.body?.membershipId!==person.invitation_id||req.body?.accepted!==Boolean(person.accepted_at))return 409;
    const audit=await beginPermissionAudit(client,{company,actorDigest:req.webDigest,action:person.accepted_at?'member.offboard':'invitation.cancel',login});
    await client.query('DELETE FROM perm_company_access WHERE company=$1 AND account_id=$2',[company,person.account_id]);
    await audit.record({invitationId:person.invitation_id});
    return 204;
  });
  terminate('/teams/:issuer',async(client,req)=>{
    const {company,issuer}=req.params;
    if(issuer===company||req.body?.confirm!==issuer)return 400;
    const args=[company,issuer];
    const rows=await client.query('SELECT action FROM perm_delegations WHERE customer=$1 AND provider=$2 FOR UPDATE',args);
    if(!rows.rowCount)return 404;
    const audit=await beginPermissionAudit(client,{company,actorDigest:req.webDigest,action:'team.end',issuer});
    await client.query('DELETE FROM perm_assignments WHERE customer=$1 AND provider=$2',args);
    await client.query('DELETE FROM scope_bindings WHERE company=$1 AND issuer=$2',args);
    await client.query('DELETE FROM scope_ceilings WHERE company=$1 AND issuer=$2',args);
    await client.query('DELETE FROM perm_delegations WHERE customer=$1 AND provider=$2',args);
    await audit.record();
    return 204;
  });
}
