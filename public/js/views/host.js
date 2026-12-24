import { api, esc, fmtDate, fmtInr } from '../api.js';
import { openEventEditorModal } from './eventModal.js';

export async function loadAndRenderHostView(root, state, ctx) {
  if (!state.user || (state.user.role !== 'host' && state.user.role !== 'admin')) {
    root.innerHTML = `
      <div class="empty-state">
        <h2>Host Studio</h2>
        <p>Sign in with a <strong>Host</strong> or <strong>Admin</strong> account to create and manage your events.</p>
        <button class="btn btn-primary" id="host-signin-btn">Sign In as Host</button>
      </div>
    `;
    root.querySelector('#host-signin-btn')?.addEventListener('click', () => ctx.openAuth());
    return;
  }

  let data;
  try {
    data = await api('/api/host/dashboard');
  } catch (err) {
    root.innerHTML = `<div class="notice error">${esc(err.message)}</div>`;
    return;
  }

  const { stats, events, recentTickets, settings } = data;

  root.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Host Studio</h1>
        <div class="section-sub">Create events, manage seating, control waitlists, and scan tickets at the gate.</div>
      </div>
      <button class="btn btn-primary" id="btn-host-add-event">+ Create Event</button>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card"><small>Total Revenue</small><strong>${fmtInr(stats.totalRevenue)}</strong></div>
      <div class="kpi-card"><small>Tickets Sold</small><strong>${stats.ticketsSold}</strong></div>
      <div class="kpi-card"><small>Checked In</small><strong>${stats.checkedIn}</strong></div>
      <div class="kpi-card"><small>Active Waitlist</small><strong>${stats.activeWaitlist}</strong></div>
      <div class="kpi-card"><small>Resale Volume</small><strong>${fmtInr(stats.resaleVolume)}</strong></div>
    </div>

    <div class="panel">
      <h3>Your Events</h3>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Event</th>
              <th>Date &amp; Venue</th>
              <th>Status &amp; Tickets</th>
              <th>Queue</th>
              <th>Controls</th>
            </tr>
          </thead>
          <tbody>
            ${events.map(ev => `
              <tr>
                <td>
                  <strong>${esc(ev.title)}</strong>
                  <div style="font-size:12px;color:var(--text-muted);">${esc(ev.category)} · ${esc(ev.city)} · ${esc(ev.host_name)}</div>
                  <div style="font-size:11px;color:var(--text-dim);">Organizer: ${esc(ev.policyInfo.organizer.label)} · Resale cap ${ev.max_resale_markup_pct}%</div>
                </td>
                <td>
                  ${esc(fmtDate(ev.start_time))}
                  <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">${esc(ev.venue)}</div>
                </td>
                <td>
                  <span class="badge ${ev.status === 'approved' ? 'badge-active' : ev.status === 'cancelled' ? 'badge-danger' : 'badge-live'}">${esc(ev.status)}</span>
                  <div style="font-size:12px;margin-top:4px;">${ev.soldCount} / ${ev.totalCapacity} sold · ${ev.totalAvailable} left</div>
                  ${
                    ev.seatLayout
                      ? `<div style="font-size:11px;margin-top:3px;"><span class="badge badge-sky">${esc(ev.seatLayout.type)} · ${ev.seatLayoutSeats} seats</span></div>`
                      : ev.seat_layout_type !== 'none'
                      ? `<div style="font-size:11px;margin-top:3px;"><span class="badge">Legacy ${esc(ev.seat_layout_type)}</span></div>`
                      : ''
                  }
                </td>
                <td>
                  <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                    <button class="btn btn-secondary btn-sm" data-host-queue="${esc(ev.id)}" data-next="${!ev.queue_enabled}">
                      ${ev.queue_enabled ? `Queue ON (${ev.queueSummary.waitingQueue})` : 'Queue OFF'}
                    </button>
                    ${
                      ev.queueSummary.waitingQueue > 0
                        ? `<button class="btn btn-emerald btn-sm" data-host-admit="${esc(ev.id)}">Admit Batch</button>`
                        : ''
                    }
                    ${
                      ev.queueSummary.waitingStandby > 0
                        ? `<button class="btn btn-emerald btn-sm" data-host-admit-standby="${esc(ev.id)}">Admit Standby</button>`
                        : ''
                    }
                  </div>
                </td>
                <td>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button class="btn btn-secondary btn-sm" data-host-edit="${esc(ev.id)}">Edit</button>
                    <button class="btn btn-secondary btn-sm" data-host-gate="${esc(ev.id)}">Gate</button>
                    ${
                      ev.status !== 'approved' && ev.status !== 'cancelled'
                        ? `<button class="btn btn-emerald btn-sm" data-host-status="${esc(ev.id)}" data-status="approved">Approve</button>`
                        : ''
                    }
                    ${
                      ev.status === 'approved'
                        ? `<button class="btn btn-secondary btn-sm" data-host-status="${esc(ev.id)}" data-status="suspended">Suspend</button>`
                        : ''
                    }
                    ${
                      ev.status !== 'cancelled'
                        ? `<button class="btn btn-secondary btn-sm" data-host-cancel="${esc(ev.id)}">Force Cancel</button>`
                        : ''
                    }
                    <button class="btn btn-danger btn-sm" data-host-delete="${esc(ev.id)}" data-title="${esc(ev.title)}">Delete</button>
                  </div>
                </td              </tr>
            `).join('')}
          </tbody>
        </table      </div>
    </div>

    <div class="panel">
      <h3>Recent Passes</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Ticket</th><th>Event</th><th>Tier</th><th>Owner</th><th>Status</th><th>Check-in</th></tr></thead>
          <tbody>
            ${recentTickets.map(t => `
              <tr>
                <td><code style="font-family:var(--mono);font-size:11px;">${esc(t.id)}</code></td>
                <td>${esc(t.event_title)}</td>
                <td>${esc(t.tier_name)}</td>
                <td>${esc(t.owner_name)}</td>
                <td><span class="badge ${t.status === 'ACTIVE' ? 'badge-active' : t.status === 'CHECKED_IN' ? 'badge-sky' : t.status === 'CANCELLED' ? 'badge-danger' : 'badge-muted'}">${esc(t.status)}</span></td>
                <td>${t.checked_in_at ? esc(fmtDate(t.checked_in_at)) : '—'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#btn-host-add-event').addEventListener('click', () => {
    openEventEditorModal({ scope: 'host' }, ctx);
  });

  root.querySelectorAll('[data-host-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ev = events.find(e => e.id === btn.dataset.hostEdit);
      if (ev) openEventEditorModal({ scope: 'host', event: ev }, ctx);
    });
  });

  root.querySelectorAll('[data-host-delete]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm(`Permanently delete "${btn.dataset.title}"? Active ticket holders will be refunded 100%.`)) return;
      try {
        const res = await api(`/api/host/events/${btn.dataset.hostDelete}`, { method: 'DELETE' });
        ctx.toast(`Event deleted${res.refundedCount ? ` (${res.refundedCount} active ticket(s) refunded)` : ''}.`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-host-admit]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/events/${btn.dataset.hostAdmit}/queue/admit`, {
          method: 'POST',
          body: { count: 2, mode: 'queue' }
        });
        ctx.toast(`Admitted ${res.admittedCount} attendee(s) from waitlist!`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-host-admit-standby]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/events/${btn.dataset.hostAdmitStandby}/queue/admit`, {
          method: 'POST',
          body: { count: 1, mode: 'standby' }
        });
        ctx.toast(`Admitted ${res.admittedCount} attendee(s) from standby!`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-host-queue]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/admin/events/${btn.dataset.hostQueue}`, {
          method: 'PATCH',
          body: { queueEnabled: btn.dataset.next === 'true' }
        });
        ctx.toast('Queue enforcement updated.');
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-host-status]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/host/events/${btn.dataset.hostStatus}`, {
          method: 'PATCH',
          body: { status: btn.dataset.status }
        });
        ctx.toast(`Event status set to ${btn.dataset.status}.`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-host-cancel]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/admin/events/${btn.dataset.hostCancel}`, {
          method: 'PATCH',
          body: { status: 'cancelled' }
        });
        ctx.toast(`Event cancelled; ${res.autoRefundedCount} ticket(s) refunded 100%.`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-host-gate]').forEach(btn => {
    btn.addEventListener('click', () => {
      window.location.hash = '#gate';
    });
  });
}