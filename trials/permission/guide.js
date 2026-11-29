document.querySelector('select').addEventListener('change',e=>location.assign(e.target.value));
document.querySelector('.mobile').addEventListener('click',e=>{
  e.currentTarget.setAttribute('aria-expanded',String(!document.querySelector('aside').classList.toggle('closed')));
});

// Build the single context request from the same authorized download as the guide.
const specLink = document.querySelector('a[download="openapi.json"]');
if (specLink) {
  const button = document.createElement('button');
  button.textContent = 'ดาวน์โหลดคำขอตรวจแท็กสำหรับ Postman';
  const message = document.createElement('span');
  message.setAttribute('role','status');
  const controls = document.createElement('p');
  controls.append(button, message);
  specLink.before(controls);
  button.onclick = async () => {
    button.disabled = true;
    message.textContent = '';
    try {
      const response = await fetch(specLink.href, {cache:'no-store'});
      if (!response.ok) throw Error();
      const spec = await response.json();
      const entry = Object.entries(spec.paths).find(([,methods])=>methods.get?.operationId==='getIntegrationContext');
      if (!entry) throw Error();
      const [path,{get}] = entry;
      const company = new URL(specLink.href).searchParams.get('company');
      const collection = {
        info: {name:'FlowDoc '+company+' · ตรวจแท็ก',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
        item: [{name:get.summary,request:{
          method:'GET',url:new URL(path,spec.servers[0].url).href,
          auth:{type:'bearer',bearer:[{key:'token',type:'string',value:'{{bearerToken}}'}]},
          header:[{key:'X-FlowDoc-Tag',value:'{{tagId}}'}]
        }}]
      };
      const href = URL.createObjectURL(new Blob([JSON.stringify(collection,null,2)],{type:'application/json'}));
      const save = document.createElement('a');
      save.href = href;
      save.download = 'FlowDoc-context.postman_collection.json';
      save.click();
      setTimeout(()=>URL.revokeObjectURL(href),30000);
    } catch {
      message.textContent = ' โหลดคำขอไม่ได้ กรุณาเปิดคู่มืออีกครั้งเพื่อตรวจสิทธิ์';
    } finally {
      button.disabled = false;
    }
  };
}
