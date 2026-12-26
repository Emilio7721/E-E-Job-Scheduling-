import { loadShifts } from '../core/shifts.js';
import { positionName, peoplePickerHTML, markPickerConflicts, bindPeoplePicker } from '../core/people.js';
import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toLocalInput } from '../core/time.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, initials, dateKey, fmtTime, fmtDay, fmtWhen, api } from '../core/util.js';

const openAttireDetail = (item) => import('./attire.js').then((m) => m.openAttireDetail(item));
const openChecklistFill = (...args) => import('./checklists.js').then((m) => m.openChecklistFill(...args));

/* -------------------------------- schedule -------------------------------- */

const STATUS_LABEL = { accepted: 'Accepted', pending: 'Awaiting reply', declined: 'Declined' };

// How the crew on one job is doing: who has answered and who still owes a reply.
function crewStatus(shift) {
  const counts = { accepted: 0, pending: 0, declined: 0 };
  for (const a of shift.assignees) if (counts[a.status] !== undefined) counts[a.status] += 1;
  const total = shift.assignees.length;
  const state = !total ? 'unstaffed'
    : counts.declined ? 'declined'
      : counts.pending ? 'pending' : 'accepted';
  return { ...counts, total, state };
}

// The badge in the corner of a calendar block. Your own answer wins when you're
// on the job; otherwise it's a headcount of who has said yes. Kept to a couple of
// characters — the columns are narrow, and the tooltip carries the long version.
function shiftStatusBadge(s) {
  const mine = s.assignees.find((a) => a.id === state.me.id);
  if (mine) {
    const label = { accepted: '✓ In', pending: 'Reply?', declined: '✗ Out' };
    const tip = { accepted: "You accepted this job", pending: 'You still owe a reply', declined: 'You declined this job' };
    return `<span class="gs-badge ${mine.status}" title="${tip[mine.status]}">${label[mine.status]}</span>`;
  }
  const c = crewStatus(s);
  if (!c.total) return '<span class="gs-badge unstaffed" title="Nobody assigned yet">⚠ 0</span>';
  const tip = `${c.accepted} accepted · ${c.pending} awaiting reply · ${c.declined} declined`;
  return `<span class="gs-badge ${c.state}" title="${tip}">✓ ${c.accepted}/${c.total}</span>`;
}

// A one-line read on the whole visible week, so nobody has to open each job.
function weekStatusHTML() {
  const isAdmin = state.me.role === 'admin';
  let mineWaiting = 0, pending = 0, declined = 0, accepted = 0;
  for (const s of state.shifts) {
    if (s.assignees.find((a) => a.id === state.me.id)?.status === 'pending') mineWaiting += 1;
    for (const a of s.assignees) {
      if (a.status === 'pending') pending += 1;
      else if (a.status === 'declined') declined += 1;
      else accepted += 1;
    }
  }
  const spots = accepted + pending + declined;
  if (mineWaiting) {
    return `<button class="status-banner pending" id="jump-pending">⏳ <b>${mineWaiting}</b> job${
      mineWaiting === 1 ? '' : 's'} waiting on your reply — tap to answer</button>`;
  }
  if (!spots) return '';
  if (isAdmin && (pending || declined)) {
    const bits = [];
    if (pending) bits.push(`<b>${pending}</b> still to reply`);
    if (declined) bits.push(`<b>${declined}</b> declined`);
    return `<div class="status-banner ${declined ? 'declined' : 'pending'}">${
      declined ? '⚠️' : '⏳'} ${bits.join(' · ')} of ${spots} spot${spots === 1 ? '' : 's'} this week</div>`;
  }
  return `<div class="status-banner accepted">✓ Everyone has replied${isAdmin ? ` — all ${spots} spots accepted` : ''}</div>`;
}

const CAL_LEGEND = `
  <div class="cal-legend">
    <span class="lg-item accepted">Accepted</span>
    <span class="lg-item pending">Awaiting reply</span>
    <span class="lg-item declined">Declined</span>
  </div>`;

