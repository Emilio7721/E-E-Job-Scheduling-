import { saveFile } from '../core/files.js';
import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toLocalInput, fmtDur, PERIOD_DAYS, periodStartFor, periodRange, summariseDaysLocal } from '../core/time.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, initials, dateKey, fmtTime, fmtDay, api } from '../core/util.js';

export async function renderTimesheets() {
  if (state.me.role !== 'admin') { location.hash = '#/clock'; return; }
  if (!state.tsPeriodStart) {
    state.tsPeriodStart = periodStartFor(new Date(), state.settings.period_anchor);
  }
  const { from, to } = periodRange();
  const { entries, breaks } = await api(`/api/time/entries?from=${from.toISOString()}&to=${to.toISOString()}`);

  // The break lands on approved and pending time separately, so the approved
  // figure on screen matches exactly what the downloaded timesheet contains.
  const approvedDays = summariseDaysLocal(entries.filter((e) => e.approved), breaks);
  const pendingDays = summariseDaysLocal(entries.filter((e) => !e.approved), breaks);

  const byUser = new Map();
  const personOf = (e) => {
    const u = byUser.get(e.user_id) || {
      id: e.user_id, name: e.user_name, color: e.user_color,
      approvedMs: 0, breakMs: 0, pendingMs: 0, pending: 0, mileage: 0,
      venues: new Set(), entries: [], breaks,
    };
    byUser.set(e.user_id, u);
    return u;
  };
  for (const e of entries) {
    const u = personOf(e);
    if (!e.approved) u.pending++;
    u.mileage += e.mileage || 0;
    if (e.venue_name) u.venues.add(e.venue_name);
    u.entries.push(e);
  }
  for (const day of approvedDays.values()) {
    const u = byUser.get(day.user_id);
    u.approvedMs += day.paidMs;
    u.breakMs += day.breakMs;
  }
  for (const day of pendingDays.values()) byUser.get(day.user_id).pendingMs += day.paidMs;
  const people = [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name));
  const needsReview = people.reduce((n, p) => n + p.pending, 0);
  const label = `${from.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${new Date(to - 1).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;

  shell('Timesheets', `
    <div class="week-nav">
      <button class="icon-btn" id="ts-prev">‹</button>
      <div class="range">${label}<div class="sub" style="font-weight:500">Bi-weekly pay period</div></div>
      <button class="icon-btn" id="ts-next">›</button>
    </div>
    ${needsReview ? `<div class="review-banner">⚠️ <b>${needsReview}</b> punch${needsReview === 1 ? ' still needs' : 'es still need'} review before the timesheet can be downloaded</div>`
      : (people.length ? '<div class="review-banner ok">✓ Everything in this period is approved</div>' : '')}
    ${people.length ? people.map((p) => `
      <button class="card row ts-person" data-person="${p.id}">
        <span class="avatar lg" style="background:${esc(p.color)}">${esc(initials(p.name))}</span>
        <span class="grow">
          <div style="font-weight:700">${esc(p.name)}</div>
          <div class="sub">
            <b>${fmtDur(p.approvedMs)}</b> approved${p.pending ? ` · <span class="pending-tag">${fmtDur(p.pendingMs)} pending</span>` : ''}
            ${p.breakMs ? ` · ☕ ${fmtDur(p.breakMs)} unpaid break` : ''}
            ${p.mileage ? ` · 🚗 ${p.mileage.toFixed(1)} mi` : ''}
          </div>
          <div class="sub">${p.venues.size ? esc([...p.venues].join(', ')) : 'No venue recorded'}</div>
        </span>
        <span class="sub">›</span>
      </button>`).join('') : '<div class="empty"><div class="big">🧾</div>No punches in this pay period</div>'}
    <button class="btn" id="ts-detail" style="margin-top:10px" ${needsReview || !people.length ? 'disabled' : ''}>
      ⬇️ Download timesheet CSV
    </button>
    <button class="btn secondary" id="ts-settings" style="margin-top:8px">⚙️ Pay period settings</button>
    <p class="hint">
      ${needsReview
        ? `The timesheet can only be downloaded once <b>every punch in the period is approved</b> — ${needsReview} still ${needsReview === 1 ? 'needs' : 'need'} review.`
        : 'Tap a person to review, edit and approve their punches.'}
      Meal periods follow California law: a workday over <b>5 hours</b> loses one unpaid
      <b>30-minute</b> meal period, and one over <b>10 hours</b> loses a second.
    </p>
  `, { back: () => { location.hash = '#/more'; } });

  document.getElementById('ts-prev').onclick = () => {
    state.tsPeriodStart.setDate(state.tsPeriodStart.getDate() - PERIOD_DAYS); render();
  };
  document.getElementById('ts-next').onclick = () => {
    state.tsPeriodStart.setDate(state.tsPeriodStart.getDate() + PERIOD_DAYS); render();
  };
  document.querySelectorAll('[data-person]').forEach((b) => {
    b.onclick = () => openPersonTimesheet(people.find((p) => p.id === Number(b.dataset.person)), from, to);
  });
  document.getElementById('ts-detail').onclick = async () => {
    const stamp = (d) => dateKey(d).replace(/-/g, '');
    const file = `timeclocktimesheet_overview_${stamp(from)}_${stamp(new Date(to - 1))}.csv`;
    try {
      const failed = await saveFile(`/api/time/timesheet.csv?from=${from.toISOString()}&to=${to.toISOString()}`, file);
      toast(failed ? failed.error : 'Timesheet downloaded');
    } catch (err) { toast(err.message); }
  };
  document.getElementById('ts-settings').onclick = openPayrollSettings;
}

function openPersonTimesheet(person, from, to) {
  const rows = person.entries.slice().sort((a, b) => a.clock_in.localeCompare(b.clock_in));

  // Days are shown as blocks so the once-a-day unpaid break is visible where it
  // is actually applied, rather than buried in a running total.
  const dayTotals = summariseDaysLocal(rows, person.breaks);
  const dates = [...new Set(rows.map((e) => dateKey(e.clock_in)))];

  const entryHTML = (e) => `
    <button class="ts-row ${e.approved ? 'approved' : ''}" data-entry="${e.id}">
      <span class="grow">
        <div style="font-weight:700">${fmtTime(e.clock_in)} – ${e.clock_out ? fmtTime(e.clock_out) : 'still open'}</div>
        <div class="sub">
          ${e.clock_out ? `<b>${fmtDur(new Date(e.clock_out) - new Date(e.clock_in))}</b>` : 'open punch'}
          ${e.venue_name ? ` · 📍 ${esc(e.venue_name)}` : ' · no venue'}
          ${e.role_name ? ` · ${esc(e.role_name)}` : ''}
          ${e.mileage ? ` · 🚗 ${e.mileage} mi` : ''}
        </div>
        ${e.note ? `<div class="sub note-line">📝 ${esc(e.note)}</div>` : ''}
      </span>
      <span class="ts-state">${e.approved ? '✓ Approved' : 'Review'}</span>
    </button>`;

  const modal = openModal(`
    <h3>${esc(person.name)}</h3>
    <p class="sub">
      <b>${fmtDur(person.approvedMs)}</b> approved${person.pending ? ` · ${person.pending} awaiting review` : ''}
      ${person.breakMs ? ` · ☕ ${fmtDur(person.breakMs)} unpaid break deducted` : ''}
    </p>
    <div class="detail-people" style="margin-top:10px">
      ${dates.map((date) => {
        const day = dayTotals.get(`${person.id}|${date}`);
        const dayRows = rows.filter((e) => dateKey(e.clock_in) === date);
        return `
          <div class="ts-day">
            <div class="ts-day-head">
              <span>${fmtDay(dayRows[0].clock_in)}</span>
              <span class="sub">
                ${day ? `${fmtDur(day.workedMs)} worked${day.breakMs ? ` − ${Math.round(day.breakMs / 60000)}m break = <b>${fmtDur(day.paidMs)}</b>` : ''}` : 'open punch'}
              </span>
            </div>
            ${dayRows.map(entryHTML).join('')}
          </div>`;
      }).join('')}
    </div>
    <div class="actions">
      <button class="btn secondary" id="pt-close">Close</button>
      ${person.pending ? '<button class="btn" id="pt-approve-all">Approve all</button>' : ''}
    </div>
  `);
  modal.querySelector('#pt-close').onclick = closeModal;
  modal.querySelectorAll('[data-entry]').forEach((b) => {
    b.onclick = () => {
      const entry = rows.find((e) => e.id === Number(b.dataset.entry));
      closeModal();
      openTimeEntryModal(entry);
    };
  });
  const approveAll = modal.querySelector('#pt-approve-all');
  if (approveAll) approveAll.onclick = async () => {
    if (!confirm(`Approve all finished punches for ${person.name} in this pay period?`)) return;
    const { changed } = await api('/api/time/approve', {
      method: 'POST',
      body: { user_id: person.id, from: from.toISOString(), to: to.toISOString(), approved: true },
    });
    closeModal(); toast(`${changed} punch${changed === 1 ? '' : 'es'} approved`);
    render();
  };
}

function openTimeEntryModal(entry) {
  const modal = openModal(`
    <h3>Edit punch</h3>
    <p class="sub">${esc(entry.user_name)} · ${fmtDay(entry.clock_in)}</p>
    <form id="entry-form">
      <label>Clock in</label><input name="clock_in" type="datetime-local" required value="${toLocalInput(entry.clock_in)}">
      <label>Clock out</label><input name="clock_out" type="datetime-local" ${entry.clock_out ? `value="${toLocalInput(entry.clock_out)}"` : ''}>
      <label>Venue</label>
      <select name="venue_id">
        <option value="">No venue</option>
        ${state.venues.map((v) => `<option value="${v.id}" ${entry.venue_id === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
      </select>
      <label>Job</label>
      <select name="role_id">
        <option value="">No job</option>
        ${state.roles.map((r) => `<option value="${r.id}" ${entry.role_id === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}
      </select>
      <label>Mileage</label>
      <input name="mileage" type="number" min="0" step="0.1" value="${entry.mileage || 0}">
      <label>Note from the shift</label>
      <textarea name="note" rows="2">${esc(entry.note || '')}</textarea>
      ${entry.in_lat ? `<p class="hint">📍 <a href="https://maps.google.com/?q=${entry.in_lat},${entry.in_lng}" target="_blank">Clock-in location</a>${entry.out_lat ? ` · <a href="https://maps.google.com/?q=${entry.out_lat},${entry.out_lng}" target="_blank">clock-out location</a>` : ''}</p>` : ''}
      <div class="actions">
        <button type="button" class="btn danger" id="entry-delete">Delete</button>
        <button type="submit" class="btn secondary" id="entry-save">Save</button>
      </div>
      <button type="button" class="btn" id="entry-approve" style="margin-top:8px">
        ${entry.approved ? '✓ Approved — tap to un-approve' : 'Save & approve'}
      </button>
    </form>
  `);

  const collect = () => {
    const fd = new FormData(modal.querySelector('#entry-form'));
    return {
      clock_in: new Date(fd.get('clock_in')).toISOString(),
      clock_out: fd.get('clock_out') ? new Date(fd.get('clock_out')).toISOString() : null,
      venue_id: fd.get('venue_id') ? Number(fd.get('venue_id')) : null,
      role_id: fd.get('role_id') ? Number(fd.get('role_id')) : null,
      mileage: Number(fd.get('mileage')) || 0,
      note: fd.get('note') || '',
    };
  };
  const save = async (approved) => {
    try {
      await api(`/api/time/entries/${entry.id}`, { method: 'PATCH', body: { ...collect(), approved } });
      closeModal(); toast(approved ? 'Approved ✅' : 'Saved');
      render();
    } catch (err) { toast(err.message); }
  };

  modal.querySelector('#entry-form').onsubmit = (e) => { e.preventDefault(); save(entry.approved); };
  modal.querySelector('#entry-approve').onclick = () => save(!entry.approved);
  modal.querySelector('#entry-delete').onclick = async () => {
    if (!confirm('Delete this punch?')) return;
    await api(`/api/time/entries/${entry.id}`, { method: 'DELETE' });
    closeModal(); render();
  };
}

function openPayrollSettings() {
  const cfg = state.settings;
  const modal = openModal(`
    <h3>Pay period settings</h3>
    <p class="sub">Sets where the bi-weekly pay periods fall.</p>
    <form id="pay-form">
      <label>First day of a pay period</label>
      <input name="period_anchor" type="date" value="${esc(cfg.period_anchor)}">
      <p class="hint">Periods run 14 days from this date.</p>
      <p class="hint">☕ <b>Meal periods follow California law and can't be changed.</b> A workday over 5 hours has one unpaid 30-minute meal period deducted; over 10 hours, a second. Overtime follows California rules too — over 8 hours a day or 40 a week at 1.5×, over 12 a day at 2×, and the 7th straight day of a week at 1.5× then 2×.</p>
      <p class="hint">The timesheet only downloads once every punch in the period is approved, and it contains approved hours only.</p>
      <div class="actions"><button type="submit" class="btn">Save</button></div>
    </form>
  `);
  modal.querySelector('#pay-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const { settings } = await api('/api/settings', {
        method: 'PUT',
        body: { period_anchor: fd.get('period_anchor') || '' },
      });
      state.settings = settings;
      state.tsPeriodStart = periodStartFor(new Date(), settings.period_anchor);
      closeModal(); toast('Settings saved');
      render();
    } catch (err) { toast(err.message); }
  };
}
