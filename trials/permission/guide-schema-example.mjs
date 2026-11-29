import {publicInputFields} from '../../dist/templates/public-input-fields.js';
import {companyConsumer,documentBaseline} from '../../dist/templates/baseline.js';
import {documentAccess,scopedLibrary} from './company-library.mjs';
import {transaction} from '../../dist/db/connection.js';

export function registerGuideExamples(app,pool,context){
  app.get('/guide/schema-example',async(req,reply)=>{
    const {company,space}=await context(req);
    if(!company||!scopedLibrary||!space?.canReadGuide)return reply.code(403).send();
    const {templateId}=req.query;
    return transaction(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const params=[req.webDigest,company];
      const filter=`o.po_customer=$2 AND o.po_trashed_at IS NULL AND ${documentAccess('schema','t.tpl_id')}`;
      if(!templateId){
        const {rows}=await db.query(`SELECT t.tpl_id AS id,t.tpl_name AS name FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id WHERE ${filter} AND ${documentAccess('list','t.tpl_id')} ORDER BY t.tpl_name,t.tpl_id`,params);
        return {templates:rows};
      }
      const {rowCount}=await db.query(`SELECT FROM templates t JOIN perm_owners o ON o.po_template_id=t.tpl_id WHERE ${filter} AND t.tpl_id=$3`,[...params,templateId]);
      if(!rowCount){reply.code(404);return {};}
      const {versions,pinned}=await documentBaseline(db,templateId,companyConsumer(company));
      const version=pinned??versions[0];
      if(!version)return {version:null};
      const {rows:[record]}=await db.query('SELECT tv_definition_json AS definition_json FROM template_versions WHERE tv_template_id=$1 AND tv_version=$2',[templateId,version]);
      return {version,...publicInputFields(record.definition_json)};
    });
  });
}
