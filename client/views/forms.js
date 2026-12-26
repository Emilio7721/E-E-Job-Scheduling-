import { openFile } from '../core/files.js';
import { loadDraft, saveDraft, clearDraft, draftAgo, showDraftState } from '../core/drafts.js';
import { isIOS } from '../core/push.js';
import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { initSignaturePad } from '../core/signature.js';
import { state } from '../core/state.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, initials, fmtWhen, api } from '../core/util.js';

/* ---------------------------------- forms ----------------------------------- */

export async function renderForms() {
  const { forms } = await api('/api/forms');
  const isAdmin = state.me.role === 'admin';
  shell('Documents', `
    ${isAdmin ? `<button class="btn secondary" id="goto-signed" style="margin-bottom:14px">📁 Signed documents & who\u2019s completed them</button>` : ''}
    ${forms.length ? forms.map((f) => `
      <div class="card">
        <div class="row">
          <span class="venue-icon" style="background:var(--brand)">📄</span>
          <span class="grow">
            <div style="font-weight:700">${esc(f.title)}</div>
            ${f.description ? `<div class="sub">${esc(f.description)}</div>` : ''}
            <div class="sub">
              ${f.doc_name ? `${esc(f.doc_name)}${f.doc_pages ? ` · ${f.doc_pages} page${f.doc_pages === 1 ? '' : 's'}` : ''}` : 'Document'}
              ${isAdmin ? `<br><b>${f.signed_count} of ${f.headcount}</b> signed · ${f.field_count ? `${f.field_count} signature field${f.field_count === 1 ? '' : 's'} placed` : 'signature page appended'}` : (f.my_submissions ? '<br>✅ You signed this' : '<br>⏳ Awaiting your signature')}
            </div>
          </span>
        </div>
        <div class="shift-actions">
          <button class="btn small secondary" data-view-doc="${f.id}">Read</button>
          <button class="btn small" data-fill="${f.id}">${f.my_submissions ? 'Sign again' : 'Sign'}</button>
          ${isAdmin ? `<button class="btn small secondary" data-place="${f.id}">✍️ Place</button>` : ''}
          ${isAdmin ? `<button class="btn small secondary" data-subs="${f.id}">Signers</button>` : ''}
          ${isAdmin ? `<button class="btn small danger" data-del-form="${f.id}">Delete</button>` : ''}
        </div>
      </div>`).join('') : `<div class="empty"><div class="big">📄</div>No documents yet${isAdmin ? '<br>Tap ＋ to upload a PDF for the team to sign' : ''}</div>`}
  `, { back: () => { location.hash = '#/more'; }, fab: isAdmin && 'Upload document' });

  if (isAdmin) {
    document.getElementById('fab').onclick = openDocumentUpload;
    document.getElementById('goto-signed').onclick = () => { location.hash = '#/signed'; };
  }
  document.querySelectorAll('[data-view-doc]').forEach((b) => {
    b.onclick = () => openFile(`/api/forms/${b.dataset.viewDoc}/document`);
  });
  document.querySelectorAll('[data-fill]').forEach((b) => {
    b.onclick = () => openSignDocument(forms.find((f) => f.id === Number(b.dataset.fill)));
  });
  document.querySelectorAll('[data-subs]').forEach((b) => {
    b.onclick = () => openFormStatus(Number(b.dataset.subs));
  });
  document.querySelectorAll('[data-place]').forEach((b) => {
    b.onclick = () => { location.hash = `#/place/${b.dataset.place}`; };
  });
  document.querySelectorAll('[data-del-form]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Delete this document? Signed copies already collected stay downloadable.')) return;
      await api(`/api/forms/${b.dataset.delForm}`, { method: 'DELETE' });
      render();
    };
  });
}

function openDocumentUpload() {
  const modal = openModal(`
    <h3>Upload a document</h3>
    <p class="sub">The team reads it and signs it as-is. PDF only, up to 12 MB.</p>
    <form id="doc-form">
      <label>Title</label><input name="title" required placeholder="e.g. Employee Handbook Acknowledgment">
      <label>Description (optional)</label><input name="description" placeholder="Shown under the title">
      <label>PDF file</label>
      <input name="file" id="doc-file" type="file" accept="application/pdf,.pdf" required>
      <div class="sub" id="doc-file-note" style="margin-top:6px"></div>
      <div class="actions"><button type="submit" class="btn" id="doc-submit">Upload & notify team</button></div>
    </form>
  `);
  const fileInput = modal.querySelector('#doc-file');
  const note = modal.querySelector('#doc-file-note');
  fileInput.onchange = () => {
    const f = fileInput.files[0];
    note.textContent = f ? `${f.name} · ${(f.size / 1024 / 1024).toFixed(1)} MB` : '';
  };
  modal.querySelector('#doc-form').onsubmit = async (e) => {
    e.preventDefault();
    const file = fileInput.files[0];
    if (!file) return toast('Choose a PDF first');
    if (file.size > 12 * 1024 * 1024) return toast('That PDF is over 12 MB');
    const btn = modal.querySelector('#doc-submit');
    btn.disabled = true; btn.textContent = 'Uploading…';
    try {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read that file'));
        reader.readAsDataURL(file);
      });
      const fd = new FormData(e.target);
      await api('/api/forms', {
        method: 'POST',
        body: {
          title: fd.get('title'),
          description: fd.get('description') || '',
          file: { name: file.name, data },
        },
      });
      closeModal(); toast('Uploaded — team notified');
      render();
    } catch (err) {
      toast(err.message);
      btn.disabled = false; btn.textContent = 'Upload & notify team';
    }
  };
}

