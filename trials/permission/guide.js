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
