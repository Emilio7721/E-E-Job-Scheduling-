import { state } from './state.js';

/* ------------------------------- saved drafts ------------------------------- */

/* Half-filled forms are kept on the device, one draft per person per form, so
   a phone call, a locked screen or a closed tab in the middle of a checklist
   costs nothing — reopening it puts every answer back where it was. */

const DRAFT_TTL_MS = 30 * 24 * 3600 * 1000; // a month of grace, then it lapses

function draftKey(kind, id) {
  return `ee-draft:${state.me?.id || 0}:${kind}:${id}`;
}

export function loadDraft(kind, id) {
  try {
    const raw = localStorage.getItem(draftKey(kind, id));
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!draft?.saved_at || Date.now() - draft.saved_at > DRAFT_TTL_MS) {
      clearDraft(kind, id);
      return null;
    }
    return draft;
  } catch { return null; }
}

// Photos and signatures are big; if the device refuses the whole draft, the
// caller's lighter `fallback` (usually the same answers minus the images) is
// still worth keeping. Returns 'full', 'trimmed' or 'failed'.
export function saveDraft(kind, id, data, { fallback = null } = {}) {
  const write = (payload) => {
    localStorage.setItem(draftKey(kind, id), JSON.stringify({ ...payload, saved_at: Date.now() }));
  };
  try {
    write(data);
    return 'full';
  } catch {
    if (!fallback) return 'failed';
    try { write({ ...fallback, trimmed: true }); return 'trimmed'; }
    catch { return 'failed'; }
  }
}

export function clearDraft(kind, id) {
  try { localStorage.removeItem(draftKey(kind, id)); } catch {}
}

export function draftAgo(savedAt) {
  const mins = Math.round((Date.now() - savedAt) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return new Date(savedAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// The line under a form that says the work is safe. `state` is 'full',
// 'trimmed' or 'failed', matching what saveDraft() managed to store.
export function showDraftState(el, state) {
  if (!el) return;
  if (state === 'failed') {
    el.className = 'draft-note warn';
    el.textContent = '⚠️ This device is out of storage — send before closing the app.';
  } else if (state === 'trimmed') {
    el.className = 'draft-note warn';
    el.textContent = '⚠️ Answers saved, but photos and signatures are too big to hold — send before closing.';
  } else {
    el.className = 'draft-note';
    el.textContent = '✓ Saved on this device — you can close the app and come back.';
  }
}
