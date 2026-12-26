import { pinPadHTML, bindPinPad, openPinPad } from '../core/pinpad.js';
import { render, bootstrap } from '../core/router.js';
import { kioskArmed } from '../core/session.js';
import { $app, state } from '../core/state.js';
import { fmtDur, getLocation } from '../core/time.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, fmtTime, api } from '../core/util.js';

/* ---------------------------------- kiosk ----------------------------------- */

// Armed kiosk but no valid session (cookie expired / cleared): admin PIN re-activates.
export function renderKioskUnlock() {
  $app.innerHTML = `
    <div class="kiosk-wrap">
      <img src="/brand/logo.png" alt="E&amp;E Management" style="max-width:200px;margin-bottom:6px">
      <h2 style="margin-bottom:2px">Kiosk locked</h2>
      <p class="sub">Enter an admin PIN to reactivate this kiosk</p>
      ${pinPadHTML()}
    </div>`;
  bindPinPad(document.querySelector('.kiosk-wrap'), async (pin) => {
    await api('/api/kiosk/arm', { method: 'POST', body: { pin } });
    await bootstrap();
  });
}

function kioskVenue() {
  try { return JSON.parse(localStorage.getItem('ee-kiosk-venue') || 'null'); } catch { return null; }
}

// After the admin PIN is accepted: which hall/venue is this kiosk at?
function pickKioskVenue(onDone) {
  const modal = openModal(`
    <h3>Which venue is this kiosk for?</h3>
    <p class="sub">It's shown on the kiosk and used as the default venue for punches.</p>
    <div class="assignee-list" style="margin-top:10px">
      ${state.venues.map((v) => `
        <button type="button" class="opt" data-kv="${v.id}" data-name="${esc(v.name)}">
          <span class="venue-icon" style="background:${esc(v.color)};width:30px;height:30px;font-size:14px">📍</span>
          ${esc(v.name)}
        </button>`).join('')}
      <button type="button" class="opt" data-kv="" data-name="">
        <span class="venue-icon" style="background:var(--brand-soft);color:var(--text);width:30px;height:30px;font-size:14px">—</span>
        No specific venue
      </button>
    </div>
  `);
  modal.querySelectorAll('[data-kv]').forEach((b) => {
    b.onclick = () => {
      if (b.dataset.kv) localStorage.setItem('ee-kiosk-venue', JSON.stringify({ id: Number(b.dataset.kv), name: b.dataset.name }));
      else localStorage.removeItem('ee-kiosk-venue');
      closeModal();
      onDone();
    };
  });
}

