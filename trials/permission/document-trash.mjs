import {transaction} from '../../dist/db/connection.js';
import {ownerQuery} from './scope-editor.mjs';

export function registerDocumentTrash(app,pool){
  const path='/api/companies/:company/document-trash';
  app.get(path,async(req,reply)=>{
    const {company}=req.params;
    if(!(await pool.query(ownerQuery,[company,req.webDigest])).rowCount)return reply.code(403).send();
    const {rows}=await pool.query(`SELECT t.tpl_id AS id,t.tpl_name AS name,o.po_trashed_at AS "trashedAt",
      o.po_trashed_at+interval '720 hours' AS "restoreUntil",
      (SELECT count(*)::int FROM template_versions WHERE tv_template_id=t.tpl_id) AS versions
      FROM perm_owners o JOIN templates t ON t.tpl_id=o.po_template_id
      WHERE o.po_customer=$1 AND (o.po_trashed_at IS NULL OR o.po_trashed_at+interval '720 hours'>now()) ORDER BY name,id`,[company]);
    return {items:rows};
  });
  for(const operation of ['trash','restore']){
    app.post(path+'/:id/'+operation,async(req,reply)=>{
      const {company,id}=req.params;
      const code=await transaction(pool,async c=>{
        const owner=await c.query(ownerQuery+' FOR SHARE OF o,m',[company,req.webDigest]);
        if(!owner.rowCount)return 403;
        const result=await c.query('SELECT po_trashed_at AS trashed_at FROM perm_owners WHERE po_customer=$1 AND po_template_id=$2 FOR UPDATE',[company,id]);
        if(!result.rowCount)return 404;
        if(operation==='restore'){
          const restored=await c.query(`UPDATE perm_owners SET po_trashed_at=NULL,po_trashed_by=NULL WHERE po_customer=$1 AND po_template_id=$2
            AND po_trashed_at+interval '720 hours'>clock_timestamp()`,[company,id]);
          return restored.rowCount?204:409;
        }
        if(result.rows[0].trashed_at)return 409;
        await c.query('UPDATE perm_owners SET po_trashed_at=clock_timestamp(),po_trashed_by=$3 WHERE po_customer=$1 AND po_template_id=$2',[company,id,owner.rows[0].account_id]);
        await c.query('DELETE FROM scope_documents WHERE sd_company=$1 AND sd_template_id=$2',[company,id]);
        return 204;
      });
      return reply.code(code).send();
    });
  }
}
