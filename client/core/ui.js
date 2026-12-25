/* --------------------------------- theme ---------------------------------- */

export function themePref() {
  const t = localStorage.getItem('ee-theme');
  return t === 'light' || t === 'dark' ? t : 'system';
}

export function applyTheme(pref) {
  if (pref === 'system') {
    localStorage.removeItem('ee-theme');
    delete document.documentElement.dataset.theme;
  } else {
    localStorage.setItem('ee-theme', pref);
    document.documentElement.dataset.theme = pref;
  }
  const dark = pref === 'dark' || (pref !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.getElementById('meta-theme')?.setAttribute('content', dark ? '#101114' : '#ffffff');
}

let toastTimer;
export function toast(msg) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2600);
}

/* --------------------------------- modal ---------------------------------- */

// `wide` gives long content (a checklist being built or filled in) more room
// and its own scroll, instead of stretching the sheet past the screen.
export function openModal(html, { wide = false } = {}) {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal${wide ? ' wide' : ''}">${html}</div>`;
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  document.body.appendChild(backdrop);
  return backdrop.querySelector('.modal');
}

export function closeModal() {
  document.querySelector('.modal-backdrop')?.remove();
}
