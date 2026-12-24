import { api, esc, fmtDate, fmtInr } from '../api.js';
import { openEventEditorModal } from './eventModal.js';

export async function loadAndRenderAdminView(root, state, ctx) {
  if (!state.user || state.user.role !== 'admin') {
    root.innerHTML = `
      <div class="empty-state">
        <h2>Platform Admin Console</h2>
        <p>Sign in with an <strong>Admin</strong> account to add, edit, delete, or moderate all platform events and policy overrides.</p>
        <button class="btn btn-primary" id="admin-signin-btn">Sign In as Admin</button>
      </div>
    `;
    root.querySelector('#admin-signin-btn')?.addEventListener('click', () => ctx.openAuth());
    return;
  }

  let data;
  try {
    data = await api('/api/admin/dashboard');
  } catch (err) {
    root.innerHTML = `<div class="notice error">${esc(err.message)}</div>`;
    return;
  }

  const { kpis, events, settings, auditLogs } = data;

  root.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Platform Admin Console</h1>
        <div class="section-sub">Create, edit, delete, and moderate all events, enforce anti-scalping resale caps, override cancellation terms, and review audit trails.</div>
      </div>
      <div style="display:flex;gap:10px;align-items:center;">
        <span class="badge badge-danger">Admin Governance</span>
        <button class="btn btn-primary" id="btn-admin-add-event">+ Add Event</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card"><small>Platform GMV</small><strong>${fmtInr(kpis.gmv)}</strong></div>
      <div class="kpi-card"><small>Active Passes</small><strong>${kpis.activeTickets}</strong></div>
      <div class="kpi-card"><small>Total Refunds Issued</small><strong>${fmtInr(kpis.totalRefunded)}</strong></div>
      <div class="kpi-card"><small>Resale Volume (Fees)</small><strong>${fmtInr(kpis.resaleSoldVolume)} (${fmtInr(kpis.resaleFeesEarned)})</strong></div>
      <div class="kpi-card"><small>Waiting in Queues</small><strong>${kpis.waitingInQueues}</strong></div>
    </div>

    <div class="panel">
      <h3>All Events — Control, Edit, Override &amp; Delete</h3>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Event &amp; Host</th>
              <th>Status &amp; Supply</th>
              <th>Admin Override Terms</th>
              <th>Queue &amp; Banner</th>
              <th>Controls</th>
            </tr>
          </thead>
          <tbody>
            ${events
              .map(
                (ev) => `<tr>
                  <td>
                    <strong>${esc(ev.title)}</strong>
                    <div style="font-size:12px;color:var(--text-muted);">${esc(ev.host_name)} · ${esc(ev.city)} · ${esc(fmtDate(ev.start_time))}</div>
                    <div style="font-size:11px;color:var(--text-dim);">Organizer: ${esc(ev.policyInfo.organizer.label)} · Cap ${ev.max_resale_markup_pct}%</div>
                    ${ev.featured ? `<div style="margin-top:4px;"><span class="badge badge-gold">★ Featured Banner</span></div>` : ''}
                  </td>
                  <td>
                    <span class="badge ${ev.status === 'approved' ? 'badge-active' : ev.status === 'cancelled' ? 'badge-danger' : 'badge-live'}">${esc(ev.status)}</span>
                    <div style="font-size:12px;margin-top:4px;">${ev.soldCount} / ${ev.totalCapacity} sold</div>
                    ${
                      ev.seatLayout
                        ? `<div style="font-size:11px;margin-top:3px;"><span class="badge badge-sky">${esc(ev.seatLayout.type)} · ${ev.seatLayoutSeats} seats</span></div>`
                        : ev.seat_layout_type !== 'none'
                        ? `<div style="font-size:11px;margin-top:3px;"><span class="badge">Legacy ${esc(ev.seat_layout_type)}</span></div>`
                        : ''
                    }
                  </td>
                  <td>
                    <select class="select" data-admin-override="${esc(ev.id)}">
                      <option value="none" ${ev.admin_policy_override === 'none' ? 'selected' : ''}>Follow Organizer Terms</option>
                      <option value="min_50_refund" ${ev.admin_policy_override === 'min_50_refund' ? 'selected' : ''}>Admin 50% Minimum Floor</option>
                      <option value="force_full_refund" ${ev.admin_policy_override === 'force_full_refund' ? 'selected' : ''}>Admin 100% Refund Mandate</option>
                      <option value="force_no_refund" ${ev.admin_policy_override === 'force_no_refund' ? 'selected' : ''}>Admin No-Refund Lock</option>
                    </select>
                  </td>
                  <td>
                    <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                      <button class="btn ${ev.featured ? 'btn-emerald' : 'btn-secondary'} btn-sm" data-admin-featured="${esc(ev.id)}" data-next="${!ev.featured}">
                        ${ev.featured ? '★ Banner ON' : '☆ Banner OFF'}
                      </button>
                      <button class="btn btn-secondary btn-sm" data-admin-queue="${esc(ev.id)}" data-next="${!ev.queue_enabled}">
                        ${ev.queue_enabled ? `Queue ON (${ev.queueSummary.waitingQueue})` : 'Queue OFF'}
                      </button>
                      ${
                        ev.queueSummary.waitingQueue > 0
                          ? `<button class="btn btn-emerald btn-sm" data-admin-admit="${esc(ev.id)}">Admit Batch</button>`
                          : ''
                      }
                    </div>
                  </td>
                  <td>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      <button class="btn btn-secondary btn-sm" data-admin-edit="${esc(ev.id)}">Edit</button>
                      ${
                        ev.status !== 'approved' && ev.status !== 'cancelled'
                          ? `<button class="btn btn-emerald btn-sm" data-admin-status="${esc(ev.id)}" data-status="approved">Approve</button>`
                          : ''
                      }
                      ${
                        ev.status === 'approved'
                          ? `<button class="btn btn-secondary btn-sm" data-admin-status="${esc(ev.id)}" data-status="suspended">Suspend</button>`
                          : ''
                      }
                      ${
                        ev.status !== 'cancelled'
                          ? `<button class="btn btn-secondary btn-sm" data-admin-cancel-event="${esc(ev.id)}">Force Cancel</button>`
                          : ''
                      }
                      <button class="btn btn-danger btn-sm" data-admin-delete="${esc(ev.id)}" data-title="${esc(ev.title)}">Delete</button>
                    </div>
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <h3>Global Admin Terms &amp; Platform Guardrails</h3>
        <form id="admin-settings-form" class="form-grid">
          <label class="field">
            <span>Global Resale Cap (% of Face Value)</span>
            <input class="input" name="globalResaleCapPct" type="number" min="100" max="200" value="${settings.globalResaleCapPct}" />
          </label>
          <label class="field">
            <span>Platform Resale Fee (%)</span>
            <input class="input" name="resaleFeePct" type="number" min="0" max="25" value="${settings.resaleFeePct}" />
          </label>
          <label class="field">
            <span>Global Minimum Refund Floor (%)</span>
            <input class="input" name="adminMinRefundPct" type="number" min="0" max="100" value="${settings.adminMinRefundPct}" />
          </label>
          <label class="field" style="justify-content:center;">
            <span style="display:flex;align-items:center;gap:8px;color:var(--text);font-size:13px;">
              <input type="checkbox" name="cancellationsFrozen" ${settings.cancellationsFrozen ? 'checked' : ''} /> Freeze All Cancellations Globally
            </span>
          </label>
          <div class="field full">
            <button class="btn btn-primary" type="submit">Save Global Policy</button>
          </div>
        </form>
      </div>

      <div class="panel">
        <h3>Platform Audit Trail</h3>
        <div class="table-wrap" style="max-height:320px;overflow-y:auto;">
          <table>
            <thead><tr><th>Actor</th><th>Action</th><th>Target</th><th>Time</th></tr></thead>
            <tbody>
              ${auditLogs
                .map(
                  (a) => `<tr>
                    <td>${esc(a.actor_name || a.actor_id || 'System')} <span class="badge">${esc(a.actor_role)}</span></td>
                    <td><code style="font-family:var(--mono);font-size:11px;">${esc(a.action)}</code></td>
                    <td style="font-size:12px;">${esc(a.target_type)}:${esc(a.target_id)}</td>
                    <td style="font-size:11px;color:var(--text-muted);">${esc(fmtDate(a.created_at))}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  root.querySelector('#btn-admin-add-event').addEventListener('click', () => {
    openEventEditorModal({ scope: 'admin' }, ctx);
  });

  root.querySelectorAll('[data-admin-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ev = events.find((e) => e.id === btn.dataset.adminEdit);
      if (ev) openEventEditorModal({ scope: 'admin', event: ev }, ctx);
    });
  });

  root.querySelectorAll('[data-admin-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(`Permanently delete "${btn.dataset.title}"? Active ticket holders will be refunded 100%.`)) return;
      try {
        const res = await api(`/api/admin/events/${btn.dataset.adminDelete}`, { method: 'DELETE' });
        ctx.toast(`Event deleted${res.refundedCount ? ` (${res.refundedCount} active ticket(s) refunded)` : ''}.`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-admin-admit]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/events/${btn.dataset.adminAdmit}/queue/admit`, {
          method: 'POST',
          body: { count: 2 },
        });
        ctx.toast(`Admitted ${res.admittedCount} attendee(s) from queue!`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelector('#admin-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/admin/settings', {
        method: 'PATCH',
        body: {
          globalResaleCapPct: Number(fd.get('globalResaleCapPct')),
          resaleFeePct: Number(fd.get('resaleFeePct')),
          adminMinRefundPct: Number(fd.get('adminMinRefundPct')),
          cancellationsFrozen: fd.get('cancellationsFrozen') === 'on',
        },
      });
      ctx.toast('Global admin policy updated!');
      await ctx.refreshAll();
    } catch (err) {
      ctx.toast(err.message, 'error');
    }
  });

  root.querySelectorAll('[data-admin-override]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      try {
        await api(`/api/admin/events/${sel.dataset.adminOverride}`, {
          method: 'PATCH',
          body: { adminPolicyOverride: sel.value },
        });
        ctx.toast('Admin cancellation override applied.');
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-admin-queue]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/admin/events/${btn.dataset.adminQueue}`, {
          method: 'PATCH',
          body: { queueEnabled: btn.dataset.next === 'true' },
        });
        ctx.toast('Queue enforcement updated.');
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-admin-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/admin/events/${btn.dataset.adminStatus}`, {
          method: 'PATCH',
          body: { status: btn.dataset.status },
        });
        ctx.toast(`Event status set to ${btn.dataset.status}.`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-admin-cancel-event]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/admin/events/${btn.dataset.adminCancelEvent}`, {
          method: 'PATCH',
          body: { status: 'cancelled' },
        });
        ctx.toast(`Event cancelled; ${res.autoRefundedCount} ticket(s) refunded 100%.`);
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });
}
