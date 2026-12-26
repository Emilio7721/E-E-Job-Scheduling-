import { contactOf } from '../core/session.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { esc, initials } from '../core/util.js';

/* ---------------------------------- more hub --------------------------------- */

export function renderMore() {
  const isAdmin = state.me.role === 'admin';
  const items = [
    { href: '#/hours', icon: '🕐', label: 'Hours Requests', sub: 'Submit worked hours for approval' },
    { href: '#/pay', icon: '💳', label: 'My Pay', sub: 'Paystubs & direct deposit' },
    { href: '#/tips', icon: '🙌', label: 'Tips', sub: 'Your Venmo tip code & tips you received' },
    { href: '#/forms', icon: '📄', label: 'Documents', sub: 'Read & sign uploaded documents' },
    { href: '#/checklists', icon: '📋', label: 'Checklists', sub: isAdmin ? 'Build the per-shift checklists for each venue' : 'Shift checklists you fill in' },
    { href: '#/knowledge', icon: '📖', label: 'Knowledge Base', sub: 'The rules we all work to' },
    ...(isAdmin ? [
      { href: '#/texts', icon: '✉️', label: 'Text Messages', sub: 'One message to every phone, now or scheduled' },
      { href: '#/attire', icon: '👔', label: 'Attire', sub: 'What the team wears on each job' },
      { href: '#/timesheets', icon: '🧾', label: 'Timesheets', sub: 'Review, approve & download hours' },
      { href: '#/payroll', icon: '💵', label: 'Payroll', sub: 'Paystubs & the direct deposit file' },
      { href: '#/kiosk', icon: '🔢', label: 'Kiosk Mode', sub: 'Lock this device into a PIN punch clock' },
      { href: '#/signed', icon: '📁', label: 'Signed Documents', sub: 'Who signed what & download copies' },
      { href: '#/roles', icon: '🧑‍🍳', label: 'Jobs', sub: 'Server, Bar Back, Set Up… (clock-outs & scheduling)' },
      { href: '#/positions', icon: '👥', label: 'Positions', sub: 'Team positions & admin permissions' },
    ] : []),
    { href: '#/venues', icon: '📍', label: 'Venues', sub: 'Work locations' },
    { href: '#/team', icon: '👥', label: 'Team', sub: 'People & roles' },
    { href: '#/notifications', icon: '🔔', label: 'Notifications', sub: 'Choose what reaches your phone' },
    { href: '#/settings', icon: '⚙️', label: 'Settings', sub: 'Notifications & account' },
  ];
  shell('More', `
    <img src="/brand/logo.png" alt="E&amp;E Management" style="display:block;max-width:190px;margin:2px auto 16px">
    <div class="card row" style="margin-bottom:16px">
      <span class="avatar lg" style="background:${esc(state.me.color)}">${esc(initials(state.me.name))}</span>
      <span class="grow">
        <div style="font-weight:700">${esc(state.me.name)}</div>
        <div class="sub">${esc(contactOf(state.me))}</div>
      </span>
      <span class="role-tag">${state.me.role}</span>
    </div>
    ${items.map((i) => `
      <button class="channel-row" data-href="${i.href}">
        <span class="venue-icon" style="background:var(--brand-soft);color:var(--text);font-size:20px">${i.icon}</span>
        <span class="info"><div class="name">${i.label}</div><div class="preview">${i.sub}</div></span>
        <span class="sub">›</span>
      </button>`).join('')}
  `);
  document.querySelectorAll('[data-href]').forEach((b) => {
    b.onclick = () => { location.hash = b.dataset.href; };
  });
}