function openSignDocument(form) {
  const draft = loadDraft('document', form.id);
  const modal = openModal(`
    <h3>${esc(form.title)}</h3>
    ${form.description ? `<p class="sub">${esc(form.description)}</p>` : ''}
    ${isIOS() ? `
      <div class="doc-card">
        <div class="doc-card-ico">📄</div>
        <div>
          <div style="font-weight:700">${esc(form.doc_name || 'document.pdf')}</div>
          <div class="sub">${form.doc_pages ? `${form.doc_pages} page${form.doc_pages === 1 ? '' : 's'} · ` : ''}Tap below to read it</div>
        </div>
      </div>` : `
      <div class="doc-preview">
        <iframe src="/api/forms/${form.id}/document#view=FitH" title="Document preview"></iframe>
      </div>`}
    <button type="button" class="btn secondary" id="open-doc">📄 Open document full screen</button>
    <form id="sign-form">
      ${draft ? `<div class="review-banner">↩︎ Picked up where you left off — saved ${esc(draftAgo(draft.saved_at))}${
        draft.trimmed ? ' (the signature was too big to hold)' : ''}.</div>` : ''}
      <label class="check-label"><input type="checkbox" id="read-ack" required style="width:auto" ${draft?.read ? 'checked' : ''}> I have read this document</label>
      <div class="sign-block">
        <div class="sign-head">Signature</div>
        <label>Type your full legal name</label>
        <input name="signed_name" required autocomplete="name" placeholder="Jane Doe" value="${esc(draft?.signed_name ?? state.me.name)}">
        <label>Draw your signature</label>
        <div class="sign-pad-wrap">
          <canvas id="sign-pad" class="sign-pad"></canvas>
          <button type="button" class="sign-clear" id="sign-clear">Clear</button>
        </div>
        <p class="hint">By signing you agree this electronic signature is the legal equivalent of your handwritten signature on this document.</p>
      </div>
      <div class="draft-note" id="sign-draft-note"></div>
      <div class="actions">
        <button type="button" class="btn secondary" id="sign-cancel">Close</button>
        <button type="submit" class="btn">Sign document</button>
      </div>
    </form>
  `);

  const ack = modal.querySelector('#read-ack');
  const nameInput = modal.querySelector('[name="signed_name"]');
  const note = modal.querySelector('#sign-draft-note');
  // The tick, the typed name and the drawn signature are all kept as they
  // happen, so reading a long PDF and coming back later starts where it stopped.
  const keep = () => {
    const full = { read: ack.checked, signed_name: nameInput.value, signature: pad.isEmpty() ? '' : pad.toDataURL() };
    showDraftState(note, saveDraft('document', form.id, full, {
      fallback: { read: full.read, signed_name: full.signed_name },
    }));
  };

  const pad = initSignaturePad(modal.querySelector('#sign-pad'), modal.querySelector('#sign-clear'), { onChange: keep });
  if (draft?.signature) pad.load(draft.signature);
  ack.onchange = keep;
  nameInput.oninput = keep;

  modal.querySelector('#open-doc').onclick = () => openFile(`/api/forms/${form.id}/document`);
  modal.querySelector('#sign-cancel').onclick = closeModal;
  modal.querySelector('#sign-form').onsubmit = async (e) => {
    e.preventDefault();
    if (pad.isEmpty()) return toast('Please draw your signature');
    try {
      await api(`/api/forms/${form.id}/submit`, {
        method: 'POST',
        body: { signature: pad.toDataURL(), signed_name: e.target.elements.signed_name.value },
      });
      clearDraft('document', form.id);
      closeModal(); toast('Signed ✅');
      render();
    } catch (err) { toast(err.message); }
  };
}

// Admin view: who has completed a form, with per-person PDF downloads.
async function openFormStatus(formId) {
  const { form, people } = await api(`/api/forms/${formId}/status`);
  const done = people.filter((p) => p.submission_id);
  const modal = openModal(`
    <h3>${esc(form.title)}</h3>
    <p class="sub"><b>${done.length} of ${people.length}</b> completed</p>
    <div class="detail-people" style="margin-top:12px">
      ${people.map((p) => `
        <div class="row detail-person">
          <span class="avatar lg" style="background:${esc(p.color)}">${esc(initials(p.name))}</span>
          <span class="grow">
            <div style="font-weight:700">${esc(p.name)}</div>
            <div class="sub ${p.submission_id ? 'accepted' : 'pending'}">
              ${p.submission_id ? `✓ ${p.signed_at ? 'Signed' : 'Submitted'} ${fmtWhen(p.created_at)}` : '• Not completed yet'}
            </div>
          </span>
          ${p.submission_id ? `<button class="btn small secondary" data-pdf="${p.submission_id}">PDF</button>` : ''}
        </div>`).join('')}
    </div>
    <div class="actions">
      <button class="btn secondary" id="status-close">Close</button>
      ${done.length ? `<button class="btn" id="download-all">Download all (${done.length})</button>` : ''}
    </div>
  `);
  modal.querySelector('#status-close').onclick = closeModal;
  modal.querySelectorAll('[data-pdf]').forEach((b) => {
    b.onclick = () => openFile(`/api/forms/${formId}/submissions/${b.dataset.pdf}/pdf`);
  });
  const all = modal.querySelector('#download-all');
  if (all) all.onclick = () => {
    // Staggered so the browser does not swallow the batch as a popup flood.
    done.forEach((p, i) => setTimeout(
      () => openFile(`/api/forms/${formId}/submissions/${p.submission_id}/pdf`), i * 400));
  };
}
