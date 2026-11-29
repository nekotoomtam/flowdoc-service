document.querySelector('select').addEventListener('change',e=>location.assign(e.target.value));
document.querySelector('.mobile').addEventListener('click',e=>{
  e.currentTarget.setAttribute('aria-expanded',String(!document.querySelector('aside').classList.toggle('closed')));
});
for (const button of document.querySelectorAll('[data-copy]')) {
  const original = button.textContent;
  let reset;
  button.addEventListener('click', async () => {
    const source = document.getElementById(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = 'คัดลอกแล้ว';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = 'เลือกข้อความแล้ว กด Ctrl/Cmd+C';
    }
    clearTimeout(reset);
    reset = setTimeout(() => {button.textContent=original;},2200);
  });
}
const topicLinks = [...document.querySelectorAll('#navigation a[href^="#"]')];
const topics = topicLinks.map(link => document.getElementById(decodeURIComponent(link.hash.slice(1))));
if (topics.length) {
  function markCurrent() {
    const threshold = window.innerWidth <= 680 ? 64 : 32;
    let index = 0;
    for (let i=1; i<topics.length; i++) {
      if (topics[i].getBoundingClientRect().top > threshold) break;
      index = i;
    }
    topicLinks.forEach((link,i) => {
      if (i===index) link.setAttribute('aria-current','location');
      else link.removeAttribute('aria-current');
    });
  }
  for(const link of topicLinks)link.addEventListener('click',()=>{
    document.querySelector('aside').classList.add('closed');
    document.querySelector('.mobile').setAttribute('aria-expanded','false');
  });
  const legacy=new URLSearchParams(location.search).get('operation');
  if(!location.hash && legacy){
    const topic=document.getElementById(legacy==='intro'?'intro':'api-'+legacy);
    if(topic){history.replaceState(null,'','#'+encodeURIComponent(topic.id));topic.scrollIntoView();}
  }
  window.addEventListener('scroll',markCurrent,{passive:true});
  window.addEventListener('resize',markCurrent);
  markCurrent();
}
