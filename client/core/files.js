import { isNative, shareFile } from './native.js';
import { toast } from './ui.js';

// Fetches a file and saves it, surfacing the server's reason instead of saving
// an error page. `body` makes it a POST. Returns the error data, or null.
export async function saveFile(url, filename, body = null) {
  const res = await fetch(url, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    return { ...data, error: data.error || 'Download failed' };
  }
  const blob = await res.blob();
  if (isNative()) { await shareFile(blob, filename); return null; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return null;
}

// Shows a document: a new tab in a browser, the share sheet in the native app.
export async function openFile(url, filename = 'document.pdf') {
  if (!isNative()) return window.open(url, '_blank');
  try {
    const failed = await saveFile(url, filename);
    if (failed) toast(failed.error);
  } catch (err) { toast(err.message); }
}
