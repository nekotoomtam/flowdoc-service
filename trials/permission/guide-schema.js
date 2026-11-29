const host=document.querySelector('#schema-builder');
if(host){
  const template=host.querySelector('[name=template]'),status=host.querySelector('[role=status]');
  const result=host.querySelector('.schema-result'),table=host.querySelector('tbody');
  let revision=0;
  const el=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
  const types={area:'รายการรูปแบบ (array)',array:'รายการ (array)',string:'ข้อความ (string)',number:'ตัวเลข (number)',image:'รหัสรูปภาพ (UUID string)',link:'ลิงก์ (object)'};
  function display(model){
    table.replaceChildren();
    function rows(fields,path,condition){
      for(const f of fields){
        const name=path+'.'+f.key;
        const tr=document.createElement('tr');
        for(const value of [name,types[f.type]??f.type,f.required?'ต้องส่ง'+(condition?' '+condition:''):'เว้นได้'])tr.append(el('td',value));
        table.append(tr);
        if(f.items)rows(f.items,name+'[]','เมื่อส่งแถว'+(condition?' · '+condition:''));
        for(const fmt of f.formats??[]){
          const branch=document.createElement('tr');
          const label=el('th','format = '+fmt.format+(fmt.data.length?'':' · ไม่มีช่องเพิ่ม'));label.colSpan=3;branch.append(label);table.append(branch);
          rows(fmt.data,name+'['+fmt.format+'].data','เมื่อเลือก '+fmt.format);
        }
      }
    }
    rows(model.data,'data','');
    for(const s of model.sections){
      const tr=document.createElement('tr'),name=el('th','Section '+s.sectionKey);
      name.colSpan=3;tr.append(name);table.append(tr);
      for(const k of ['data','header','footer'])rows(s[k]??[],k,'เมื่อใช้ '+s.sectionKey);
      if(![...s.data,...s.header??[],...s.footer??[]].length){
        const empty=document.createElement('tr'),cell=el('td','ไม่มีตัวแปรให้กรอก');cell.colSpan=3;empty.append(cell);table.append(empty);
      }
    }
  }
  async function refresh(initial=false){
    const current=++revision;
    result.hidden=true;status.textContent='กำลังอ่านรุ่นที่ API ใช้…';
    const url=new URL('/guide/schema-example',location.origin);
    url.searchParams.set('company',new URL(location.href).searchParams.get('company')??'');
    if(!initial){
      if(!template.value){status.textContent='เลือกโครงเพื่อดูตัวแปรของรุ่นที่ API ใช้';return;}
      url.searchParams.set('templateId',template.value);

    }
    try{
      const response=await fetch(url);
      if(!response.ok)throw Error(response.status===404?'สิทธิ์ของโครงนี้เปลี่ยนแล้ว':response.status===401?'กรุณาเข้าสู่ระบบอีกครั้ง':'เปิดรูปแบบข้อมูลไม่ได้');
      const model=await response.json();if(current!==revision)return;
      if(initial){
        for(const doc of model.templates)template.add(new Option(doc.name,doc.id));
        status.textContent=model.templates.length?'เลือกโครงเพื่อดูตัวแปรของรุ่นที่ API ใช้':'ไม่มีโครงที่บัญชีนี้เห็นรายการและดูรูปแบบข้อมูลได้';
        return;
      }
      if(!model.version){status.textContent='โครงนี้ยังไม่มีรุ่นเผยแพร่';return;}
      display(model);status.textContent='รุ่นที่ API ใช้ · '+model.version;result.hidden=false;
    }catch(error){if(current===revision)status.textContent=error.message;}
  }
  template.onchange=()=>refresh();
  refresh(true);
}
