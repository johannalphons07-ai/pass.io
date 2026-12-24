import { api, esc, fmtDate, fmtInr } from '../api.js';
import { posterDecorSvg, posterStyle } from '../posters.js';
import { openDemoPaymentModal } from './paymentModal.js';

export function renderResaleView(root, state, ctx) {
  const { resaleListings, user } = state;

  root.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Verified Resale Marketplace</h1>
        <div class="section-sub">100% authentic transfers with anti-scalping price caps. Old seller QR secrets are invalidated instantly on purchase.</div>
      </div>
      <span class="badge badge-active">Escrow Protected · Instant QR Re-issue</span>
    </div>

    ${
      resaleListings.length === 0
        ? `<div class="empty-state">No verified resale passes are currently listed.</div>`
        : `<div class="events-grid">
            ${resaleListings
              .map((item) => {
                const markupPct = Math.round(((item.asking_price - item.original_price) / item.original_price) * 100);
                const markupBadge =
                  markupPct <= 0
                    ? `<span class="badge badge-active">${markupPct === 0 ? 'Face Value' : `${markupPct}% vs Face`}</span>`
                    : `<span class="badge badge-live">+${markupPct}% vs Face (Capped)</span>`;
                const isOwn = Boolean(user && item.seller_id === user.id);

                return `
                  <article class="event-card" style="cursor:default;">
                    <div class="event-poster" style="${posterStyle(item.poster_theme)}">
                      ${item.poster_url ? `<img src="${esc(item.poster_url)}" class="poster-img" alt="${esc(item.event_title)}" /><div class="poster-scrim"></div>` : posterDecorSvg(item.poster_theme, item.category)}
                      <div class="poster-top">
                        <span class="badge">${esc(item.tier_name)}${item.seat_label ? ` · Seat ${esc(item.seat_label)}` : ''}</span>
                        ${markupBadge}
                      </div>
                      <div class="poster-bottom">
                        <span class="badge">${esc(item.city)}</span>
                        <span class="badge badge-sky">Verified Seller: ${esc(item.seller_name)}</span>
                      </div>
                    </div>
                    <div class="event-body">
                      <div>
                        <h3 class="event-title">${esc(item.event_title)}</h3>
                        <p class="event-sub">${esc(item.tier_perks || item.event_subtitle)}</p>
                      </div>
                      <div class="event-meta">
                        <span>🗓 ${esc(fmtDate(item.start_time))}</span>
                        <span>📍 ${esc(item.venue)}</span>
                        <span>Original Face Value: ${fmtInr(item.original_price)}</span>
                      </div>
                      <div class="event-footer">
                        <div class="price-tag">
                          ${fmtInr(item.asking_price)}
                          <small>Fresh 30s QR issued on buy</small>
                        </div>
                        ${
                          isOwn
                            ? `<button class="btn btn-secondary btn-sm" data-delist="${esc(item.id)}">Your Listing · Delist</button>`
                            : `<button class="btn btn-primary btn-sm" data-buy-resale="${esc(item.id)}">Buy Now</button>`
                        }
                      </div>
                    </div>
                  </article>
                `;
              })
              .join('')}
          </div>`
    }
  `;

  root.querySelectorAll('[data-buy-resale]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!user) {
        ctx.openAuth();
        return;
      }
      const item = resaleListings.find((r) => r.id === btn.dataset.buyResale);
      if (!item) return;

      openDemoPaymentModal(
        {
          title: item.event_title,
          subtitle: `Verified Resale · ${item.tier_name}`,
          seats: item.seat_label ? [item.seat_label] : [],
          amount: item.asking_price,
          walletBalance: user.wallet_balance,
          onAuthorized: async ({ paymentMethod, paymentRef }) => {
            await api(`/api/resale/${item.id}/buy`, {
              method: 'POST',
              body: { paymentMethod, paymentRef },
            });
            ctx.toast('Verified pass purchased! Fresh 30s rotating QR added to your wallet.');
            await ctx.refreshAll();
            window.location.hash = '#tickets';
          },
        },
        ctx
      );
    });
  });

  root.querySelectorAll('[data-delist]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/resale/${btn.dataset.delist}/cancel`, { method: 'POST' });
        ctx.toast('Listing cancelled and ticket returned to your wallet.');
        await ctx.refreshAll();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });
  });
}
