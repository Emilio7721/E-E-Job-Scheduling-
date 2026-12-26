import { openModal } from './ui.js';
import { esc } from './util.js';

/* -------------------------------- PIN pad ---------------------------------- */

export function pinPadHTML() {
  return `
    <div class="pin-dots">${'<span></span>'.repeat(5)}</div>
    <div class="pin-err"></div>
    <div class="pin-pad">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, '⌫'].map((k) => (
        k === '' ? '<span></span>' : `<button type="button" data-key="${k}">${k}</button>`
      )).join('')}
    </div>`;
}

// Wires a rendered pinPadHTML() inside `root`; calls onComplete(pin) at 5 digits.
// onComplete may throw — the message is shown and the pad resets.
export function bindPinPad(root, onComplete) {
  let pin = '';
  let busy = false;
  const dots = root.querySelectorAll('.pin-dots span');
  const err = root.querySelector('.pin-err');
  const draw = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
  root.querySelectorAll('[data-key]').forEach((b) => {
    b.onclick = async () => {
      if (busy) return;
      err.textContent = '';
      if (b.dataset.key === '⌫') pin = pin.slice(0, -1);
      else if (pin.length < 5) pin += b.dataset.key;
      draw();
      if (pin.length === 5) {
        busy = true;
        try { await onComplete(pin); }
        catch (e) { err.textContent = e.message; }
        pin = ''; draw(); busy = false;
      }
    };
  });
}

export function openPinPad(title, onComplete) {
  const modal = openModal(`
    <h3 style="text-align:center">${esc(title)}</h3>
    <p class="sub" style="text-align:center">Your 5-digit PIN is shown in Settings.</p>
    ${pinPadHTML()}
  `);
  bindPinPad(modal, onComplete);
}
