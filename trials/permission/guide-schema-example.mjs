import {validateTemplate,prepareGeneration,composeDocument} from '@flowdoc/core';
import {publicInputFields} from '../../dist/templates/public-input-fields.js';
import {imageNodes} from '../../dist/images/nodes.js';
import {companyConsumer,documentBaseline} from '../../dist/templates/baseline.js';
import {documentAccess,scopedLibrary} from './company-library.mjs';
import {transaction} from '../../dist/db/connection.js';

const kinds={string:'ข้อความ (string)',number:'ตัวเลข (number)',image:'รหัสรูปภาพ (UUID string)',link:'ลิงก์ (object)',array:'รายการ (array)',area:'รายการ {format, data} (array)'};
function needsImage(fields){
  return fields.some(f=>f.required && (f.type==='image' || f.type==='area' && f.formats.length && f.formats.every(o=>needsImage(o.data))));
}
export function exampleFor(definition,sectionKey,choices={}){
  const input=publicInputFields(definition);
  const section=input.sections.find(s=>s.sectionKey===sectionKey)??input.sections.find(s=>s.data.length&&!needsImage(s.data))??input.sections[0];
  const rows=[],formats=[];
  const row=(path,type,condition,sample)=>rows.push({path,type,condition,sample});
  function values(fields,parent,when){
    const out=Object.create(null);
    for(const f of fields){
      const path=parent+'.'+f.key;
      const condition=f.required?'ต้องส่ง'+(when?' '+when:''):'เว้นได้';
      const record=(sample)=>row(path,kinds[f.type],condition,sample);
      if(f.type==='array'){
        record('[{…}]');
        const item=values(f.items,path+'[]','เมื่อส่งแถวใน '+f.key);
        out[f.key]=needsImage(f.items)?[]:[item];
      }else if(f.type==='area'){
        record('[{format, data}]');
        const selected=f.formats.find(o=>o.format===choices[path])??f.formats.find(o=>!needsImage(o.data))??f.formats[0];
        if(selected){
          formats.push({path,options:f.formats.map(o=>o.format),selected:selected.format});
          row(path+'[].format','ข้อความ (string)','ต้องส่งเมื่อเพิ่มรายการ',JSON.stringify(selected.format));
          row(path+'[].data','ออบเจ็กต์ (object)','ต้องส่งเมื่อเพิ่มรายการ','{…}');
          out[f.key]=[{format:selected.format,data:values(selected.data,path+'[].data','เมื่อเลือก '+selected.format)}];
        }else out[f.key]=[];
      }else{
        const value={number:1,string:'ตัวอย่าง',link:{type:'url',value:'https://example.org'},image:'00000000-0000-4000-8000-000000000001'}[f.type];
        record(f.type==='image'?'UUID ของรูปที่อัปโหลด':JSON.stringify(value));
        if(f.type!=='image'||f.required)out[f.key]=value;
      }
    }
    return out;
  }
  row('sections[].sectionKey','ข้อความ (string)','ต้องส่งทุก Section',JSON.stringify(section.sectionKey));
  row('sections[].instanceKey','ข้อความ (string)','ต้องส่งและไม่ซ้ำในคำขอ','"sample1"');
  row('sections[].data','ออบเจ็กต์ (object)','ต้องส่งทุก Section','{} หรือช่องด้านล่าง');
  const data=values(input.data,'data','');
  const part={sectionKey:section.sectionKey,instanceKey:'sample1',data:values(section.data,'sections[].data','เมื่อใช้ '+section.sectionKey)};
  for(const band of ['header','footer'])if(section[band])part[band]=values(section[band],'sections[].'+band,'เมื่อใช้ '+section.sectionKey);
  const body={data,sections:[part]};
  const validated=validateTemplate(definition);
  let problem='';
  if(validated.ok){
    const prepared=prepareGeneration(validated.value,{docKey:definition.docKey,version:definition.version,...body});
    const composed=prepared.ok?composeDocument(validated.value,prepared.value):prepared;
    if(!composed.ok)problem='ต้องปรับข้อมูลตัวอย่างก่อนออก PDF ('+composed.issues[0].code+')';
    else if(imageNodes(composed.value).some(n=>n.props.resourceId) || JSON.stringify(body).includes('"00000000-0000-4000-8000-000000000001"'))problem='ตัวอย่างนี้ต้องส่งรูปภาพ การออก PDF พร้อมรูปยังไม่รองรับในชุดทดลอง';
  }else problem='ตรวจรูปแบบของรุ่นนี้ไม่สำเร็จ';
  return {body,rows,formats,sectionKeys:input.sections.map(s=>s.sectionKey),sectionKey:section.sectionKey,problem};
}

export function registerGuideExamples(app,pool,context){
  app.get('/guide/schema-example',async(req,reply)=>{
    const {company,space}=await context(req);
    if(!company||!scopedLibrary||!space?.canReadGuide)return reply.code(403).send();
    const {templateId,sectionKey}=req.query;
    let choices;
    try{choices=JSON.parse(req.query.formats??'{}');}catch{return reply.code(400).send();}
    if(!choices||typeof choices!=='object'||Array.isArray(choices))return reply.code(400).send();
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
      return {version,...exampleFor(record.definition_json,sectionKey,choices)};
    });
  });
}
