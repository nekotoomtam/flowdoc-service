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
      const filter=`o.customer=$2 AND o.trashed_at IS NULL AND ${documentAccess('schema','t.id')}`;
      if(!templateId){
        const {rows}=await db.query(`SELECT t.id,t.name FROM templates t JOIN perm_owners o ON o.template_id=t.id WHERE ${filter} AND ${documentAccess('list','t.id')} ORDER BY t.name,t.id`,params);
        return {templates:rows};
      }
      const {rowCount}=await db.query(`SELECT FROM templates t JOIN perm_owners o ON o.template_id=t.id WHERE ${filter} AND t.id=$3`,[...params,templateId]);
      if(!rowCount){reply.code(404);return {};}
      const {versions,pinned}=await documentBaseline(db,templateId,companyConsumer(company));
      const version=pinned??versions[0];
      if(!version)return {version:null};
      const {rows:[record]}=await db.query('SELECT definition_json FROM template_versions WHERE template_id=$1 AND version=$2',[templateId,version]);
      return {version,...publicInputFields(record.definition_json)};
    });
  });
}
