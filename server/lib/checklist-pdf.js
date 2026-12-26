const fs = require('node:fs');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { fmtStamp, utcIso, weekDays, weekEnd } = require('./time');
const { PNG_MAGIC } = require('./uploads');

/* ---------------------------- the weekly PDF -------------------------------- */
/* One week of filled-in checklists as a paper record: every submission, every
   answer, with the photos and signatures that came with it. */

// The standard fonts are WinAnsi, so a stray emoji in a label would throw
// mid-render. Fold the punctuation people actually paste, drop the rest.
const PDF_SUBS = [
  [/[‘’‚‛]/g, "'"],  // curly single quotes
  [/[“”„]/g, '"'],   // curly double quotes
  [/[–—]/g, '-'],    // en and em dashes
  [/…/g, '...'],     // ellipsis
  [/[   ]/g, ' '],   // non-breaking and figure spaces
  [/[•·]/g, '-'],    // bullets
];
function pdfSafe(text) {
  let s = String(text ?? '');
  for (const [re, to] of PDF_SUBS) s = s.replace(re, to);
  return s.replace(/[^\x20-\x7E\xA1-\xFF]/g, '').trimEnd();
}

// pdf-lib draws a string as one line, so wrapping is ours to do.
function wrapText(text, font, size, width) {
  const lines = [];
  for (const para of pdfSafe(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
      if (line) lines.push(line);
      line = word;
      // A single word wider than the column still has to break somewhere.
      while (font.widthOfTextAtSize(line, size) > width && line.length > 1) {
        let cut = line.length;
        while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines.length ? lines : [''];
}

function fmtWeekRange(week) {
  const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  return `${day(week)} - ${day(weekEnd(week))}`;
}

async function buildChecklistWeekPdf(sections, { week, title }) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const [W, H] = [612, 792];
  const margin = 54;
  const colWidth = W - margin * 2;
  const grey = rgb(0.35, 0.35, 0.35);
  let page = null;
  let y = 0;

  const newPage = () => { page = pdf.addPage([W, H]); y = H - margin; };
  // Start a fresh page when what comes next would not fit above the footer.
  const room = (height) => { if (!page || y - height < margin + 22) newPage(); };

  const text = (body, { size = 11, f = font, color = rgb(0, 0, 0), gap = 15, indent = 0 } = {}) => {
    for (const line of wrapText(body, f, size, colWidth - indent)) {
      room(gap);
      page.drawText(line, { x: margin + indent, y: y - size, size, font: f, color });
      y -= gap;
    }
  };
  const rule = (color = rgb(0.85, 0.85, 0.85)) => {
    room(12);
    page.drawLine({ start: { x: margin, y }, end: { x: W - margin, y }, thickness: 0.8, color });
    y -= 12;
  };
  const gap = (h) => { y -= h; };

  newPage();
  text('E&E Management', { size: 18, f: bold, gap: 15 });
  text('Event Services and More', { size: 9, color: grey, gap: 24 });
  text(title, { size: 15, f: bold, gap: 19 });
  text(`Week of ${fmtWeekRange(week)}`, { size: 11, f: bold, gap: 15 });
  text(`Generated ${fmtStamp(new Date().toISOString(), { dateStyle: 'long', timeStyle: 'short' })}`,
    { size: 9, color: grey, gap: 20 });
  rule(rgb(0.7, 0.7, 0.7));

  const dayName = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });

  for (const section of sections) {
    gap(8);
    room(60);
    text(section.title, { size: 13, f: bold, gap: 16 });
    text(`Venue: ${section.venue || 'No venue'}  -  ${section.submissions.length} submitted this week`,
      { size: 9.5, color: grey, gap: 14 });

    // Day-by-day, so an empty Wednesday is as visible as a busy Friday.
    const byDay = weekDays(week).map((d) => {
      const n = section.submissions.filter((s) => s.day === d).length;
      return `${dayName(d)}: ${n || '-'}`;
    });
    text(byDay.join('   '), { size: 9, color: grey, gap: 16 });

    if (!section.submissions.length) {
      text('Nothing was submitted for this checklist during the week.', { size: 10, color: grey, gap: 16 });
      rule();
      continue;
    }

    const answerable = section.fields.filter((f) => f.type !== 'section' && f.type !== 'note');
    for (const sub of [...section.submissions].reverse()) {
      gap(6);
      room(70);
      text(`${sub.user_name || 'Someone'}  -  ${fmtStamp(utcIso(sub.created_at), { dateStyle: 'medium', timeStyle: 'short' })}`,
        { size: 11, f: bold, gap: 14 });
      if (sub.shift_title) text(`Job: ${sub.shift_title}`, { size: 9, color: grey, gap: 14 });

      for (const field of answerable) {
        const value = sub.answers[field.id];
        text(field.label, { size: 10, f: bold, gap: 13, indent: 12 });

        if (field.type === 'photo') {
          const image = await embedStoredImage(pdf, sub.photoPaths?.[field.id]);
          if (!image) { text('-- no photo --', { size: 10, color: grey, gap: 14, indent: 24 }); continue; }
          const w = Math.min(190, image.width);
          const h = (image.height / image.width) * w;
          room(h + 10);
          page.drawImage(image, { x: margin + 24, y: y - h, width: w, height: h });
          y -= h + 10;
          continue;
        }
        if (field.type === 'signature' && typeof value === 'string' && value.startsWith('data:image')) {
          const image = await embedDataUrl(pdf, value);
          if (image) {
            const w = Math.min(170, image.width);
            const h = (image.height / image.width) * w;
            room(h + 10);
            page.drawImage(image, { x: margin + 24, y: y - h, width: w, height: h });
            y -= h + 10;
            continue;
          }
        }
        text(answerText(field, value), { size: 10, gap: 14, indent: 24 });
      }
      rule();
    }
  }

  // Numbered once everything is laid out, so the total is known.
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    p.drawText(`Page ${i + 1} of ${pages.length}`, {
      x: margin, y: margin - 20, size: 8, font, color: rgb(0.55, 0.55, 0.55),
    });
  });

  return Buffer.from(await pdf.save());
}

function answerText(field, value) {
  if (value === undefined || value === null || value === '') return '-- not answered --';
  if (field.type === 'check') return value === 'yes' ? 'Yes' : 'Not Applicable';
  if (field.type === 'scale') return `${value} / 10`;
  if (field.type === 'datetime') return fmtStamp(value, { dateStyle: 'medium', timeStyle: 'short' });
  if (field.type === 'signature') return 'Signed';
  return String(value);
}

async function embedStoredImage(pdf, filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const bytes = await fs.promises.readFile(filePath);
    const isPng = bytes.subarray(0, 8).toString('hex') === PNG_MAGIC;
    return isPng ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  } catch { return null; }
}

async function embedDataUrl(pdf, dataUrl) {
  try { return await pdf.embedPng(Buffer.from(String(dataUrl).split(',').pop(), 'base64')); }
  catch { return null; }
}

module.exports = { buildChecklistWeekPdf, pdfSafe };
