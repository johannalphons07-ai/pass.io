import { api, esc, fmtDate, fmtInr } from '../api.js';
import { posterStyle } from '../posters.js';
import { renderQrSvg } from '../qrcode.js';

export function renderTicketsView(root, state, ctx) {
  const { tickets, user } = state;

  if (!user) {
    root.innerHTML = `
      <div class="empty-state">
        <h2>Your Ticket Wallet</h2>
        <p>Sign in to view your 30-second rotating QR passes, sell on Verified Resale, or cancel tickets.</p>
        <button class="btn btn-primary" id="tickets-signin-btn">Sign In / Register</button>
      </div>
    `;
    root.querySelector('#tickets-signin-btn')?.addEventListener('click', () => ctx.openAuth());
    return;
  }

  root.innerHTML = `
    <div class="section-header">
      <div>
        <h1>My Tickets</h1>
        <div class="section-sub">Dynamic QR passes refresh cryptographically every 30 seconds to block screenshots and expire automatically after the event.</div>
      </div>
      <a href="#discover" class="btn btn-secondary">Browse Events</a>
    </div>

    ${
      tickets.length === 0
        ? `<div class="empty-state">You have no tickets yet. Book an event or grab a Verified Resale pass.</div>`
        : `<div class="tickets-grid">
            ${tickets.map((t) => renderTicketCard(t)).join('')}
          </div>`
    }
  `;

  root.querySelectorAll('[data-copy-qr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyQr);
        ctx.toast('Live QR token copied — test it in Host Gate Verifier!');
      } catch {
        ctx.toast('Select & copy the token string manually.', 'error');
      }
    });
  });

  root.querySelectorAll('[data-cancel-ticket]').forEach((btn) => {
    btn.addEventListener('click', () => openCancelModal(btn.dataset.cancelTicket, state, ctx));
  });

  root.querySelectorAll('[data-resale-ticket]').forEach((btn) => {
    btn.addEventListener('click', () => openResaleModal(btn.dataset.resaleTicket, state, ctx));
  });

  root.querySelectorAll('[data-delist-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/resale/${btn.dataset.delistId}/cancel`, { method: 'POST' });
        ctx.toast('Ticket delisted from Verified Resale and reactivated.');
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });
}

