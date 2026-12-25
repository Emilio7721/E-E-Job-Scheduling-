const { PDFDocument } = require('pdf-lib');
const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { notify, adminIds } = require('../lib/notify');
const { fmtStamp } = require('../lib/time');
const { decodeDataUrl, uploadName, saveFile, readFile, sendStored } = require('../lib/uploads');
const { buildSignedPdf } = require('../lib/signed-pdf');
const events = require('../lib/events');

/* ---------------------------------- forms ----------------------------------- */

router.get('/api/forms', requireAuth, async (req, res) => {
  const { n: headcount } = await db.get('SELECT COUNT(*) AS n FROM users');
  const forms = (await db.all(`
    SELECT f.*,
      (SELECT COUNT(*) FROM form_submissions WHERE form_id = f.id AND user_id = ?) AS my_submissions,
      (SELECT COUNT(DISTINCT user_id) FROM form_submissions WHERE form_id = f.id) AS signed_count,
      (SELECT COUNT(*) FROM signature_fields WHERE form_id = f.id) AS field_count
    FROM forms f WHERE f.archived = 0 ORDER BY f.id DESC
  `, req.user.id)).map((f) => ({ ...f, fields: JSON.parse(f.fields), headcount }));
  res.json({ forms });
});

// Admins upload a PDF; the team signs that document as-is.
router.post('/api/forms', requireAuth, requireAdmin, async (req, res) => {
  const { title, description = '', file } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Document title is required' });
  if (!file?.data || typeof file.data !== 'string') return res.status(400).json({ error: 'Choose a PDF to upload' });

  const bytes = decodeDataUrl(file.data);
  if (!bytes.length) return res.status(400).json({ error: 'That file is empty' });
  if (bytes.length > 12 * 1024 * 1024) return res.status(400).json({ error: 'PDFs must be under 12 MB' });
  if (bytes.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ error: 'Only PDF documents can be uploaded' });

  let pages;
  try { pages = (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount(); }
  catch { return res.status(400).json({ error: 'That PDF could not be opened — try re-saving it' }); }

  const docPath = await saveFile(uploadName('', '.pdf'), bytes, 'application/pdf');

  const newId = await db.insert('INSERT INTO forms (title, description, fields, require_signature, doc_name, doc_path, doc_pages, created_by) VALUES (?, ?, ?, 1, ?, ?, ?, ?)', title.trim(), String(description).trim(), '[]',
    String(file.name || 'document.pdf').slice(0, 200), docPath, pages, req.user.id);

  events.broadcast('forms', {});
  const members = (await db.all('SELECT id FROM users WHERE id != ?', req.user.id)).map((r) => r.id);
  await notify(members, {
    title: `New document to sign: ${title.trim()}`,
    body: 'Tap to read and sign it',
    url: '/#/forms',
    category: 'documents',
  });
  res.json({ form: await db.get('SELECT * FROM forms WHERE id = ?', newId) });
});

const FIELD_KINDS = ['signature', 'date', 'name'];

// Where each stamp goes on the uploaded PDF. Coordinates arrive already
// converted to PDF points by the placement screen, so no rotation math here.
router.get('/api/forms/:id/fields', requireAuth, async (req, res) => {
  const fields = await db.all('SELECT id, page, kind, x, y, w, h FROM signature_fields WHERE form_id = ? ORDER BY id', Number(req.params.id));
  res.json({ fields });
});