export function renderSchedule() {
  const days = [...Array(7)].map((_, i) => {
    const d = new Date(state.weekStart); d.setDate(d.getDate() + i);
    return d;
  });
  const byDay = {};
  for (const s of state.shifts) (byDay[dateKey(new Date(s.starts_at))] ||= []).push(s);
  const isAdmin = state.me.role === 'admin';

  // The day a new job lands on. Whatever was tapped stays picked while it is on
  // screen; paging to another week falls back to today, else that week's Monday.
  const todayKey = dateKey(new Date());
  const weekKeys = days.map(dateKey);
  if (!weekKeys.includes(state.selectedDay)) {
    state.selectedDay = weekKeys.includes(todayKey) ? todayKey : weekKeys[0];
  }
  const selectedDate = new Date(`${state.selectedDay}T12:00`);

  const rangeLabel = `${days[0].toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${days[6].toLocaleDateString([], { month: 'short', day: 'numeric' })}`;

  shell('Schedule', `
    <div class="week-nav">
      <button class="icon-btn" id="prev-week">‹</button>
      <div class="range">${rangeLabel}
        <div class="sub" style="font-weight:500">${days[0].toLocaleDateString([], { year: 'numeric' })}</div>
      </div>
      <button class="icon-btn" id="next-week">›</button>
    </div>
    ${isAdmin ? `
      <div class="filter-row">
        <button class="pill ${state.scheduleFilter === 'all' ? 'active' : ''}" data-filter="all">Everyone</button>
        <button class="pill ${state.scheduleFilter === 'mine' ? 'active' : ''}" data-filter="mine">My jobs</button>
      </div>` : ''}
    ${weekStatusHTML()}
    ${CAL_LEGEND}
    ${weekCalendarHTML(days, byDay)}
    ${isAdmin ? `<p class="cal-hint">Tap a date to schedule on it — new jobs start on <b id="sel-day">${
      esc(selectedDate.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))
    }</b>. Tap an empty slot to add a job at that hour.</p>` : ''}
  `, { fab: isAdmin && 'New job' });

  document.getElementById('prev-week').onclick = () => {
    state.weekStart.setDate(state.weekStart.getDate() - 7);
    loadShifts().then(render);
  };
  document.getElementById('next-week').onclick = () => {
    state.weekStart.setDate(state.weekStart.getDate() + 7);
    loadShifts().then(render);
  };
  document.querySelectorAll('[data-filter]').forEach((b) => {
    b.onclick = () => { state.scheduleFilter = b.dataset.filter; loadShifts().then(render); };
  });
  const fab = document.getElementById('fab');
  if (fab) fab.onclick = () => openShiftModal();
  document.querySelectorAll('[data-shift]').forEach((el) => {
    el.onclick = () => openShiftDetail(state.shifts.find((s) => s.id === Number(el.dataset.shift)));
  });

  // Tapping a date picks the day every new job starts on — no reload needed,
  // the week's jobs are already in hand.
  document.querySelectorAll('.cal-day[data-day]').forEach((btn) => {
    btn.onclick = () => { state.selectedDay = btn.dataset.day; render(); };
  });

  // Tapping empty space in a day is the quick way in: it picks the day *and*
  // the hour, and opens the sheet already filled in.
  if (isAdmin) {
    document.querySelectorAll('.cal-col[data-day]').forEach((col) => {
      col.onclick = (e) => {
        if (e.target.closest('.grid-shift')) return;   // that's a job, not empty space
        const y = e.clientY - col.getBoundingClientRect().top;
        const minutes = Math.max(0, Math.min(23 * 60 + 30, Math.floor(y / CAL_PX_PER_HOUR * 2) * 30));
        state.selectedDay = col.dataset.day;
        openShiftModal(null, { day: col.dataset.day, startMin: minutes });
      };
    });
  }

  // The banner is a shortcut straight to the first job that needs an answer.
  const jump = document.getElementById('jump-pending');
  if (jump) jump.onclick = () => {
    const next = state.shifts.find((s) => s.assignees.find((a) => a.id === state.me.id)?.status === 'pending');
    if (next) openShiftDetail(next);
  };

  // The grid runs midnight to midnight, so where it opens matters. Down: the
  // now-line, else the first job of the week, else 7 AM. Across: on a phone the
  // week is wider than the screen, so it opens on today — or on whichever day
  // is picked when today isn't in this week.
  const body = document.querySelector('.cal-scroll');
  if (body) {
    const target = document.querySelector('.cal-now') || document.querySelector('.grid-shift');
    body.scrollTop = target
      ? Math.max(0, target.offsetTop - 90)
      : 7 * CAL_PX_PER_HOUR;

    const column = document.querySelector(`.cal-col[data-day="${state.selectedDay}"]`)
      || document.querySelector('.cal-col.today');
    if (column && body.scrollWidth > body.clientWidth) {
      // Sit the day just right of the pinned hour gutter, and never scroll past
      // the end of the week.
      const gutter = document.querySelector('.cal-gutter')?.offsetWidth || 48;
      const delta = column.getBoundingClientRect().left - body.getBoundingClientRect().left - gutter;
      body.scrollLeft = Math.max(0, Math.min(
        body.scrollLeft + delta,
        body.scrollWidth - body.clientWidth
      ));
    }
  }
}

