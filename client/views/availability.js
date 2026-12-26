import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, dateKey, fmtDay, api } from '../core/util.js';

/* ------------------------------- availability ------------------------------- */

function minToLabel(min) {
  const h = Math.floor(min / 60), m = min % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

function inputToMin(value) {
  const [h, m] = String(value || '0:0').split(':').map(Number);
  return (h * 60) + (m || 0);
}

export async function renderAvailability() {
  const from = dateKey(new Date());
  const to = new Date(); to.setDate(to.getDate() + 180);
  const { unavailability } = await api(`/api/availability?from=${from}&to=${dateKey(to)}`);

  // A weekly repeat collapses into a single box; one-offs stay per date.
  const series = new Map();
  const singles = new Map();
  for (const u of unavailability) {
    if (u.series_id) {
      if (!series.has(u.series_id)) series.set(u.series_id, []);
      series.get(u.series_id).push(u);
    } else {
      if (!singles.has(u.date)) singles.set(u.date, []);
      singles.get(u.date).push(u);
    }
  }

  const timeLabel = (u) => (u.all_day ? 'All day' : `${minToLabel(u.start_min)} – ${minToLabel(u.end_min)}`);

  const seriesCards = [...series.entries()].map(([id, items]) => {
    items.sort((a, b) => a.date.localeCompare(b.date));
    const first = items[0];
    const weekday = new Date(`${first.date}T12:00:00`).toLocaleDateString([], { weekday: 'long' });
    return `
      <button class="card avail-card" data-series="${esc(id)}">
        <div class="row">
          <span class="grow">
            <div style="font-weight:700">🔁 Every ${weekday}</div>
            <div class="unavail-chip" style="margin-top:6px">Unavailable · ${timeLabel(first)}</div>
            <div class="sub" style="margin-top:6px">${items.length} week${items.length === 1 ? '' : 's'} · ${fmtDay(`${first.date}T12:00:00`)} → ${fmtDay(`${items[items.length - 1].date}T12:00:00`)}</div>
            ${first.note ? `<div class="sub">${esc(first.note)}</div>` : ''}
          </span>
          <span class="sub">›</span>
        </div>
      </button>`;
  }).join('');

  const singleCards = [...singles.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, items]) => `
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px">${fmtDay(`${date}T12:00:00`)}</div>
      ${items.map((u) => `
        <div class="row unavail-row">
          <span class="grow">
            <div class="unavail-chip">Unavailable · ${timeLabel(u)}</div>
            ${u.note ? `<div class="sub" style="margin-top:4px">${esc(u.note)}</div>` : ''}
          </span>
          <button class="icon-btn" data-del-unavail="${u.id}">🗑️</button>
        </div>`).join('')}
    </div>`).join('');

  shell('Availability', `
    <p class="hint" style="margin-bottom:14px">Mark the times you <b>can't</b> work. Admins can't schedule you during them.</p>
    ${series.size ? `<div class="section-title">Repeating</div>${seriesCards}` : ''}
    ${singles.size ? `<div class="section-title">One-off</div>${singleCards}` : ''}
    ${!series.size && !singles.size
      ? '<div class="empty"><div class="big">📗</div>You have no unavailability set.<br>Tap ＋ to add a day or time you can\'t work.</div>' : ''}
  `, { fab: 'Mark unavailable' });

  document.getElementById('fab').onclick = () => openUnavailModal();
  document.querySelectorAll('[data-del-unavail]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Remove this unavailability?')) return;
      await api(`/api/availability/${b.dataset.delUnavail}`, { method: 'DELETE' });
      render();
    };
  });
  document.querySelectorAll('[data-series]').forEach((b) => {
    b.onclick = () => openSeriesDetail(series.get(b.dataset.series));
  });
}

