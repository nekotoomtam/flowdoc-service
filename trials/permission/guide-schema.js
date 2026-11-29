const host=document.querySelector('#schema-builder');
if(host){
  const template=host.querySelector('[name=template]'),status=host.querySelector('[role=status]');
  const controls=host.querySelector('.schema-controls'),result=host.querySelector('.schema-result');
  const body=host.querySelector('pre'),copy=host.querySelector('[data-copy]');
  const table=host.querySelector('tbody'),endpoint=host.querySelector('code');
  let revision=0,section='',formats={};
  const el=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
  function selector(label,options,value,onchange){
    const wrap=el('label',label),s=document.createElement('select');
    for(const option of options)s.add(new Option(option,option));
    s.value=value;s.onchange=()=>onchange(s.value);wrap.append(s);controls.append(wrap);
  }
  async function refresh(initial=false){
    const current=++revision;
    result.hidden=true;copy.disabled=true;controls.replaceChildren();status.textContent='กำลังอ่านรุ่นที่ API ใช้…';
    const url=new URL('/guide/schema-example',location.origin);
    url.searchParams.set('company',new URL(location.href).searchParams.get('company')??'');
    if(!initial){
      if(!template.value){status.textContent='เลือกโครงเพื่อดูช่องและตัวอย่าง Body';return;}
      url.searchParams.set('templateId',template.value);url.searchParams.set('sectionKey',section);
      url.searchParams.set('formats',JSON.stringify(formats));
    }
    try{
      const response=await fetch(url);
      if(!response.ok)throw Error(response.status===404?'สิทธิ์ของโครงนี้เปลี่ยนแล้ว':response.status===401?'กรุณาเข้าสู่ระบบอีกครั้ง':'เปิดรูปแบบข้อมูลไม่ได้');
      const model=await response.json();if(current!==revision)return;
      if(initial){
        for(const doc of model.templates)template.add(new Option(doc.name,doc.id));
        status.textContent=model.templates.length?'เลือกโครงเพื่อดูช่องและตัวอย่าง Body':'ไม่มีโครงที่บัญชีนี้เห็นรายการและดูรูปแบบข้อมูลได้';
        return;
      }
      if(!model.version){status.textContent='โครงนี้ยังไม่มีรุ่นเผยแพร่';return;}
      section=model.sectionKey;selector('Section',model.sectionKeys,section,v=>{section=v;formats={};refresh();});
      for(const f of model.formats)selector('รูปแบบรายการ · '+f.path,f.options,f.selected,v=>{formats[f.path]=v;refresh();});
      status.textContent='รุ่นที่ API ใช้ · '+model.version+(model.problem?' · '+model.problem:'');
      endpoint.textContent='POST '+location.origin+'/flowdoc/v1/templates/'+encodeURIComponent(template.value)+'/render';
      table.replaceChildren(...model.rows.map(r=>{
        const tr=document.createElement('tr');
        for(const value of [r.path,r.type,r.condition,r.sample])tr.append(el('td',value));
        return tr;
      }));
      body.textContent=JSON.stringify(model.body,null,2);copy.disabled=Boolean(model.problem);result.hidden=false;
    }catch(error){if(current===revision)status.textContent=error.message;}
  }
  template.onchange=()=>{section='';formats={};refresh();};
  refresh(true);
}