// Members only see who else is working when they share that venue that day.
function canSeeCrew(shift, dayKeyValue, allShifts) {
  if (state.me.role === 'admin') return true;
  if (shift.assignees.some((a) => a.id === state.me.id)) return true;
  if (!shift.venue_id) return false;
  return allShifts.some((other) => (
    other.venue_id === shift.venue_id
    && dateKey(new Date(other.starts_at)) === dayKeyValue
    && other.assignees.some((a) => a.id === state.me.id)
  ));
}

// Apple-Calendar-style week view: a column per day, hours down the side,
// jobs drawn as tinted blocks in their real time slots.
const CAL_PX_PER_HOUR = 52;

function hexToRgba(hex, alpha) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return `rgba(168,134,44,${alpha})`;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${alpha})`;
}

function hourLabel(h) {
  if (h === 0) return '12 AM';
  if (h === 12) return 'noon';
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

function weekCalendarHTML(days, byDay) {
  const all = state.shifts;
  // Midnight to midnight, always. Load-outs run past 2 AM and deliveries start
  // before six, so the grid covers the whole day rather than a window guessed
  // from whatever happens to be booked — it opens scrolled to the working part.
  const startHour = 0;
  const endHour = 24;
  const hours = endHour - startHour;
  const height = hours * CAL_PX_PER_HOUR;
  const todayKey = dateKey(new Date());

  const header = days.map((d) => {
    const key = dateKey(d);
    // A running tally per day so a glance down the header shows where replies are missing.
    const tally = (byDay[key] || []).reduce((acc, s) => {
      const c = crewStatus(s);
      return { accepted: acc.accepted + c.accepted, pending: acc.pending + c.pending, declined: acc.declined + c.declined };
    }, { accepted: 0, pending: 0, declined: 0 });
    const marks = ['accepted', 'pending', 'declined']
      .filter((k) => tally[k])
      .map((k) => `<span class="cal-mark ${k}" title="${tally[k]} ${STATUS_LABEL[k].toLowerCase()}">${tally[k]}</span>`)
      .join('');
    return `
      <button type="button" class="cal-day ${key === todayKey ? 'today' : ''} ${key === state.selectedDay ? 'selected' : ''}"
              data-day="${key}" title="Schedule on ${d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}">
        <div class="cal-dow">${d.toLocaleDateString([], { weekday: 'short' }).toUpperCase()}</div>
        <div class="cal-date">${d.getDate()}</div>
        <div class="cal-marks">${marks}</div>
      </button>`;
  }).join('');

  const gutter = [...Array(hours)].map((_, i) => `
    <div class="cal-hour" style="height:${CAL_PX_PER_HOUR}px"><span>${hourLabel((startHour + i) % 24)}</span></div>`).join('');

  const columns = days.map((d) => {
    const key = dateKey(d);
    const items = (byDay[key] || []).slice().sort((a, b) => a.starts_at.localeCompare(b.starts_at));

    // Side-by-side lanes when jobs overlap.
    const lanes = [];
    const placed = items.map((s) => {
      const st = new Date(s.starts_at), en = new Date(s.ends_at);
      const fromMin = st.getHours() * 60 + st.getMinutes();
      const toMin = dateKey(en) === key ? en.getHours() * 60 + en.getMinutes() : 24 * 60;
      let lane = lanes.findIndex((end) => end <= fromMin);
      if (lane === -1) { lane = lanes.length; lanes.push(toMin); } else lanes[lane] = toMin;
      return { s, fromMin, toMin, lane };
    });
    const laneCount = Math.max(1, lanes.length);

    const blocks = placed.map(({ s, fromMin, toMin, lane }) => {
      const top = ((fromMin - startHour * 60) / 60) * CAL_PX_PER_HOUR;
      const h = Math.max(26, ((toMin - fromMin) / 60) * CAL_PX_PER_HOUR - 2);
      const color = s.venue_color || '#a8862c';
      const width = 100 / laneCount;
      const showCrew = canSeeCrew(s, key, all);
      const compact = h < 52;
      const crew = crewStatus(s);
      const mine = s.assignees.find((a) => a.id === state.me.id);
      return `
        <div class="grid-shift st-${mine ? mine.status : crew.state}" data-shift="${s.id}"
             style="top:${top}px;height:${h}px;left:calc(${lane * width}% + 2px);width:calc(${width}% - 4px);
                    background:${hexToRgba(color, 0.18)};border-left-color:${esc(color)}">
          ${shiftStatusBadge(s)}
          <div class="gs-time">${fmtTime(s.starts_at)}${compact ? '' : ` – ${fmtTime(s.ends_at)}`}</div>
          <div class="gs-title">${esc(s.title)}</div>
          ${!compact && s.venue_name ? `<div class="gs-venue">${esc(s.venue_name)}</div>` : ''}
          ${!compact && showCrew && s.assignees.length
            ? `<div class="gs-people">${s.assignees.map((a) => `<span class="gs-person ${a.status}" title="${
              esc(a.name)} — ${STATUS_LABEL[a.status] || ''}">${esc(a.name.split(' ')[0])}</span>`).join('')}</div>`
            : (!compact && s.assignees.length ? `<div class="gs-people muted">${s.assignees.length} scheduled</div>` : '')}
        </div>`;
    }).join('');

    const lines = [...Array(hours)].map((_, i) => `
      <div class="cal-line" style="top:${i * CAL_PX_PER_HOUR}px"></div>`).join('');

    return `<div class="cal-col ${key === todayKey ? 'today' : ''} ${key === state.selectedDay ? 'selected' : ''}"
                 data-day="${key}">${lines}${blocks}</div>`;
  }).join('');

  // Red "now" line, like the reference calendar.
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const showNow = days.some((d) => dateKey(d) === todayKey)
    && nowMin >= startHour * 60 && nowMin <= endHour * 60;
  const nowTop = ((nowMin - startHour * 60) / 60) * CAL_PX_PER_HOUR;

  // One scroller for both axes: the hour gutter pins left and the day header
  // pins top, so a phone can scroll across the week and keep its bearings.
  return `
    <div class="cal">
      <div class="cal-scroll">
        <div class="cal-inner">
          <div class="cal-header">
            <div class="cal-gutter-head"></div>
            <div class="cal-days">${header}</div>
          </div>
          <div class="cal-body" style="height:${height}px">
            <div class="cal-gutter">${gutter}</div>
            <div class="cal-cols">
              ${columns}
              ${showNow ? `
                <div class="cal-now" style="top:${nowTop}px">
                  <span class="cal-now-label">${fmtTime(now.toISOString())}</span>
                </div>` : ''}
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