function renderTicketCard(t) {
  const badgeMap = {
    ACTIVE: ['badge-active', 'ACTIVE · LIVE QR'],
    RESALE_LISTED: ['badge-live', 'LISTED FOR RESALE'],
    CHECKED_IN: ['badge-sky', 'CHECKED IN'],
    CANCELLED: ['badge-danger', 'CANCELLED'],
    EXPIRED: ['badge-muted', 'EXPIRED'],
  };
  const [badgeClass, badgeLabel] = badgeMap[t.status] || ['badge-muted', t.status];

  let qrHtml = '';
  if (t.status === 'ACTIVE' && t.qr?.active && t.qr?.payload) {
    const pct = Math.max(0, Math.min(100, Math.round((t.qr.secondsRemaining / 30) * 100)));
    qrHtml = `
      <div class="qr-frame">${renderQrSvg(t.qr.payload, { sizePx: 184 })}</div>
      <div class="qr-timer-wrap">
        <div class="qr-timer-row">
          <span>Slot #${t.qr.slot} · v${t.transfer_version}</span>
          <span data-qr-countdown="${esc(t.id)}" data-slot-end="${t.qr.slotEndMs}">${t.qr.secondsRemaining}s left</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" data-qr-bar="${esc(t.id)}" style="width:${pct}%"></div>
        </div>
      </div>
      <div class="qr-payload-box">
        <span>${esc(t.qr.payload)}</span>
        <button class="btn btn-secondary btn-sm" type="button" data-copy-qr="${esc(t.qr.payload)}">Copy</button>
      </div>
    `;
  } else {
    const reason =
      t.status === 'EXPIRED'
        ? 'Event has ended — this pass is expired.'
        : t.status === 'RESALE_LISTED'
        ? `Locked while listed on Verified Resale at ${fmtInr(t.resale_asking_price)}.`
        : t.status === 'CANCELLED'
        ? `Cancelled · Refunded ${fmtInr(t.refund_amount)}.`
        : t.status === 'CHECKED_IN'
        ? `Admitted at ${fmtDate(t.checked_in_at)}.`
        : 'Pass inactive.';

    qrHtml = `
      <div class="qr-frame inactive">${renderQrSvg(`INACTIVE:${t.id}:${t.status}`, { sizePx: 150 })}</div>
      <div class="notice" style="width:100%;text-align:center;">${esc(reason)}</div>
    `;
  }

  return `
    <article class="ticket-pass">
      <div class="ticket-top" style="${posterStyle(t.poster_theme)}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
          <span class="badge ${badgeClass}">${badgeLabel}</span>
          <div style="display:flex;gap:6px;">
            ${t.seat_label ? `<span class="badge badge-sky">Seat ${esc(t.seat_label)}</span>` : ''}
            <span class="badge">${esc(t.tier_name)}</span>
          </div>
        </div>
        <h3 style="margin:0 0 4px;">${esc(t.event_title)}</h3>
        <div style="font-size:12px;color:#d1d5db;">${esc(fmtDate(t.start_time))} · ${esc(t.venue)}</div>
        <div style="font-size:12px;color:#9ca3af;margin-top:4px;">Ticket ID: <code style="font-family:var(--mono);">${esc(t.id)}</code> · Paid ${fmtInr(t.purchase_price)}</div>
      </div>

      <div class="ticket-qr-zone">${qrHtml}</div>

      <div class="ticket-actions">
        <div style="font-size:12px;color:var(--text-muted);">
          ${t.cancelEval.eligible ? `Refundable: ${t.cancelEval.refundPct}% (${fmtInr(t.cancelEval.refundAmount)})` : esc(t.cancelEval.appliedRule)}
        </div>
        <div style="display:flex;gap:8px;">
          ${
            t.status === 'ACTIVE' && t.resaleBounds.allowed
              ? `<button class="btn btn-secondary btn-sm" data-resale-ticket="${esc(t.id)}">Sell on Resale</button>`
              : ''
          }
          ${
            t.status === 'RESALE_LISTED' && t.resale_listing_id
              ? `<button class="btn btn-secondary btn-sm" data-delist-id="${esc(t.resale_listing_id)}">Delist</button>`
              : ''
          }
          ${
            t.status === 'ACTIVE'
              ? `<button class="btn btn-danger btn-sm" data-cancel-ticket="${esc(t.id)}" ${t.cancelEval.eligible ? '' : 'title="Check terms"'}>Cancel</button>`
              : ''
          }
        </div>
      </div>
    </article>
  `;
}

