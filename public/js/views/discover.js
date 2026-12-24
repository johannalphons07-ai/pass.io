import { api, esc, fmtDate, fmtEta, fmtInr } from '../api.js';
import { posterDecorSvg, posterStyle } from '../posters.js';
import { openDemoPaymentModal } from './paymentModal.js';
import { renderSeatMapHtml, resolveSeatTier, seatLayoutType } from './seatMap.js';

export function renderDiscoverView(root, state, ctx) {
  const { events, filters } = state;
  const featuredEvents = events.filter(e => e.featured && !e.isPast && e.status === 'approved');
  const heroEvent = featuredEvents[0] || events.find((e) => e.queue_enabled && !e.isPast && e.totalAvailable > 0) || events[0];

  const categories = ['All', 'Music', 'Comedy', 'Theatre', 'Sports', 'Experiences'];
  const cities = ['All', ...new Set(events.map((e) => e.city))];

  const filtered = events.filter((e) => {
    if (filters.category !== 'All' && e.category !== filters.category) return false;
    if (filters.city !== 'All' && e.city !== filters.city) return false;
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const hit =
        e.title.toLowerCase().includes(q) ||
        e.subtitle.toLowerCase().includes(q) ||
        e.venue.toLowerCase().includes(q) ||
        e.city.toLowerCase().includes(q) ||
        (e.lineup || []).some((a) => a.name.toLowerCase().includes(q));
      if (!hit) return false;
    }
    return true;
  });

  const bannerHtml = featuredEvents.length > 0 ? `
    <section class="banner-carousel" id="banner-carousel">
      <div class="banner-track" id="banner-track">
        ${featuredEvents.map((ev, idx) => `
          <div class="banner-slide ${idx === 0 ? 'active' : ''}" data-index="${idx}" style="${posterStyle(ev.poster_theme)}">
            ${ev.poster_url ? `<img src="${esc(ev.poster_url)}" class="poster-img" alt="${esc(ev.title)}" /><div class="poster-scrim"></div>` : posterDecorSvg(ev.poster_theme, ev.category)}
            <div class="banner-content">
              <div class="banner-kicker">★ FEATURED EXPERIENCE</div>
              <h1>${esc(ev.title)}</h1>
              <p>${esc(ev.subtitle)}</p>
              <div class="banner-meta">
                <span>📍 ${esc(ev.venue)}, ${esc(ev.city)}</span>
                <span>🗓 ${esc(fmtDate(ev.start_time))}</span>
              </div>
              <button class="btn btn-primary" data-open-event="${esc(ev.id)}">
                Get Passes · From ${fmtInr(ev.minPrice)}
              </button>
            </div>
          </div>
        `).join('')}
      </div>
      ${featuredEvents.length > 1 ? `
        <button class="banner-nav prev" id="banner-prev" aria-label="Previous banner">‹</button>
        <button class="banner-nav next" id="banner-next" aria-label="Next banner">›</button>
        <div class="banner-dots" id="banner-dots">
          ${featuredEvents.map((_, idx) => `<button class="banner-dot ${idx === 0 ? 'active' : ''}" data-index="${idx}"></button>`).join('')}
        </div>
      ` : ''}
    </section>
  ` : (heroEvent ? `
    <section class="hero" style="${posterStyle(heroEvent.poster_theme)}">
      ${heroEvent.poster_url ? `<img src="${esc(heroEvent.poster_url)}" class="poster-img" alt="${esc(heroEvent.title)}" /><div class="poster-scrim"></div>` : posterDecorSvg(heroEvent.poster_theme, heroEvent.category)}
      <div class="hero-content">
        <div class="hero-kicker">
          ${heroEvent.queue_enabled ? '⚡ WAITLISTING LIVE DROP' : '★ FEATURED EXPERIENCE'}
        </div>
        <h1>${esc(heroEvent.title)}</h1>
        <p>${esc(heroEvent.description)}</p>
        <div class="hero-meta">
          <span>📍 ${esc(heroEvent.venue)}, ${esc(heroEvent.city)}</span>
          <span>🗓 ${esc(fmtDate(heroEvent.start_time))}</span>
          <span>🛡 ${esc(heroEvent.policyInfo.adminOverride.label !== 'Follow Organizer Terms' ? heroEvent.policyInfo.adminOverride.label : heroEvent.policyInfo.organizer.label)}</span>
        </div>
        <button class="btn btn-primary" data-open-event="${esc(heroEvent.id)}">
          ${heroEvent.queue_enabled ? 'Join Waitlist & Book' : 'Get Passes'} · From ${fmtInr(heroEvent.minPrice)}
        </button>
      </div>
      <div class="hero-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <span style="font-size:12px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.08em;">Live Drop Telemetry</span>
          <span class="badge ${heroEvent.queue_enabled ? 'badge-live' : 'badge-active'}">${heroEvent.queue_enabled ? 'Waitlisting Active' : 'Instant Book'}</span>
        </div>
        <div class="queue-stats">
          <div class="stat-mini"><small>Remaining</small><strong>${heroEvent.totalAvailable}</strong></div>
          <div class="stat-mini"><small>In Waitlist</small><strong>${heroEvent.queueSummary.waitingQueue}</strong></div>
          <div class="stat-mini"><small>Resale Cap</small><strong>${heroEvent.effectiveResaleCap}%</strong></div>
        </div>
        <div style="font-size:12px;color:var(--text-muted);">Every booked ticket issues a <strong>30s cryptographic rotating QR</strong> and supports verified resale.</div>
      </div>
    </section>
  ` : '');

  root.innerHTML = `
    ${bannerHtml}

    <div class="filter-bar">
      <div class="pill-group">
        ${categories.map(cat => `<button class="pill ${filters.category === cat ? 'active' : ''}" data-cat="${esc(cat)}">${esc(cat)}</button>`).join('')}
      </div>
      <div class="search-controls">
        <input class="input" id="discover-search" type="search" placeholder="Search events, stars, venues..." value="${esc(filters.q)}" />
        <select class="select" id="discover-city">
          ${cities.map(c => `<option value="${esc(c)}" ${filters.city === c ? 'selected' : ''}>${c === 'All' ? 'All Cities' : esc(c)}</option>`).join('')}
        </select>
      </div>
    </div>

    ${
      filtered.length === 0
        ? `<div class="empty-state">No events match your current filters.</div>`
        : `<div class="events-grid">
            ${filtered.map((ev) => {
              const statusBadge = ev.isPast
                ? `<span class="badge badge-muted">Ended</span>`
                : ev.totalAvailable === 0
                ? `<span class="badge badge-danger">Sold Out · Standby</span>`
                : ev.queue_enabled
                ? `<span class="badge badge-live">Waitlisting (${ev.queueSummary.waitingQueue} waiting)</span>`
                : `<span class="badge badge-active">Instant Book</span>`;

              const evLayout = seatLayoutType(ev);
              const seatBadge = evLayout === 'theatre'
                ? `<span class="badge badge-sky">🎭 Theatre Seat Map</span>`
                : evLayout === 'hall'
                ? `<span class="badge badge-sky">🏛 Hall Seat Map</span>`
                : evLayout === 'stadium'
                ? `<span class="badge badge-sky">🏟 Stadium Map</span>`
                : '';

              const adminBadge = ev.admin_policy_override !== 'none'
                ? `<span class="badge badge-violet">Admin Override</span>`
                : '';
              const featuredBadge = ev.featured
                ? `<span class="badge badge-gold">★ Featured</span>`
                : '';

              return `<article class="event-card" data-open-event="${esc(ev.id)}">
                <div class="event-poster" style="${posterStyle(ev.poster_theme)}">
                  ${ev.poster_url ? `<img src="${esc(ev.poster_url)}" class="poster-img" alt="${esc(ev.title)}" /><div class="poster-scrim"></div>` : posterDecorSvg(ev.poster_theme, ev.category)}
                  <div class="poster-top">
                    <span class="badge">${esc(ev.category)}</span>
                    ${statusBadge}
                  </div>
                  <div class="poster-bottom">
                    <span class="badge">${esc(ev.city)}</span>
                    ${adminBadge || seatBadge || featuredBadge}
                  </div>
                </div>
                <div class="event-body">
                  <div>
                    <h3 class="event-title">${esc(ev.title)}</h3>
                    <p class="event-sub">${esc(ev.subtitle)}</p>
                  </div>
                  <div class="event-meta">
                    <span>🗓 ${esc(fmtDate(ev.start_time))}</span>
                    <span>📍 ${esc(ev.venue)}</span>
                    ${ev.lineup?.length ? `<span>★ ${esc(ev.lineup.map((a) => a.name).join(', '))}</span>` : ''}
                    <span>
                      ${ev.resaleCount > 0 ? `🎟 ${ev.resaleCount} Verified Resale available · ` : ''}
                      ${esc(ev.policyInfo.organizer.label)}
                    </span>
                  </div>
                  <div class="event-footer">
                    <div class="price-tag">
                      ${ev.minPrice ? fmtInr(ev.minPrice) : 'Free'}
                      <small>${ev.totalAvailable} of ${ev.totalCapacity} passes left</small>
                    </div>
                    <button class="btn btn-secondary btn-sm" type="button">
                      ${ev.isPast ? 'View Summary' : ev.totalAvailable === 0 ? 'Join Standby' : ev.queue_enabled ? 'Join Waitlist' : 'Buy Now'}
                    </button>
                  </div>
                </div>
              </article>`;
            }).join('')}
          </div>`
    }
  `;

  // Banner carousel logic
  if (featuredEvents.length > 1) {
    let currentIndex = 0;
    const track = root.querySelector('#banner-track');
    const dots = root.querySelectorAll('.banner-dot');
    const total = featuredEvents.length;
    let autoSlideTimer = null;

    const goToSlide = (index) => {
      currentIndex = (index + total) % total;
      track.style.transform = `translateX(-${currentIndex * 100}%)`;
      dots.forEach((dot, i) => dot.classList.toggle('active', i === currentIndex));
    };

    const nextSlide = () => goToSlide(currentIndex + 1);
    const prevSlide = () => goToSlide(currentIndex - 1);

    root.querySelector('#banner-next').addEventListener('click', () => { nextSlide(); resetAutoSlide(); });
    root.querySelector('#banner-prev').addEventListener('click', () => { prevSlide(); resetAutoSlide(); });
    dots.forEach(dot => dot.addEventListener('click', () => { goToSlide(Number(dot.dataset.index)); resetAutoSlide(); }));

    const startAutoSlide = () => {
      autoSlideTimer = setInterval(nextSlide, 5000);
    };
    const resetAutoSlide = () => {
      clearInterval(autoSlideTimer);
      startAutoSlide();
    };

    const carousel = root.querySelector('#banner-carousel');
    carousel.addEventListener('mouseenter', () => clearInterval(autoSlideTimer));
    carousel.addEventListener('mouseleave', startAutoSlide);

    startAutoSlide();
  }

  root.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.category = btn.dataset.cat;
      ctx.render();
    });
  });

  const searchInput = root.querySelector('#discover-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.filters.q = e.target.value;
      ctx.render();
      const next = root.querySelector('#discover-search');
      if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
    });
  }

  const citySelect = root.querySelector('#discover-city');
  if (citySelect) {
    citySelect.addEventListener('change', (e) => {
      state.filters.city = e.target.value;
      ctx.render();
    });
  }

  root.querySelectorAll('[data-open-event]').forEach((el) => {
    el.addEventListener('click', () => openEventBookingModal(el.dataset.openEvent, state, ctx));
  });
}

