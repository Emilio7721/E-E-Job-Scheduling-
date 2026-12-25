const fs = require('node:fs');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { db } = require('./db');

// Builds the signed copy: the original document with a signature page appended.
async function buildSignedPdf(form, { signerName, typedName, signature, signedAt, shortDate, docId, contact }) {
  const original = await fs.promises.readFile(form.doc_path);
  const pdf = await PDFDocument.load(original, { ignoreEncryption: true });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  // Stamp wherever the admin placed fields on the document itself.
  const placed = db.prepare('SELECT page, kind, x, y, w, h FROM signature_fields WHERE form_id = ? ORDER BY id').all(form.id);
  let sigImage = null;
  if (placed.some((f) => f.kind === 'signature') && signature) {
    try { sigImage = await pdf.embedPng(Buffer.from(signature.split(',').pop(), 'base64')); }
    catch { sigImage = null; }
  }
  for (const f of placed) {
    if (f.page >= pdf.getPageCount()) continue;
    const target = pdf.getPage(f.page);
    if (f.kind === 'signature') {
      if (!sigImage) continue;
      // Fit inside the box without distorting the handwriting.
      const scale = Math.min(f.w / sigImage.width, f.h / sigImage.height);
      const dw = sigImage.width * scale;
      const dh = sigImage.height * scale;
      target.drawImage(sigImage, { x: f.x + (f.w - dw) / 2, y: f.y + (f.h - dh) / 2, width: dw, height: dh });
    } else {
      const text = f.kind === 'date' ? shortDate : (typedName || signerName);
      const size = Math.min(12, Math.max(7, f.h * 0.62));
      target.drawText(text, { x: f.x + 2, y: f.y + (f.h - size) / 2 + 1, size, font, color: rgb(0, 0, 0) });
    }
  }

  const last = pdf.getPage(pdf.getPageCount() - 1);
  const { width, height } = last.getSize();
  const page = pdf.addPage([width, height]);
  const margin = 54;
  let y = height - margin;

  const line = (text, { size = 11, f = font, color = rgb(0, 0, 0), gap = 16 } = {}) => {
    page.drawText(text, { x: margin, y, size, font: f, color });
    y -= gap;
  };

  line('E&E Management', { size: 18, f: bold, gap: 14 });
  line('Event Services and More', { size: 9, color: rgb(0.4, 0.4, 0.4), gap: 26 });
  line('Signature Page', { size: 15, f: bold, gap: 20 });
  line(form.title, { size: 12, f: bold, gap: 14 });
  line(`Document: ${form.doc_name || 'document.pdf'}`, { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 26 });

  page.drawLine({
    start: { x: margin, y }, end: { x: width - margin, y },
    thickness: 0.8, color: rgb(0.8, 0.8, 0.8),
  });
  y -= 30;

  line('Signed by', { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 15 });
  line(signerName, { size: 13, f: bold, gap: 30 });

  if (signature) {
    try {
      const png = await pdf.embedPng(Buffer.from(signature.split(',').pop(), 'base64'));
      const w = 220;
      const h = (png.height / png.width) * w;
      page.drawImage(png, { x: margin, y: y - h + 10, width: w, height: h });
      y -= h + 6;
    } catch { /* a corrupt signature image must not block the document */ }
  }

  page.drawLine({
    start: { x: margin, y }, end: { x: margin + 240, y },
    thickness: 1, color: rgb(0.2, 0.2, 0.2),
  });
  y -= 16;
  line(typedName || signerName, { size: 11, gap: 18 });
  line(`Signed electronically on ${signedAt}`, { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 13 });
  line(`Signer: ${signerName}${contact ? ' · ' + contact : ''}`, { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 13 });
  line(`Document ID ${docId}`, { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 13 });
  line('This electronic signature is the legal equivalent of a handwritten signature.', {
    size: 8, color: rgb(0.5, 0.5, 0.5), gap: 13,
  });

  return Buffer.from(await pdf.save());
}

module.exports = { buildSignedPdf };
