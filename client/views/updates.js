import { updateBadges } from '../core/realtime.js';
import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, initials, fmtWhen, api } from '../core/util.js';

/* ------------------------------- updates feed ------------------------------- */

export async function renderUpdates() {
  const isAdmin = state.me.role === 'admin';
  const tab = state.updatesTab || 'activity';
  const [{ posts }, { notifications }] = await Promise.all([api('/api/posts'), api('/api/notifications')]);
  state.notifications = notifications;
  const unread = notifications.filter((n) => !n.read).length;

  const activity = notifications.length ? notifications.map((n) => `
    <div class="card notif ${n.read ? '' : 'unread'}">
      <div class="row">
        <span class="grow" data-notif-url="${esc(n.url)}">
          <div class="title">${esc(n.title)}</div>
          ${n.body ? `<div class="body">${esc(n.body)}</div>` : ''}
          <div class="when">${fmtWhen(n.created_at)}</div>
        </span>
        <button class="icon-btn" data-del-notif="${n.id}" title="Remove">✕</button>
      </div>
    </div>`).join('') + `
    <button class="btn secondary" id="clear-notifs" style="margin-top:6px">Clear all</button>`
    : `<div class="empty"><div class="big">🔔</div>Nothing yet.<br>Jobs you're added to, schedule changes and shift reminders show up here.</div>`;

  const announcements = posts.length ? posts.map((p) => `
    <div class="card">
      <div class="row" style="margin-bottom:8px">
        <span class="avatar lg" style="background:${esc(p.user_color || '#888')}">${esc(initials(p.user_name || '?'))}</span>
        <span class="grow">
          <div style="font-weight:700">${esc(p.user_name || 'Removed user')}</div>
          <div class="sub">${fmtWhen(p.created_at)}</div>
        </span>
        ${isAdmin ? `<button class="icon-btn" data-del-post="${p.id}">🗑️</button>` : ''}
      </div>
      ${p.title ? `<div style="font-weight:700;font-size:16px;margin-bottom:4px">${esc(p.title)}</div>` : ''}
      <div style="white-space:pre-wrap">${esc(p.body)}</div>
      <button class="like-btn ${p.liked ? 'on' : ''}" data-like="${p.id}">👍 ${p.likes || ''}</button>
    </div>`).join('')
    : `<div class="empty"><div class="big">📢</div>No company updates yet${isAdmin ? '<br>Tap ＋ to post one' : ''}</div>`;

  shell('Updates', `
    <div class="filter-row">
      <button class="pill ${tab === 'activity' ? 'active' : ''}" data-utab="activity">
        My activity${unread ? ` (${unread})` : ''}
      </button>
      <button class="pill ${tab === 'posts' ? 'active' : ''}" data-utab="posts">Company updates</button>
    </div>
    ${tab === 'activity' ? activity : announcements}
  `, { fab: isAdmin && tab === 'posts' && 'New update' });

  document.querySelectorAll('[data-utab]').forEach((b) => {
    b.onclick = () => { state.updatesTab = b.dataset.utab; render(); };
  });

  if (tab === 'activity') {
    document.querySelectorAll('[data-notif-url]').forEach((el) => {
      el.onclick = () => { location.href = el.dataset.notifUrl; };
    });
    document.querySelectorAll('[data-del-notif]').forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        await api(`/api/notifications/${b.dataset.delNotif}`, { method: 'DELETE' });
        state.notifications = state.notifications.filter((n) => n.id !== Number(b.dataset.delNotif));
        render();
      };
    });
    const clearBtn = document.getElementById('clear-notifs');
    if (clearBtn) clearBtn.onclick = async () => {
      if (!confirm('Clear all activity?')) return;
      await api('/api/notifications', { method: 'DELETE' });
      state.notifications = [];
      render();
    };
    if (unread) {
      api('/api/notifications/read', { method: 'POST' }).then(() => {
        state.notifications = state.notifications.map((n) => ({ ...n, read: 1 }));
        updateBadges();
      });
    }
    return;
  }

  if (isAdmin) {
    document.getElementById('fab').onclick = () => {
      const modal = openModal(`
        <h3>New update</h3>
        <form id="post-form">
          <label>Title (optional)</label><input name="title" placeholder="e.g. Schedule for the holiday weekend">
          <label>Message</label><textarea name="body" rows="5" required placeholder="Everyone gets a notification on their phone…"></textarea>
          <div class="actions"><button type="submit" class="btn">Post & notify team</button></div>
        </form>
      `);
      modal.querySelector('#post-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        await api('/api/posts', { method: 'POST', body: { title: fd.get('title') || '', body: fd.get('body') } });
        closeModal(); toast('Posted — team notified');
        render();
      };
    };
    document.querySelectorAll('[data-del-post]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('Delete this update?')) return;
        await api(`/api/posts/${b.dataset.delPost}`, { method: 'DELETE' });
        render();
      };
    });
  }
  document.querySelectorAll('[data-like]').forEach((b) => {
    b.onclick = async () => { await api(`/api/posts/${b.dataset.like}/like`, { method: 'POST' }); render(); };
  });
}