export async function openEventBookingModal(eventId, state, ctx) {
  let detail;
  try {
    detail = await api(`/api/events/${eventId}`);
  } catch (err) {
    ctx.toast(err.message, 'error');
    return;
  }

  let { event, queueState } = detail;
  let selectedTierId = event.tiers.find((t) => t.available_qty > 0)?.id || event.tiers[0]?.id;
  let quantity = 1;
  let selectedSeats = [];
  let pollTimer = null;

  const modalRoot = document.getElementById('modal-root');

  const cleanup = () => {
    if (pollTimer) clearInterval(pollTimer);
    modalRoot.innerHTML = '';
    ctx.activeQueueModalClose = null;
  };
  ctx.activeQueueModalClose = cleanup;

  const refreshQueue = async () => {
    try {
      const res = await api(`/api/events/${event.id}`);
      event = res.event;
      queueState = res.queueState;
      drawModal();
    } catch {
      // ignore transient refresh error
    }
  };

  pollTimer = setInterval(() => {
    if (queueState.inQueue && (queueState.status === 'WAITING' || queueState.status === 'ADMITTED')) {
      refreshQueue();
    }
  }, 2500);

  const drawModal = () => {
    const needsWaitlist = event.queue_enabled || event.totalAvailable === 0;
    const canBookNow =
      !event.isPast &&
      event.totalAvailable > 0 &&
      (!event.queue_enabled || (queueState.inQueue && queueState.status === 'ADMITTED'));

    const hasSeatMap =
      Boolean(event.seatLayout?.sections?.length) || ['theatre', 'stadium'].includes(event.seat_layout_type);
    const layoutKind = seatLayoutType(event);

    const activePolicySummary =
      event.admin_policy_override !== 'none'
        ? `<div class="notice warn" style="margin-bottom:14px;">
             <strong>Admin Policy Override Active:</strong> ${esc(event.policyInfo.adminOverride.label)} — ${esc(event.policyInfo.adminOverride.summary)}
             <div style="font-size:11px;opacity:0.8;margin-top:3px;">Organizer baseline: ${esc(event.policyInfo.organizer.summary)}</div>
           </div>`
        : `<div class="notice" style="margin-bottom:14px;">
             <strong>Cancellation Terms (${esc(event.policyInfo.organizer.label)}):</strong> ${esc(event.policyInfo.organizer.summary)}
             <div style="font-size:11px;color:var(--text-muted);margin-top:3px;">
               Verified Resale: ${event.resale_enabled ? `Enabled (capped at ${event.effectiveResaleCap}% of face value)` : 'Disabled by organizer'}
             </div>
           </div>`;

    let queueBlock = '';
    if (!event.isPast && needsWaitlist) {
      if (!queueState.inQueue) {
        queueBlock = `
          <div class="queue-box">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <div>
                <strong>${event.totalAvailable === 0 ? 'Sold Out — Standby Waitlist Open' : 'High-Demand Waitlisting Active'}</strong>
                <div style="font-size:13px;color:var(--text-muted);margin-top:3px;">
                  ${
                    event.totalAvailable === 0
                      ? 'Join the FIFO standby waitlist. If a ticket is cancelled, the next person is automatically promoted.'
                      : 'Enter the fair FIFO waitlist with a deterministic position number and live ETA.'
                  }
                </div>
              </div>
              <button class="btn btn-primary" id="btn-join-queue">
                ${event.totalAvailable === 0 ? 'Join Standby Waitlist' : 'Join Waitlist'}
              </button>
            </div>
            <div class="queue-stats">
              <div class="stat-mini"><small>In Waitlist</small><strong>${queueState.waitingQueue}</strong></div>
              <div class="stat-mini"><small>Standby</small><strong>${queueState.waitingStandby}</strong></div>
              <div class="stat-mini"><small>Batch Speed</small><strong>${event.queue_batch_size} / ${event.queue_tick_seconds}s</strong></div>
            </div>
          </div>
        `;
      } else if (queueState.status === 'WAITING') {
        queueBlock = `
          <div class="queue-box">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
              <strong>${queueState.mode === 'standby' ? 'On Standby Waitlist' : 'Waitlisting (Live Position)'}</strong>
              <button class="btn btn-secondary btn-sm" id="btn-leave-queue">Leave Waitlist</button>
            </div>
            <div class="queue-stats">
              <div class="stat-mini"><small>Your Position</small><strong>#${queueState.position}</strong></div>
              <div class="stat-mini"><small>People Ahead</small><strong>${queueState.aheadCount}</strong></div>
              <div class="stat-mini"><small>Estimated Wait</small><strong>${fmtEta(queueState.etaSeconds)}</strong></div>
            </div>
            <div style="font-size:12px;color:var(--text-muted);">
              Do not refresh — your turn unlocks a 5-minute checkout reservation automatically via live waitlist ticks.
            </div>
          </div>
        `;
      } else if (queueState.status === 'ADMITTED') {
        const minLeft = Math.floor((queueState.secondsToCheckout || 0) / 60);
        const secLeft = (queueState.secondsToCheckout || 0) % 60;
        queueBlock = `
          <div class="notice success" style="margin-bottom:16px;">
            <strong>You're In! Checkout Unlocked</strong>
            <div>Reservation token <code style="font-family:var(--mono);">${esc(queueState.reservationToken)}</code> active for ${minLeft}m ${secLeft}s. Select your seats/tier below.</div>
          </div>
        `;
      }
    }

    const selectedTier = event.tiers.find((t) => t.id === selectedTierId);
    const effectiveQty = hasSeatMap ? selectedSeats.length : quantity;
    const totalPayable = selectedTier ? selectedTier.price * effectiveQty : 0;

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="event-modal-backdrop">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-header">
            <div>
              <span class="badge">${esc(event.category)} · ${esc(event.city)}</span>
              <h2 style="margin:8px 0 4px;">${esc(event.title)}</h2>
              <div style="font-size:13px;color:var(--text-muted);">
                ${esc(fmtDate(event.start_time))} · ${esc(event.venue)} · Hosted by ${esc(event.host_name)}
              </div>
              ${event.venue_address ? `<div style="font-size:12px;color:var(--text-dim);margin-top:3px;">📍 ${esc(event.venue_address)}</div>` : ''}
            </div>
            <button class="close-btn" id="close-event-modal" aria-label="Close">×</button>
          </div>

          ${
            event.poster_url
              ? `<div class="modal-banner">
                  <img src="${esc(event.poster_url)}" class="poster-img" alt="${esc(event.title)}" />
                  <div class="poster-scrim"></div>
                </div>`
              : ''
          }

          <div class="event-meta-pills">
            <span class="badge">🌐 ${esc(event.language || 'English / Hindi')}</span>
            <span class="badge">🔞 ${esc(event.age_limit || '16+ yrs')}</span>
            <span class="badge">⏱ ${esc(event.duration_text || '3 hrs')}</span>
            ${hasSeatMap ? `<span class="badge badge-sky">${layoutKind === 'hall' ? '🏛 Hall Seating' : layoutKind === 'stadium' ? '🏟 Stadium Seating' : '🎭 Theatre Seating'}</span>` : ''}
          </div>

          ${
            event.lineup?.length
              ? `<h3 style="margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-muted);">Stars &amp; Line-up</h3>
                 <div class="lineup-grid">
                   ${event.lineup
                     .map(
                       (a) => `<div class="artist-chip">
                         <div class="artist-avatar">${esc(a.name.slice(0, 1).toUpperCase())}</div>
                         <div>
                           <strong>${esc(a.name)}</strong>
                           <small>${esc(a.role || 'Performer')}</small>
                         </div>
                       </div>`
                     )
                     .join('')}
                 </div>`
              : ''
          }

          <p style="font-size:13px;color:var(--text-muted);margin:0 0 14px;line-height:1.5;">${esc(event.description)}</p>

          ${activePolicySummary}
          ${queueBlock}

          <h3 style="margin:0 0 10px;font-size:14px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-muted);">
            ${hasSeatMap ? 'Select Your Seats' : 'Select Ticket Tier'}
          </h3>

          ${event.tiers
            .map((t) => {
              const isSel = t.id === selectedTierId;
              return `<div class="tier-row ${isSel ? 'selected' : ''}" data-select-tier="${esc(t.id)}" style="cursor:pointer;">
                <div>
                  <strong>${esc(t.name)}</strong>
                  <div style="font-size:12px;color:var(--text-muted);">${esc(t.perks)}</div>
                  <div style="font-size:11px;color:var(--text-dim);margin-top:2px;">${t.available_qty} / ${t.total_qty} available</div>
                </div>
                <div style="text-align:right;">
                  <strong>${fmtInr(t.price)}</strong>
                </div>
              </div>`;
            })
            .join('')}

          ${hasSeatMap ? renderSeatMapHtml(event, selectedSeats) : ''}

          ${
            canBookNow && selectedTier && selectedTier.available_qty > 0
              ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border);flex-wrap:wrap;">
                  ${
                    hasSeatMap
                      ? `<div style="font-size:13px;">
                           ${
                             selectedSeats.length
                               ? `Seats: <strong style="color:var(--emerald);">${esc(selectedSeats.join(', '))}</strong> · Total: <strong style="font-size:16px;">${fmtInr(totalPayable)}</strong>`
                               : `<span style="color:var(--text-muted);">Tap seats on the ${layoutKind} map above to select.</span>`
                           }
                         </div>`
                      : `<div style="display:flex;align-items:center;gap:10px;">
                           <label style="font-size:13px;color:var(--text-muted);">Qty</label>
                           <select class="select" id="book-qty">
                             ${[1, 2, 3, 4]
                               .filter((n) => n <= selectedTier.available_qty)
                               .map((n) => `<option value="${n}" ${quantity === n ? 'selected' : ''}>${n}</option>`)
                               .join('')}
                           </select>
                           <strong style="font-size:16px;">Total: ${fmtInr(totalPayable)}</strong>
                         </div>`
                  }
                  <button class="btn btn-primary" id="btn-confirm-book" ${hasSeatMap && selectedSeats.length === 0 ? 'disabled' : ''}>Buy Now</button>
                </div>`
              : event.isPast
              ? `<div class="notice" style="margin-top:14px;">This event has ended.</div>`
              : ''
          }
        </div>
      </div>
    `;

    modalRoot.querySelector('#close-event-modal').addEventListener('click', cleanup);
    modalRoot.querySelector('#event-modal-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'event-modal-backdrop') cleanup();
    });

    modalRoot.querySelectorAll('[data-select-tier]').forEach((row) => {
      row.addEventListener('click', () => {
        selectedTierId = row.dataset.selectTier;
        if (hasSeatMap) selectedSeats = [];
        drawModal();
      });
    });

    modalRoot.querySelectorAll('[data-seat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const label = btn.dataset.seat;
        const seatTier = resolveSeatTier(event, label);
        if (seatTier && seatTier.id !== selectedTierId) {
          selectedTierId = seatTier.id;
          selectedSeats = [label];
        } else if (selectedSeats.includes(label)) {
          selectedSeats = selectedSeats.filter((s) => s !== label);
        } else {
          if (selectedSeats.length >= 6) {
            ctx.toast('Maximum 6 seats per booking.', 'error');
            return;
          }
          selectedSeats = [...selectedSeats, label];
        }
        drawModal();
      });
    });

    const qtySel = modalRoot.querySelector('#book-qty');
    if (qtySel) {
      qtySel.addEventListener('change', (e) => {
        quantity = Number(e.target.value);
        drawModal();
      });
    }

    const joinBtn = modalRoot.querySelector('#btn-join-queue');
    if (joinBtn) {
      joinBtn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/events/${event.id}/queue/join`, { method: 'POST' });
          queueState = res.queueState;
          ctx.toast('Joined Waitlist!');
          drawModal();
        } catch (err) {
          if (err.status === 401) {
            cleanup();
            ctx.openAuth();
            return;
          }
          ctx.toast(err.message, 'error');
        }
      });
    }

    const leaveBtn = modalRoot.querySelector('#btn-leave-queue');
    if (leaveBtn) {
      leaveBtn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/events/${event.id}/queue/leave`, { method: 'POST' });
          queueState = res.queueState;
          ctx.toast('Left waitlist');
          drawModal();
        } catch (err) {
          if (err.status === 401) {
            cleanup();
            ctx.openAuth();
            return;
          }
          ctx.toast(err.message, 'error');
        }
      });
    }

    const bookBtn = modalRoot.querySelector('#btn-confirm-book');
    if (bookBtn) {
      bookBtn.addEventListener('click', () => {
        if (!state.user) {
          cleanup();
          ctx.openAuth();
          return;
        }
        if (pollTimer) clearInterval(pollTimer);
        openDemoPaymentModal(
          {
            title: event.title,
            subtitle: selectedTier.name,
            seats: selectedSeats,
            amount: totalPayable,
            walletBalance: state.user.wallet_balance,
            onAuthorized: async ({ paymentMethod, paymentRef }) => {
              const res = await api('/api/bookings', {
                method: 'POST',
                body: {
                  eventId: event.id,
                  tierId: selectedTierId,
                  quantity: effectiveQty,
                  seatLabels: hasSeatMap ? selectedSeats : undefined,
                  reservationToken: queueState.reservationToken || undefined,
                  paymentMethod,
                  paymentRef,
                },
              });
              ctx.toast(`Booked ${res.tickets.length} pass(es)! Rotating 30s QR issued.`);
              ctx.activeQueueModalClose = null;
              await ctx.refreshAll();
              window.location.hash = '#tickets';
            },
            onCancel: () => {
              openEventBookingModal(event.id, state, ctx);
            },
          },
          ctx
        );
      });
    }
  };

  drawModal();
}
