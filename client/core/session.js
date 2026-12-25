/* ------------------------------- auth views ------------------------------- */

export function kioskArmed() {
  return localStorage.getItem('ee-kiosk') === '1';
}

export function fmtPhone(p) {
  if (!p) return '';
  return p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : p;
}

// Preferred contact line: phone, else a real email (hides synthetic @ee.local ones).
export function contactOf(u) {
  if (u.phone) return fmtPhone(u.phone);
  return u.email && !u.email.endsWith('@ee.local') ? u.email : '';
}