router.put('/api/forms/:id/fields', requireAuth, requireAdmin, async (req, res) => {
  const form = await db.get('SELECT * FROM forms WHERE id = ?', Number(req.params.id));
  if (!form) return res.status(404).json({ error: 'Document not found' });
  const incoming = Array.isArray(req.body?.fields) ? req.body.fields : null;
  if (!incoming) return res.status(400).json({ error: 'No fields supplied' });
  if (incoming.length > 60) return res.status(400).json({ error: 'That is too many fields for one document' });

  const clean = [];
  for (const f of incoming) {
    const page = Number(f.page);
    const [x, y, w, h] = [Number(f.x), Number(f.y), Number(f.w), Number(f.h)];
    if (!Number.isInteger(page) || page < 0 || page >= (form.doc_pages || 1)) {
      return res.status(400).json({ error: 'A field points at a page that does not exist' });
    }
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
      return res.status(400).json({ error: 'A field has an invalid position' });
    }
    if (!FIELD_KINDS.includes(f.kind)) return res.status(400).json({ error: 'Unknown field type' });
    clean.push({ page, kind: f.kind, x, y, w, h });
  }

  await tx(async () => {
    await db.run('DELETE FROM signature_fields WHERE form_id = ?', form.id);
    await db.insertMany('signature_fields', ['form_id', 'page', 'kind', 'x', 'y', 'w', 'h'], clean.map((f) => [form.id, f.page, f.kind, f.x, f.y, f.w, f.h]));
  });
  events.broadcast('forms', {});
  res.json({ ok: true, count: clean.length });
});

// The original document, for reading before signing.
router.get('/api/forms/:id/document', requireAuth, async (req, res) => {
  const form = await db.get('SELECT * FROM forms WHERE id = ?', Number(req.params.id));
  const sent = await sendStored(res, form?.doc_path, 'application/pdf', {
    'Content-Disposition': `inline; filename="${(form?.doc_name || 'document.pdf').replace(/[^\w.-]+/g, '_')}"`,
  });
  if (!sent) res.status(404).json({ error: 'Document not found' });
});

router.delete('/api/forms/:id', requireAuth, requireAdmin, async (req, res) => {
  await db.run('UPDATE forms SET archived = 1 WHERE id = ?', Number(req.params.id));
  events.broadcast('forms', {});
  res.json({ ok: true });
});


router.post('/api/forms/:id/submit', requireAuth, async (req, res) => {
  const form = await db.get('SELECT * FROM forms WHERE id = ? AND archived = 0', Number(req.params.id));
  if (!form) return res.status(404).json({ error: 'Document not found' });

  let { signature = null, signed_name = '' } = req.body || {};
  signed_name = String(signed_name).trim().slice(0, 120);
  if (!signed_name) return res.status(400).json({ error: 'Type your full name to sign' });
  if (typeof signature !== 'string' || !signature.startsWith('data:image/png;base64,')) {
    return res.status(400).json({ error: 'Draw your signature to sign' });
  }
  if (signature.length > 400000) return res.status(400).json({ error: 'Signature image is too large' });

  const signedAtIso = new Date().toISOString();
  const newId = await db.insert('INSERT INTO form_submissions (form_id, user_id, answers, signature, signed_name, signed_at) VALUES (?, ?, ?, ?, ?, ?)', form.id, req.user.id, '{}', signature, signed_name, signedAtIso);
  const submissionId = newId;

  // Stamp the signature into a copy of the uploaded document and keep that
  // file — it is the artifact admins download later.
  if (form.doc_path) {
    try {
      const original = await readFile(form.doc_path);
      if (!original) throw new Error('the uploaded document is missing');
      const signedAt = fmtStamp(signedAtIso, { dateStyle: 'long', timeStyle: 'short' });
      const pdfBytes = await buildSignedPdf(original, form, {
        signerName: req.user.name,
        typedName: signed_name,
        signature,
        signedAt,
        shortDate: fmtStamp(signedAtIso, { month: 'numeric', day: 'numeric', year: 'numeric' }),
        docId: `${form.id}-${submissionId}`,
        contact: req.user.phone || '',
      });
      const outPath = await saveFile(`signed-${form.id}-${submissionId}.pdf`, pdfBytes, 'application/pdf');
      await db.run('UPDATE form_submissions SET signed_path = ? WHERE id = ?', outPath, submissionId);
    } catch (err) {
      console.error('signed pdf generation failed:', err.message);
    }
  }

  events.broadcast('forms', {});
  await notify(await adminIds(req.user.id), {
    title: `${req.user.name} signed "${form.title}"`,
    body: 'Tap to review or download the signed copy',
    url: '/#/signed',
    category: 'admin',
  });
  res.json({ ok: true });
});

