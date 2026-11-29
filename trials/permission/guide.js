document.querySelector('select').addEventListener('change',e=>location.assign(e.target.value));
document.querySelector('.mobile').addEventListener('click',e=>{
  e.currentTarget.setAttribute('aria-expanded',String(!document.querySelector('aside').classList.toggle('closed')));
});
