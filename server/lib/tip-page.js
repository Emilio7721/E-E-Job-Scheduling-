const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The page a guest lands on after scanning a QR code. It stands alone — no app
// bundle, no sign-in — so it opens instantly on a stranger's phone.
function tipPage({ title, people, note, message }) {
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f5f4f0;--card:#fff;--text:#201f1a;--muted:#6f6c62;--line:#ddd9cc;--venmo:#0074de}
@media(prefers-color-scheme:dark){:root{--bg:#101114;--card:#1a1c22;--text:#eceae2;--muted:#a19e92;--line:#33363f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:440px;margin:0 auto;padding:28px 16px 40px}img{display:block;width:150px;margin:0 auto 14px}
h1{font-size:24px;text-align:center;margin:0 0 4px}p{color:var(--muted);text-align:center;margin:0 0 20px}
fieldset{border:0;padding:0;margin:0 0 18px;display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
legend,.label{font-weight:700;margin-bottom:8px;padding:0}
fieldset label{position:relative;cursor:pointer}fieldset input[type=radio]{position:absolute;opacity:0;inset:0;width:100%;height:100%;margin:0}
fieldset span{display:block;text-align:center;padding:13px 0;border:1.5px solid var(--line);border-radius:12px;background:var(--card);font-weight:700}
input:checked+span{border-color:var(--venmo);background:var(--venmo);color:#fff}input:focus-visible+span,a:focus-visible{outline:3px solid #7db8ef;outline-offset:2px}
#other{width:100%;font:inherit;padding:12px;border:1.5px solid var(--line);border-radius:12px;background:var(--card);color:inherit;margin:-8px 0 18px}
.person{display:flex;align-items:center;gap:12px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;margin-bottom:10px}
.dot{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:700;flex:none}
.who{flex:1;min-width:0}.who b{display:block}.who small{color:var(--muted);overflow-wrap:anywhere}
a.pay{background:var(--venmo);color:#fff;text-decoration:none;font-weight:700;border-radius:10px;padding:12px 14px;white-space:nowrap}
footer{color:var(--muted);font-size:13px;text-align:center;margin-top:22px}
</style></head><body><main>
<img src="/brand/logo.png" alt="E&amp;E Management">
<h1>${esc(title)}</h1><p>${esc(message)}</p>
${people.length ? `
<fieldset><legend>Amount</legend>
${[5, 10, 20].map((n) => `<label><input type="radio" name="amount" value="${n}"${n === 10 ? ' checked' : ''}><span>$${n}</span></label>`).join('')}
<label><input type="radio" name="amount" value="other"><span>Other</span></label></fieldset>
<input id="other" inputmode="decimal" placeholder="Enter an amount" aria-label="Other amount in dollars" hidden>
<div class="label">${people.length > 1 ? 'Who would you like to tip?' : 'Pay with Venmo'}</div>
${people.map((p) => `<div class="person"><span class="dot" style="background:${esc(p.color)}">${esc(p.name[0])}</span>
<span class="who"><b>${esc(p.name)}</b><small>@${esc(p.venmo)}</small></span>
<a class="pay" data-venmo="${esc(p.venmo)}" href="https://venmo.com/${encodeURIComponent(p.venmo)}?txn=pay&amp;amount=10&amp;note=${encodeURIComponent(note)}" rel="noopener">Tip $10</a></div>`).join('')}
<footer>Opens Venmo, where you confirm the payment. It goes straight to the person you pick.</footer>
<script>
const other=document.getElementById('other'),radios=[...document.querySelectorAll('[name=amount]')],note=${JSON.stringify(note).replace(/</g, '\\u003c')};
function draw(){const v=radios.find(r=>r.checked).value;other.hidden=v!=='other';
const n=v==='other'?Math.round(parseFloat(other.value.replace(/[^0-9.]/g,''))*100)/100:Number(v),ok=n>0&&n<=2000;
document.querySelectorAll('.pay').forEach(a=>{a.textContent=ok?'Tip $'+(n%1?n.toFixed(2):n):'Venmo';
const q=new URLSearchParams({txn:'pay',note:note});if(ok)q.set('amount',n.toFixed(2));a.href='https://venmo.com/'+encodeURIComponent(a.dataset.venmo)+'?'+q})}
radios.forEach(r=>r.onchange=()=>{draw();if(r.value==='other')other.focus()});other.oninput=draw;draw();
</script>` : ''}
</main></body></html>`;
}

module.exports = { tipPage };