// The clock-out summary popup: time tally, venue, job, mileage, note.
// Members see the venue but can't change it — only admins can.
export function openClockoutForm({ title, entry, shift, lockVenue = false, onSubmit }) {
  const defVenue = kioskVenue()?.id || entry.venue_id || shift?.venue_id || '';
  const defRole = entry.role_id || shift?.role_id || '';
  const elapsed = fmtDur(Date.now() - new Date(entry.clock_in));
  const modal = openModal(`
    <h3>${esc(title)}</h3>
    <div class="clockout-tally">⏱️ ${elapsed} <span class="sub">since ${fmtTime(entry.clock_in)}</span></div>
    <form id="clockout-form">
      <label>Venue${lockVenue ? ' <span class="lock-note">🔒 set by admin</span>' : ''}</label>
      <select name="venue_id" id="co-venue" ${lockVenue ? 'disabled' : ''}>
        <option value="">No venue</option>
        ${state.venues.map((v) => `<option value="${v.id}" ${defVenue === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
      </select>
      <label>Job</label>
      <select name="role_id" id="co-role">
        <option value="">No job</option>
        ${state.roles.map((r) => `<option value="${r.id}" ${defRole === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}
      </select>
      <label>Mileage (miles, optional)</label>
      <input name="mileage" id="co-mileage" type="number" min="0" step="0.1" inputmode="decimal" placeholder="0">
      <label>Note (optional)</label>
      <textarea name="note" id="co-note" rows="2" placeholder="Anything to report from this shift…"></textarea>
      <div class="actions">
        <button type="button" class="btn secondary" id="clockout-cancel">Cancel</button>
        <button type="submit" class="btn">Confirm clock out</button>
      </div>
    </form>
  `);
  modal.querySelector('#clockout-cancel').onclick = closeModal;
  modal.querySelector('#clockout-form').onsubmit = async (e) => {
    e.preventDefault();
    // Read elements directly: a disabled (locked) venue select still submits its value.
    const val = (id) => modal.querySelector(`#${id}`).value;
    try {
      await onSubmit({
        venue_id: val('co-venue') ? Number(val('co-venue')) : null,
        role_id: val('co-role') ? Number(val('co-role')) : null,
        mileage: val('co-mileage') ? Number(val('co-mileage')) : null,
        note: val('co-note') || '',
      });
      closeModal();
    } catch (err) { toast(err.message); }
  };
}

export function renderKiosk() {
  if (!kioskArmed()) {
    // Arming screen (reached from More): an admin PIN locks this device into kiosk mode.
    if (state.me.role !== 'admin') { location.hash = '#/more'; return; }
    $app.innerHTML = `
      <div class="kiosk-wrap">
        <img src="/brand/logo.png" alt="E&amp;E Management" style="max-width:200px;margin-bottom:6px">
        <h2 style="margin-bottom:2px">Set up Kiosk Mode</h2>
        <p class="sub" style="max-width:300px">This device will stay locked as a time-clock kiosk — even after closing the app — until an admin PIN is entered again. Team members punch in and out with their own PINs.</p>
        <p class="sub" style="margin-top:10px"><b>Enter an admin PIN to activate</b></p>
        ${pinPadHTML()}
        <button class="btn secondary" id="kiosk-cancel" style="max-width:200px;margin-top:22px">Cancel</button>
      </div>`;
    document.getElementById('kiosk-cancel').onclick = () => { location.hash = '#/more'; };
    bindPinPad(document.querySelector('.kiosk-wrap'), async (pin) => {
      await api('/api/kiosk/arm', { method: 'POST', body: { pin } });
      pickKioskVenue(() => {
        localStorage.setItem('ee-kiosk', '1');
        toast('Kiosk mode activated 🔒');
        render();
      });
    });
    return;
  }

  // Armed: full-screen punch pad. Exiting requires an admin PIN again.
  const kv = kioskVenue();
  $app.innerHTML = `
    <div class="kiosk-wrap">
      <img src="/brand/logo.png" alt="E&amp;E Management" style="max-width:200px;margin-bottom:6px">
      <h2 style="margin-bottom:2px">Time Clock Kiosk</h2>
      <p class="sub">Enter your PIN to clock in or out</p>
      <div id="kiosk-result"></div>
      ${pinPadHTML()}
      ${kv?.name ? `<div class="kiosk-venue">📍 ${esc(kv.name)}</div>` : ''}
      <button id="kiosk-exit" class="kiosk-exit">🔒 Admin exit</button>
    </div>`;
  document.getElementById('kiosk-exit').onclick = () => {
    openPinPad('Enter an admin PIN to exit kiosk mode', async (pin) => {
      await api('/api/kiosk/arm', { method: 'POST', body: { pin } });
      localStorage.removeItem('ee-kiosk');
      localStorage.removeItem('ee-kiosk-venue');
      closeModal();
      toast('Kiosk mode off');
      location.hash = '#/more';
      await bootstrap();
    });
  };

  let resultTimer;
  const showBanner = (name, action, at) => {
    const box = document.getElementById('kiosk-result');
    if (!box) return;
    box.innerHTML = `<div class="kiosk-banner ${action}">
      ${action === 'in' ? '✅' : '👋'} <b>${esc(name)}</b> clocked <b>${action.toUpperCase()}</b> at ${fmtTime(at)}
    </div>`;
    clearTimeout(resultTimer);
    resultTimer = setTimeout(() => { box.innerHTML = ''; }, 4000);
  };

  bindPinPad(document.querySelector('.kiosk-wrap'), async (pin) => {
    const { user, entry, shift } = await api('/api/kiosk/status', { method: 'POST', body: { pin } });
    if (!entry) {
      // Clock in right away, tagged with the kiosk venue and any scheduled sub-job.
      const loc = await getLocation();
      const { name, action, at } = await api('/api/kiosk/punch', {
        method: 'POST',
        body: { ...loc, pin, venue_id: kv?.id || shift?.venue_id || null, role_id: shift?.role_id || null, shift_id: shift?.id || null },
      });
      showBanner(name, action, at);
    } else {
      // Clock out goes through the summary popup.
      openClockoutForm({
        title: `Clock out — ${user.name}`,
        entry, shift,
        lockVenue: user.role !== 'admin',
        onSubmit: async (fields) => {
          const loc = await getLocation();
          const { name, action, at } = await api('/api/kiosk/punch', { method: 'POST', body: { ...loc, pin, ...fields } });
          showBanner(name, action, at);
        },
      });
    }
  });
}
