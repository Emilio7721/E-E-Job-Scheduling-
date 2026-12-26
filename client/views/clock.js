import { openPinPad } from '../core/pinpad.js';
import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { fmtDur, getLocation, summariseDaysLocal } from '../core/time.js';
import { toast, closeModal } from '../core/ui.js';
import { esc, startOfWeek, fmtTime, fmtDay, api } from '../core/util.js';

const openHourRequestModal = () => import('./hours.js').then((m) => m.openHourRequestModal());
const openClockoutForm = (form) => import('./kiosk.js').then((m) => m.openClockoutForm(form));

export async function renderClock() {
  const [{ entry }, week] = await Promise.all([
    api('/api/time/status'),
    (async () => {
      const from = new Date(startOfWeek(new Date())).toISOString();
      const res = await api(`/api/time/entries?from=${from}`);
      return { entries: res.entries.filter((e) => e.user_id === state.me.id), breaks: res.breaks };
    })(),
  ]);
  const weekAgoEntries = week.entries;
  const { shifts } = await api(`/api/shifts?from=${new Date(Date.now() - 12 * 3600000).toISOString()}&to=${new Date(Date.now() + 24 * 3600000).toISOString()}&mine=1`);

  // Finished punches count as paid time after the day's unpaid break; a punch
  // still running is shown at its raw elapsed time.
  const weekDays = summariseDaysLocal(weekAgoEntries, week.breaks);
  let weekMs = 0;
  for (const day of weekDays.values()) weekMs += day.paidMs;
  let weekBreakMs = 0;
  for (const day of weekDays.values()) weekBreakMs += day.breakMs;
  for (const e of weekAgoEntries) if (!e.clock_out) weekMs += Date.now() - new Date(e.clock_in);

  shell('Time Clock', `
    <div class="card clock-card">
      <div class="clock-status">${entry ? '🟢 Clocked in' : '⚪ Clocked out'}</div>
      <div class="clock-timer" id="clock-timer">${entry ? fmtDur(Date.now() - new Date(entry.clock_in)) : '0h 00m'}</div>
      ${entry?.shift_title ? `<div class="sub" style="text-align:center">Working: ${esc(entry.shift_title)}</div>` : ''}
      ${entry ? `<div class="sub" style="text-align:center">Since ${fmtTime(entry.clock_in)}${entry.in_lat ? ' · 📍 location recorded' : ''}</div>` : ''}
      ${state.me.role === 'admin' ? `
        ${!entry && shifts.length ? `
        <label>Clock in for job (optional)</label>
        <select id="clock-shift">
          <option value="">General work</option>
          ${shifts.map((s) => `<option value="${s.id}">${esc(s.title)} (${fmtTime(s.starts_at)})</option>`).join('')}
        </select>` : ''}
        <button class="btn ${entry ? 'danger' : ''}" id="clock-btn" style="margin-top:16px">
          ${entry ? 'Clock out' : 'Clock in'}
        </button>
        <p class="hint" style="text-align:center">Punching requires your PIN. Your location is recorded if you allow it.</p>
      ` : `
        <p class="hint" style="text-align:center;margin-top:14px">🔒 Clock in and out <b>at the kiosk</b> with your PIN.<br>Your punches show up here automatically.</p>
      `}
    </div>
    <button class="btn secondary" id="request-hours-btn">🕐 Request hours for approval</button>

    <div class="section-title">This week · ${fmtDur(weekMs)} paid${weekBreakMs ? ` <span class="sub" style="font-weight:600">(${fmtDur(weekBreakMs)} unpaid break)</span>` : ''}</div>
    ${weekAgoEntries.length ? weekAgoEntries.map((e) => `
      <div class="card row">
        <span class="grow">
          <div style="font-weight:700">${fmtDay(e.clock_in)}</div>
          <div class="sub">${fmtTime(e.clock_in)} – ${e.clock_out ? fmtTime(e.clock_out) : 'now'}${e.shift_title ? ` · ${esc(e.shift_title)}` : ''}${e.role_name ? ` · ${esc(e.role_name)}` : ''}${e.venue_name ? ` · 📍 ${esc(e.venue_name)}` : ''}${e.mileage ? ` · 🚗 ${e.mileage} mi` : ''}</div>
        </span>
        <span style="font-weight:700">${fmtDur((e.clock_out ? new Date(e.clock_out) : new Date()) - new Date(e.clock_in))}</span>
        ${e.approved ? '<span title="Approved">✅</span>' : ''}
      </div>`).join('') : '<div class="empty"><div class="big">⏱️</div>No punches yet this week</div>'}
    ${state.me.role === 'admin' ? `<button class="btn secondary" id="goto-timesheets" style="margin-top:8px">Open timesheets & payroll →</button>` : ''}
  `);

  if (entry) {
    state.timer = setInterval(() => {
      const el = document.getElementById('clock-timer');
      if (el) el.textContent = fmtDur(Date.now() - new Date(entry.clock_in));
      else clearInterval(state.timer);
    }, 30000);
  }
  const clockBtn = document.getElementById('clock-btn');
  if (clockBtn) clockBtn.onclick = () => {
    const shiftSel = document.getElementById('clock-shift');
    const shiftId = shiftSel?.value ? Number(shiftSel.value) : null;
    const shift = shifts.find((s) => s.id === shiftId) || shifts[0] || null;
    openPinPad(entry ? 'Enter your PIN to clock out' : 'Enter your PIN to clock in', async (pin) => {
      if (!entry) {
        const loc = await getLocation();
        await api('/api/time/clock-in', {
          method: 'POST',
          body: { ...loc, pin, shift_id: shiftId, venue_id: shift?.venue_id || null, role_id: shift?.role_id || null },
        });
        closeModal();
        toast('Clocked in ✅');
        render();
        return;
      }
      closeModal();
      openClockoutForm({
        title: 'Clock out',
        entry, shift,
        onSubmit: async (fields) => {
          const loc = await getLocation();
          await api('/api/time/clock-out', { method: 'POST', body: { ...loc, pin, ...fields } });
          toast('Clocked out 👋');
          render();
        },
      });
    });
  };
  document.getElementById('request-hours-btn').onclick = () => openHourRequestModal();
  const ts = document.getElementById('goto-timesheets');
  if (ts) ts.onclick = () => { location.hash = '#/timesheets'; };
}
