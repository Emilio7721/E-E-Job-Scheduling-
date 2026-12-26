import { esc } from './util.js';

/* ---------------------------- mobile preview -------------------------------- */
/* A phone sitting beside the editor, showing what the team will actually get.
   Used by the checklist builder and the knowledge base editor alike, so an
   admin never has to publish something to find out how it reads. */

const PHONE_STATUS_ICONS = `
  <svg class="phone-icons" viewBox="0 0 46 12" width="46" height="12" fill="currentColor" aria-hidden="true">
    <rect x="0" y="7.5" width="2.6" height="4.5" rx="1"/>
    <rect x="4.2" y="5.5" width="2.6" height="6.5" rx="1"/>
    <rect x="8.4" y="3" width="2.6" height="9" rx="1"/>
    <rect x="12.6" y="0.5" width="2.6" height="11.5" rx="1"/>
    <path d="M18.6 4.6a8.2 8.2 0 0 1 9.8 0l-1.4 1.8a6 6 0 0 0-7 0z"/>
    <path d="M20.9 7.6a4.4 4.4 0 0 1 5.2 0l-2.6 3.3z"/>
    <rect x="31" y="2" width="12.4" height="8" rx="2.4" fill="none" stroke="currentColor" stroke-width="1"/>
    <rect x="32.3" y="3.3" width="8.6" height="5.4" rx="1.3"/>
    <path d="M44.6 4.6v2.8a1.7 1.7 0 0 0 0-2.8z"/>
  </svg>`;

// `action` is the button at the foot of the phone; pass '' for a screen that
// has nothing to submit. `reset` offers to redraw the screen — worth having
// where the preview is tappable, pointless where it only mirrors typing.
export function phonePreviewHTML(id, { title = '', subtitle = '', action = '', reset = true } = {}) {
  return `
    <div class="phone-preview" id="${id}">
      <div class="phone-preview-label">Mobile Preview</div>
      <div class="phone">
        <div class="phone-status"><span>9:41</span>${PHONE_STATUS_ICONS}</div>
        <div class="phone-title" data-phone-title>${esc(title)}</div>
        <div class="phone-sub" data-phone-sub>${esc(subtitle)}</div>
        <div class="phone-screen" data-phone-screen></div>
        ${action ? `<div class="phone-foot"><button type="button" class="phone-send" disabled>${esc(action)}</button></div>` : ''}
        <div class="phone-home"></div>
      </div>
      ${reset ? '<button type="button" class="phone-reset" data-phone-reset>↺ Reset preview</button>' : ''}
    </div>`;
}

// Wires one preview up. `paint` returns the screen's HTML; it is called again
// on Reset, which is what clears any Yes / Not Applicable taps.
export function bindPhonePreview(root, paint, { onPaint = null } = {}) {
  const screen = root.querySelector('[data-phone-screen]');
  // Live edits keep their place in the screen; only Reset scrolls back to the
  // top, so typing at the bottom of a long article does not jump.
  const repaint = () => {
    const at = screen.scrollTop;
    screen.innerHTML = paint();
    screen.scrollTop = at;
    onPaint?.(screen);
  };
  const resetBtn = root.querySelector('[data-phone-reset]');
  if (resetBtn) resetBtn.onclick = () => { repaint(); screen.scrollTop = 0; };
  repaint();
  return {
    repaint,
    setTitle: (text) => { root.querySelector('[data-phone-title]').textContent = text; },
    setSubtitle: (text) => { root.querySelector('[data-phone-sub]').textContent = text; },
  };
}

// Taps inside a checklist preview are for looks only — nothing is recorded and
// nothing is uploaded, so the file picker and signature pad stay inert.
export function bindChecklistPreviewTaps(screen) {
  screen.querySelectorAll('[data-answer]').forEach((b) => {
    b.onclick = () => {
      screen.querySelectorAll(`[data-for="${b.dataset.for}"]`)
        .forEach((other) => other.classList.toggle('secondary', other !== b));
    };
  });
  screen.querySelectorAll('input[type="range"]').forEach((input) => {
    const out = screen.querySelector(`[data-out="${input.dataset.input}"]`);
    input.oninput = () => { out.textContent = input.value; };
  });
  screen.querySelectorAll('[data-photo-btn], [data-sign-clear]').forEach((b) => { b.disabled = true; });
}