// Full breakdown of a weekly repeat: every date, with per-date removal.
function openSeriesDetail(items) {
  if (!items?.length) return;
  const first = items[0];
  const weekday = new Date(`${first.date}T12:00:00`).toLocaleDateString([], { weekday: 'long' });
  const timeLabel = first.all_day ? 'All day' : `${minToLabel(first.start_min)} – ${minToLabel(first.end_min)}`;
  const modal = openModal(`
    <h3>🔁 Every ${weekday}</h3>
    <div class="unavail-chip" style="margin-top:8px">Unavailable · ${timeLabel}</div>
    ${first.note ? `<p class="sub" style="margin-top:10px">${esc(first.note)}</p>` : ''}
    <div class="section-title" style="margin-top:16px">Repeats on ${items.length} date${items.length === 1 ? '' : 's'}</div>
    <div class="detail-people">
      ${items.map((u) => `
        <div class="row detail-person">
          <span class="grow">${fmtDay(`${u.date}T12:00:00`)}</span>
          <button class="btn small danger" data-drop="${u.id}">Remove</button>
        </div>`).join('')}
    </div>
    <div class="actions">
      <button class="btn secondary" id="series-close">Close</button>
      <button class="btn danger" id="series-drop-all">Remove all</button>
    </div>
  `);
  modal.querySelector('#series-close').onclick = closeModal;
  modal.querySelectorAll('[data-drop]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/availability/${b.dataset.drop}`, { method: 'DELETE' });
      closeModal(); render();
    };
  });
  modal.querySelector('#series-drop-all').onclick = async () => {
    if (!confirm(`Remove all ${items.length} repeats?`)) return;
    await api(`/api/availability/${first.id}?series=1`, { method: 'DELETE' });
    closeModal(); render();
  };
}

function openUnavailModal() {
  const modal = openModal(`
    <h3>Declare unavailability</h3>
    <form id="unavail-form">
      <div class="settings-row" style="margin-top:12px">
        <div style="font-weight:600">All day</div>
        <button type="button" class="toggle" id="ua-allday" role="switch" aria-checked="false"><span class="knob"></span></button>
      </div>
      <label>Date</label><input name="date" type="date" required value="${dateKey(new Date())}">
      <div id="ua-times">
        <div style="display:flex;gap:10px;align-items:flex-end">
          <span style="flex:1"><label>From</label><input name="start" type="time" value="09:00"></span>
          <span style="flex:1"><label>To</label><input name="end" type="time" value="17:00"></span>
        </div>
      </div>
      <label>Note (optional)</label>
      <textarea name="note" rows="2" placeholder="Class, second job, appointment…"></textarea>

      <div class="settings-row" style="margin-top:16px">
        <div style="font-weight:600">🔁 Repeat every week</div>
        <button type="button" class="toggle" id="ua-repeat" role="switch" aria-checked="false"><span class="knob"></span></button>
      </div>
      <div id="ua-repeat-weeks" hidden>
        <label>Repeat for how many weeks?</label>
        <input name="weeks" type="number" min="2" max="52" value="8">
        <p class="hint">Counts this week as the first one.</p>
      </div>

      <div class="actions">
        <button type="button" class="btn secondary" id="ua-cancel">Cancel</button>
        <button type="submit" class="btn">Confirm</button>
      </div>
    </form>
  `);

  const allDay = modal.querySelector('#ua-allday');
  const times = modal.querySelector('#ua-times');
  allDay.onclick = () => {
    const on = !allDay.classList.contains('on');
    allDay.classList.toggle('on', on);
    allDay.setAttribute('aria-checked', String(on));
    times.hidden = on;
  };

  const repeat = modal.querySelector('#ua-repeat');
  const weeksBox = modal.querySelector('#ua-repeat-weeks');
  repeat.onclick = () => {
    const on = !repeat.classList.contains('on');
    repeat.classList.toggle('on', on);
    repeat.setAttribute('aria-checked', String(on));
    weeksBox.hidden = !on;
  };

  modal.querySelector('#ua-cancel').onclick = closeModal;
  modal.querySelector('#unavail-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const isAllDay = allDay.classList.contains('on');
    try {
      const { created } = await api('/api/availability', {
        method: 'POST',
        body: {
          date: fd.get('date'),
          all_day: isAllDay,
          start_min: inputToMin(fd.get('start')),
          end_min: inputToMin(fd.get('end')),
          note: fd.get('note') || '',
          repeat_weeks: repeat.classList.contains('on') ? Number(fd.get('weeks')) || 1 : 1,
        },
      });
      closeModal();
      toast(created > 1 ? `Saved for ${created} weeks` : 'Unavailability saved');
      render();
    } catch (err) { toast(err.message); }
  };
}