// Who has completed a form and who still owes it.
router.get('/api/forms/:id/status', requireAuth, requireAdmin, async (req, res) => {
  const form = await db.get('SELECT * FROM forms WHERE id = ?', Number(req.params.id));
  if (!form) return res.status(404).json({ error: 'Form not found' });
  const people = await db.all(`
    SELECT u.id, u.name, u.color,
           s.id AS submission_id, s.signed_at, s.created_at
    FROM users u
    LEFT JOIN form_submissions s
      ON s.user_id = u.id
     AND s.id = (SELECT MAX(id) FROM form_submissions WHERE form_id = ? AND user_id = u.id)
    ORDER BY u.name
  `, form.id);
  res.json({ form: { ...form, fields: JSON.parse(form.fields) }, people });
});

router.get('/api/forms/:id/submissions', requireAuth, async (req, res) => {
  const form = await db.get('SELECT * FROM forms WHERE id = ?', Number(req.params.id));
  if (!form) return res.status(404).json({ error: 'Form not found' });
  let sql = `
    SELECT s.*, u.name AS user_name, u.color AS user_color
    FROM form_submissions s LEFT JOIN users u ON u.id = s.user_id
    WHERE s.form_id = ?`;
  const params = [form.id];
  if (req.user.role !== 'admin') { sql += ' AND s.user_id = ?'; params.push(req.user.id); }
  sql += ' ORDER BY s.id DESC LIMIT 200';
  const submissions = (await db.all(sql, ...params)).map((s) => ({ ...s, answers: JSON.parse(s.answers) }));
  res.json({ form: { ...form, fields: JSON.parse(form.fields) }, submissions });
});

// Download the signed copy of a document.
router.get('/api/forms/:id/submissions/:sid/pdf', requireAuth, async (req, res) => {
  const form = await db.get('SELECT * FROM forms WHERE id = ?', Number(req.params.id));
  if (!form) return res.status(404).json({ error: 'Document not found' });
  const sub = await db.get(`
    SELECT s.*, u.name AS user_name FROM form_submissions s
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.form_id = ?
  `, Number(req.params.sid), form.id);
  if (!sub) return res.status(404).json({ error: 'Signature not found' });
  // Members may download their own copy; admins may download anyone's.
  if (req.user.role !== 'admin' && sub.user_id !== req.user.id) {
    return res.status(403).json({ error: 'Not allowed' });
  }
  const safe = `${form.title}-${sub.user_name || 'signed'}`.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const sent = await sendStored(res, sub.signed_path, 'application/pdf', { 'Content-Disposition': `attachment; filename="${safe}.pdf"` });
  if (!sent) res.status(404).json({ error: 'Signed file is not available' });
});

// Every document with who has signed it — the admin overview.
router.get('/api/forms/signed-overview', requireAuth, requireAdmin, async (req, res) => {
  const people = await db.all('SELECT id, name, color FROM users ORDER BY name');
  const latest = Map.groupBy(await db.all(`
    SELECT s.form_id, s.id AS submission_id, s.signed_at, s.created_at, s.user_id, u.name AS user_name, u.color AS user_color
    FROM form_submissions s LEFT JOIN users u ON u.id = s.user_id
    WHERE s.id IN (SELECT MAX(id) FROM form_submissions WHERE user_id IS NOT NULL GROUP BY form_id, user_id)
    ORDER BY s.id DESC
  `), (s) => s.form_id);
  const forms = (await db.all('SELECT * FROM forms WHERE archived = 0 ORDER BY id DESC')).map((f) => {
    const signers = (latest.get(f.id) || []).map(({ form_id, ...rest }) => rest);
    const signedIds = new Set(signers.map((x) => x.user_id));
    return {
      id: f.id, title: f.title, doc_name: f.doc_name, created_at: f.created_at,
      signers,
      pending: people.filter((p) => !signedIds.has(p.id)),
      headcount: people.length,
    };
  });
  res.json({ forms });
});

module.exports = router;