function openShiftDetail(s) {
  const isAdmin = state.me.role === 'admin';
  const mine = s.assignees.find((a) => a.id === state.me.id);
  const hours = ((new Date(s.ends_at) - new Date(s.starts_at)) / 3600000).toFixed(1).replace(/\.0$/, '');
  const statusLabel = { accepted: '✓ Accepted', declined: '✗ Declined', pending: '• Awaiting reply' };
  const crew = crewStatus(s);

  const modal = openModal(`
    <div class="detail-title" style="border-left:5px solid ${esc(s.venue_color || 'var(--brand)')}">
      <h3>${esc(s.title)}</h3>
      <div class="detail-when">${fmtDay(s.starts_at)}</div>
    </div>

    <div class="detail-rows">
      <div class="detail-row">
        <span class="detail-ico">🕐</span>
        <span><b>${fmtTime(s.starts_at)} – ${fmtTime(s.ends_at)}</b><div class="sub">${hours} hour${hours === '1' ? '' : 's'}</div></span>
      </div>
      ${s.venue_name ? `
      <div class="detail-row">
        <span class="detail-ico">📍</span>
        <span><b>${esc(s.venue_name)}</b>${s.venue_address ? `<div class="sub">${esc(s.venue_address)}</div>` : ''}</span>
        ${s.venue_address ? `<button class="btn small secondary" data-map-detail="${encodeURIComponent(s.venue_address)}">Map</button>` : ''}
      </div>` : ''}
      ${s.role_name ? `
      <div class="detail-row">
        <span class="detail-ico">🧑‍🍳</span>
        <span><b>${esc(s.role_name)}</b><div class="sub">Job</div></span>
      </div>` : ''}
      ${s.attire_name ? `
      <div class="detail-row">
        <span class="detail-ico">👔</span>
        <span><b>${esc(s.attire_name)}</b><div class="sub">${esc(s.attire_description || 'Attire')}</div></span>
        ${s.attire_id ? `<button class="btn small secondary" data-attire-detail="${s.attire_id}">View</button>` : ''}
      </div>` : ''}
      ${s.notes ? `
      <div class="detail-row">
        <span class="detail-ico">📝</span>
        <span style="white-space:pre-wrap">${esc(s.notes)}</span>
      </div>` : ''}
    </div>

    <div class="section-title" style="margin-top:16px">Team on this job (${s.assignees.length})</div>
    ${s.assignees.length ? `<div class="crew-tally">
      <span class="lg-item accepted">${crew.accepted} accepted</span>
      <span class="lg-item pending">${crew.pending} awaiting reply</span>
      <span class="lg-item declined">${crew.declined} declined</span>
    </div>` : ''}
    ${!canSeeCrew(s, dateKey(new Date(s.starts_at)), state.shifts)
      ? `<p class="sub">${s.assignees.length} scheduled. You only see names for jobs at a venue you're working that day.</p>`
      : s.assignees.length ? `<div class="detail-people">
      ${s.assignees.map((a) => `
        <div class="row detail-person">
          <span class="avatar lg" style="background:${esc(a.color)}">${esc(initials(a.name))}</span>
          <span class="grow">
            <div style="font-weight:700">${esc(a.name)}${a.id === state.me.id ? ' <span class="sub">(you)</span>' : ''}</div>
            <div class="sub ${a.status}">${statusLabel[a.status] || ''}</div>
          </span>
        </div>`).join('')}
    </div>` : '<p class="sub">Nobody assigned yet.</p>'}
    <div id="detail-checklists"></div>
    <div id="detail-changes"></div>
    <div id="detail-tips"></div>

    ${mine ? (mine.status === 'pending' ? `
      <div class="actions">
        <button class="btn danger" data-detail-respond="declined">Decline</button>
        <button class="btn" data-detail-respond="accepted">Accept</button>
      </div>` : `
      <div class="own-status ${mine.status}">
        <span class="grow">${mine.status === 'accepted' ? '✓ You accepted this job' : '✗ You declined this job'}</span>
        <button class="btn small secondary" data-detail-respond="${mine.status === 'accepted' ? 'declined' : 'accepted'}">${
          mine.status === 'accepted' ? 'Decline instead' : 'Accept instead'}</button>
      </div>`) : ''}
    <div class="actions">
      ${isAdmin ? '<button class="btn secondary" id="detail-edit">Edit job</button>' : ''}
      <button class="btn ${isAdmin ? 'secondary' : ''}" id="detail-close">Close</button>
    </div>
  `);

  modal.querySelector('#detail-close').onclick = closeModal;

  // Checklists due on this job — only the ones this person's position covers.
  const drawChecklists = () => api(`/api/shifts/${s.id}/checklists`).then(({ checklists }) => {
    const box = modal.querySelector('#detail-checklists');
    if (!box || !checklists.length) return;
    box.innerHTML = `
      <div class="section-title" style="margin-top:16px">Checklists for this job</div>
      <div class="detail-people">
        ${checklists.map((c) => {
          const mine = c.submissions.filter((x) => x.user_name === state.me.name);
          return `
          <div class="row detail-person">
            <span class="detail-ico">📋</span>
            <span class="grow">
              <div style="font-weight:700">${esc(c.title)}</div>
              <div class="sub">${c.submissions.length
                ? `✅ ${c.submissions.length} turned in${mine.length ? ' · including yours' : ''}`
                : '⏳ Not submitted for this job yet'}</div>
            </span>
            <button class="btn small${c.submissions.length ? ' secondary' : ''}" data-cl-fill="${c.id}">${mine.length ? 'Fill again' : 'Fill in'}</button>
          </div>`;
        }).join('')}
      </div>`;
    box.querySelectorAll('[data-cl-fill]').forEach((b) => {
      b.onclick = () => {
        const list = checklists.find((c) => c.id === Number(b.dataset.clFill));
        openChecklistFill(list, s.id, () => { closeModal(); loadShifts().then(render); });
      };
    });
  }).catch(() => {});
  drawChecklists();

  // A QR code guests at this job can scan to tip the crew.
  if (state.settings.tips_enabled === '1' && (mine || isAdmin)) {
    api(`/api/shifts/${s.id}/tip-link`).then(({ link, crew: tippable }) => {
      const box = modal.querySelector('#detail-tips');
      if (!box || !link) return;
      box.innerHTML = `
        <div class="section-title" style="margin-top:16px">Guest tips</div>
        <button class="btn secondary" id="detail-tip-qr">Show the tip QR code</button>
        <p class="hint">${tippable
          ? `Guests will see the ${tippable} accepted crew member${tippable === 1 ? '' : 's'} who added a Venmo.`
          : 'Nobody who accepted this job has added their Venmo yet (Tips screen).'}</p>`;
      box.querySelector('#detail-tip-qr').onclick = () => import('./tips.js').then((m) => m.showTipCode(link, 'Tip the team', s.title));
    }).catch(() => {});
  }

  // Any edits an admin made since the job was created.
  api(`/api/shifts/${s.id}/changes`).then(({ changes }) => {
    const box = modal.querySelector('#detail-changes');
    if (!box || !changes.length) return;
    box.innerHTML = `
      <div class="section-title" style="margin-top:16px">Changes</div>
      <div class="detail-people">
        ${changes.map((c) => `
          <div class="detail-person change-row">
            <span class="detail-ico">✏️</span>
            <span class="grow">
              <div>${esc(c.summary)}</div>
              <div class="sub">${esc(c.user_name || 'An admin')} · ${fmtWhen(c.created_at)}</div>
            </span>
          </div>`).join('')}
      </div>`;
  }).catch(() => {});
  const attireBtn = modal.querySelector('[data-attire-detail]');
  if (attireBtn) attireBtn.onclick = () => {
    closeModal();
    openAttireDetail(state.attire.find((a) => a.id === Number(attireBtn.dataset.attireDetail)));
  };
  const mapBtn = modal.querySelector('[data-map-detail]');
  if (mapBtn) mapBtn.onclick = () => window.open(`https://maps.google.com/?q=${mapBtn.dataset.mapDetail}`, '_blank');
  const editBtn = modal.querySelector('#detail-edit');
  if (editBtn) editBtn.onclick = () => { closeModal(); openShiftModal(s); };
  modal.querySelectorAll('[data-detail-respond]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/shifts/${s.id}/respond`, { method: 'POST', body: { status: b.dataset.detailRespond } });
      closeModal();
      toast(b.dataset.detailRespond === 'accepted' ? 'Job accepted ✅' : 'Job declined');
      loadShifts().then(render);
    };
  });
}