async function openCancelModal(ticketId, state, ctx) {
  const ticket = state.tickets.find((t) => t.id === ticketId);
  if (!ticket) return;

  let evalRes;
  try {
    const res = await api(`/api/tickets/${ticketId}/cancel-preview`);
    evalRes = res.evaluation;
  } catch (err) {
    ctx.toast(err.message, 'error');
    return;
  }

  const modalRoot = document.getElementById('modal-root');
  const close = () => (modalRoot.innerHTML = '');

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="cancel-backdrop">
      <div class="modal" style="max-width:480px;">
        <div class="modal-header">
          <div>
            <h2 style="margin:0 0 4px;">Cancel Ticket</h2>
            <div style="font-size:13px;color:var(--text-muted);">${esc(ticket.event_title)} · ${esc(ticket.tier_name)}</div>
          </div>
          <button class="close-btn" id="close-cancel">×</button>
        </div>

        <div class="notice ${evalRes.eligible ? 'warn' : 'error'}" style="margin-bottom:16px;">
          <strong>${esc(evalRes.appliedRule)}</strong>
          <div style="margin-top:4px;">${esc(evalRes.reason)}</div>
        </div>

        <div class="queue-stats" style="grid-template-columns:1fr 1fr;margin-bottom:18px;">
          <div class="stat-mini"><small>Paid Amount</small><strong>${fmtInr(ticket.purchase_price)}</strong></div>
          <div class="stat-mini"><small>Refund (${evalRes.refundPct}%)</small><strong>${fmtInr(evalRes.refundAmount)}</strong></div>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button class="btn btn-secondary" id="btn-cancel-abort">Keep Pass</button>
          ${
            evalRes.eligible
              ? `<button class="btn btn-danger" id="btn-cancel-confirm">Confirm Cancellation &amp; Refund</button>`
              : ''
          }
        </div>
      </div>
    </div>
  `;

  modalRoot.querySelector('#close-cancel').onclick = close;
  modalRoot.querySelector('#btn-cancel-abort').onclick = close;
  modalRoot.querySelector('#cancel-backdrop').onclick = (e) => {
    if (e.target.id === 'cancel-backdrop') close();
  };

  const confirmBtn = modalRoot.querySelector('#btn-cancel-confirm');
  if (confirmBtn) {
    confirmBtn.onclick = async () => {
      confirmBtn.disabled = true;
      try {
        const res = await api(`/api/tickets/${ticketId}/cancel`, { method: 'POST' });
        close();
        ctx.toast(
          `Cancelled! ${fmtInr(res.evaluation.refundAmount)} refunded.${res.promotedStandby ? ' Standby waitlist user promoted!' : ''}`
        );
        await ctx.refreshAll();
      } catch (err) {
        confirmBtn.disabled = false;
        ctx.toast(err.message, 'error');
      }
    };
  }
}

function openResaleModal(ticketId, state, ctx) {
  const ticket = state.tickets.find((t) => t.id === ticketId);
  if (!ticket) return;

  const { minPrice, maxPrice, effectiveCapPct, feePct } = ticket.resaleBounds;
  let price = Math.min(maxPrice, ticket.purchase_price);

  const modalRoot = document.getElementById('modal-root');
  const close = () => (modalRoot.innerHTML = '');

  const draw = () => {
    const fee = Math.round((price * feePct) / 100);
    const payout = Math.max(0, price - fee);

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="resale-backdrop">
        <div class="modal" style="max-width:480px;">
          <div class="modal-header">
            <div>
              <h2 style="margin:0 0 4px;">List on Verified Resale</h2>
              <div style="font-size:13px;color:var(--text-muted);">${esc(ticket.event_title)} · ${esc(ticket.tier_name)}</div>
            </div>
            <button class="close-btn" id="close-resale">×</button>
          </div>

          <div class="notice" style="margin-bottom:14px;">
            <strong>Anti-Scalping Price Cap:</strong> Organizer/Admin rules cap resale at <strong>${effectiveCapPct}%</strong> of face value (${fmtInr(minPrice)} – ${fmtInr(maxPrice)}).
            Once sold, your QR secret rotates and ownership transfers automatically.
          </div>

          <label class="field" style="margin-bottom:14px;">
            <span>Asking Price (₹)</span>
            <input class="input" id="resale-price-input" type="number" min="${minPrice}" max="${maxPrice}" value="${price}" />
          </label>

          <div class="queue-stats" style="grid-template-columns:1fr 1fr;margin-bottom:16px;">
            <div class="stat-mini"><small>Platform Fee (${feePct}%)</small><strong>${fmtInr(fee)}</strong></div>
            <div class="stat-mini"><small>Your Net Payout</small><strong>${fmtInr(payout)}</strong></div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button class="btn btn-secondary" id="btn-resale-cancel">Cancel</button>
            <button class="btn btn-primary" id="btn-resale-submit">List Verified Pass</button>
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#close-resale').onclick = close;
    modalRoot.querySelector('#btn-resale-cancel').onclick = close;
    modalRoot.querySelector('#resale-backdrop').onclick = (e) => {
      if (e.target.id === 'resale-backdrop') close();
    };

    modalRoot.querySelector('#resale-price-input').addEventListener('input', (e) => {
      price = Number(e.target.value) || minPrice;
      const stats = modalRoot.querySelectorAll('.stat-mini strong');
      const nextFee = Math.round((price * feePct) / 100);
      if (stats[0]) stats[0].textContent = fmtInr(nextFee);
      if (stats[1]) stats[1].textContent = fmtInr(Math.max(0, price - nextFee));
    });

    modalRoot.querySelector('#btn-resale-submit').onclick = async () => {
      try {
        await api(`/api/tickets/${ticketId}/resale`, {
          method: 'POST',
          body: { askingPrice: price },
        });
        close();
        ctx.toast('Listed on Verified Resale Marketplace!');
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    };
  };

  draw();
}
