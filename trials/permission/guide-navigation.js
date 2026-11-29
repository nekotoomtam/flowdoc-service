const link = document.createElement('a');
link.textContent = 'คู่มือ API';
link.title = 'คู่มือ API';
let revision = 0;
async function update() {
  const version = ++revision;
  const company = new URLSearchParams(location.search).get('company');
  link.hidden = true;
  const res = await fetch('/api/workspaces');
  if (!res.ok) return;
  const {items} = await res.json();
  if (version !== revision) return;
  link.href = '/guide.html' + (company ? '?' + new URLSearchParams({company}) : '');
  if (!company || items.some(s=>s.company===company && s.canReadGuide)) link.hidden = false;
}
const observer = new MutationObserver(mount);
function mount() {
  const catalog = document.querySelector('#library-sidebar a[aria-current="page"]');
  if (!catalog) return;
  observer.disconnect();
  catalog.after(link);
  window.addEventListener('flowdoc:workspace-change',update);
  window.addEventListener('pageshow',update);
  update();
}
observer.observe(document.body,{childList:true,subtree:true});
mount();