// `prefill` comes from tapping an empty slot in the calendar: { day, startMin }.
// Without it a new job starts at 9 AM on whichever day is picked, and every new
// job runs eight hours until the admin says otherwise — a start past 4 PM simply
// ends the following morning, which is what a load-out actually does.
function openShiftModal(shift = null, prefill = null) {
  const selected = new Set(shift ? shift.assignees.map((a) => a.id) : []);
  const day = shift ? dateKey(new Date(shift.starts_at)) : (prefill?.day || state.selectedDay);
  const startMin = prefill?.startMin ?? 9 * 60;
  const start = new Date(`${day}T00:00`);
  start.setMinutes(startMin);
  const end = new Date(start.getTime() + 8 * 3600 * 1000);
  const startVal = shift ? toLocalInput(shift.starts_at) : toLocalInput(start.toISOString());
  const endVal = shift ? toLocalInput(shift.ends_at) : toLocalInput(end.toISOString());
  const dayLabel = new Date(`${day}T12:00`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });

  const modal = openModal(`
    <h3>${shift ? 'Edit job' : `New job — ${esc(dayLabel)}`}</h3>
    <form id="shift-form">
      <label>Title</label><input name="title" required placeholder="e.g. Bar setup — wedding" value="${esc(shift?.title || '')}">
      <label>Venue</label>
      <select name="venue_id">
        <option value="">No venue</option>
        ${state.venues.map((v) => `<option value="${v.id}" ${shift?.venue_id === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
      </select>
      <label>Job (optional)</label>
      <select name="role_id">
        <option value="">No job</option>
        ${state.roles.map((r) => `<option value="${r.id}" ${shift?.role_id === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}
      </select>
      <label>Attire (optional)</label>
      <select name="attire_id">
        <option value="">No attire specified</option>
        ${state.attire.map((a) => `<option value="${a.id}" ${shift?.attire_id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
      </select>
      <label>Starts</label><input name="starts_at" type="datetime-local" required value="${startVal}">
      <label>Ends</label><input name="ends_at" type="datetime-local" required value="${endVal}">
      <label>Notes</label><textarea name="notes" rows="2" placeholder="Instructions, dress code, contact…">${esc(shift?.notes || '')}</textarea>
      <label>Assign team members</label>
      <p class="hint" style="margin:0 0 6px">Search by name or by position — typing a position (e.g. Server) shows everyone who holds it.</p>
      <div class="picker-quick" id="shift-picker-quick" hidden>
        <button type="button" class="btn small secondary" id="shift-picker-by-job"></button>
      </div>
      ${peoplePickerHTML(state.users, selected, { id: 'shift-picker' })}
      <div class="actions">
        ${shift ? `<button type="button" class="btn danger" id="delete-shift">Delete</button>` : ''}
        <button type="submit" class="btn">${shift ? 'Save changes' : 'Create job'}</button>
      </div>
    </form>
  `);

  const filterPicker = bindPeoplePicker(modal, selected, { id: 'shift-picker' });

  // The job on a shift changes week to week, so offer a one-tap shortcut to the
  // people whose main position matches the job that's currently picked.
  const roleSel = modal.querySelector('[name=role_id]');
  const search = modal.querySelector('#shift-picker-search');
  const quick = modal.querySelector('#shift-picker-quick');
  const quickBtn = modal.querySelector('#shift-picker-by-job');
  const currentJob = () => state.roles.find((r) => r.id === Number(roleSel.value)) || null;
  const refreshQuick = () => {
    const job = currentJob();
    const n = job
      ? state.users.filter((u) => positionName(u).toLowerCase() === job.name.toLowerCase()).length
      : 0;
    quick.hidden = !n;
    if (!n) return;
    const on = search.value.trim().toLowerCase() === job.name.toLowerCase();
    quickBtn.textContent = `Only ${job.name} (${n})`;
    quickBtn.classList.toggle('secondary', !on);
  };
  quickBtn.onclick = () => {
    const job = currentJob();
    if (!job) return;
    search.value = search.value.trim().toLowerCase() === job.name.toLowerCase() ? '' : job.name;
    filterPicker();
    refreshQuick();
  };
  search.addEventListener('input', refreshQuick);
  roleSel.addEventListener('change', refreshQuick);
  refreshQuick();

  // Keep the availability markers in step with whatever times are chosen.
  const refreshConflicts = () => {
    const fd = new FormData(modal.querySelector('#shift-form'));
    const from = fd.get('starts_at'), to = fd.get('ends_at');
    if (!from || !to) return;
    markPickerConflicts(modal, {
      id: 'shift-picker',
      starts_at: new Date(from).toISOString(),
      ends_at: new Date(to).toISOString(),
      shift_id: shift?.id || null,
    });
  };
  modal.querySelector('[name=starts_at]').addEventListener('change', refreshConflicts);
  modal.querySelector('[name=ends_at]').addEventListener('change', refreshConflicts);
  refreshConflicts();

  const del = modal.querySelector('#delete-shift');
  if (del) del.onclick = async () => {
    if (!confirm('Delete this job? Assigned team members will be notified.')) return;
    await api(`/api/shifts/${shift.id}`, { method: 'DELETE' });
    closeModal(); toast('Job deleted');
    loadShifts().then(render);
  };
  modal.querySelector('#shift-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = {
      title: fd.get('title'),
      venue_id: fd.get('venue_id') ? Number(fd.get('venue_id')) : null,
      role_id: fd.get('role_id') ? Number(fd.get('role_id')) : null,
      attire_id: fd.get('attire_id') ? Number(fd.get('attire_id')) : null,
      starts_at: new Date(fd.get('starts_at')).toISOString(),
      ends_at: new Date(fd.get('ends_at')).toISOString(),
      notes: fd.get('notes') || '',
      assignee_ids: [...selected],
    };
    try {
      await api(shift ? `/api/shifts/${shift.id}` : '/api/shifts', { method: shift ? 'PATCH' : 'POST', body });
      closeModal(); toast(shift ? 'Job updated — team notified' : 'Job created — team notified');
      loadShifts().then(render);
    } catch (err) {
      if (err.conflicts?.length) showConflicts(err.conflicts);
      else toast(err.message);
    }
  };
}

function showConflicts(conflicts) {
  openModal(`
    <h3>⚠️ Scheduling conflict</h3>
    <p class="sub">This job can't be saved until these are resolved:</p>
    <div class="detail-people" style="margin-top:10px">
      ${conflicts.map((c) => `
        <div class="detail-person">
          <span class="detail-ico">${c.kind === 'unavailable' ? '📗' : '📅'}</span>
          <span class="grow">${esc(c.message)}</span>
        </div>`).join('')}
    </div>
    <div class="actions"><button class="btn" onclick="document.querySelector('.modal-backdrop').remove()">Got it</button></div>
  `);
}
