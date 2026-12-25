import { openFile } from '../core/files.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { esc, initials, fmtWhen, api } from '../core/util.js';

// Admin overview: every document, who signed it, and downloads.
export async function renderSignedDocs() {
  if (state.me.role !== 'admin') { location.hash = '#/forms'; return; }
  const { forms } = await api('/api/forms/signed-overview');
  shell('Signed Documents', `
    ${forms.length ? forms.map((f) => `
      <div class="card">
        <div class="row" style="margin-bottom:8px">
          <span class="grow">
            <div style="font-weight:700">${esc(f.title)}</div>
            <div class="sub">${esc(f.doc_name || 'document.pdf')} · <b>${f.signers.length} of ${f.headcount}</b> signed</div>
          </span>
          ${f.signers.length ? `<button class="btn small" data-all-form="${f.id}">Download all</button>` : ''}
        </div>
        ${f.signers.map((sg) => `
          <div class="row detail-person">
            <span class="avatar" style="background:${esc(sg.user_color || '#888')}">${esc(initials(sg.user_name || '?'))}</span>
            <span class="grow">
              <div style="font-weight:600">${esc(sg.user_name || 'Removed user')}</div>
              <div class="sub accepted">✓ Signed ${fmtWhen(sg.signed_at || sg.created_at)}</div>
            </span>
            <button class="btn small secondary" data-pdf="${f.id}:${sg.submission_id}">PDF</button>
          </div>`).join('')}
        ${f.pending.length ? `<div class="sub" style="margin-top:10px">Still waiting on: ${f.pending.map((p) => esc(p.name)).join(', ')}</div>` : '<div class="sub accepted" style="margin-top:10px">✓ Everyone has signed</div>'}
      </div>`).join('') : '<div class="empty"><div class="big">📁</div>No documents uploaded yet</div>'}
  `, { back: () => { location.hash = '#/forms'; } });

  document.querySelectorAll('[data-pdf]').forEach((b) => {
    const [formId, subId] = b.dataset.pdf.split(':');
    b.onclick = () => openFile(`/api/forms/${formId}/submissions/${subId}/pdf`);
  });
  document.querySelectorAll('[data-all-form]').forEach((b) => {
    b.onclick = () => {
      const f = forms.find((x) => x.id === Number(b.dataset.allForm));
      f.signers.forEach((sg, i) => setTimeout(
        () => openFile(`/api/forms/${f.id}/submissions/${sg.submission_id}/pdf`), i * 400));
    };
  });
}
