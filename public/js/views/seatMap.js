import { esc, fmtInr } from '../api.js';

/**
 * Legacy built-in maps (used by seeded events that predate custom layouts)
 * map seat labels to the cheapest / most expensive tier by position.
 */
export function resolveSeatTier(event, seatLabel) {
  const tiers = event.tiers || [];
  if (tiers.length === 0) return null;

  // Custom layout: the section owns the tier, not the price.
  if (event.seatLayout?.sections?.length) {
    for (const section of event.seatLayout.sections) {
      for (const row of section.rowLabels || []) {
        for (let seat = 1; seat <= section.seatsPerRow; seat += 1) {
          if (`${row}${seat}` === seatLabel) {
            return tiers.find((t) => t.id === section.tierId) || null;
          }
        }
      }
    }
    return null;
  }

  if (tiers.length <= 1) return tiers[0] || null;
  const sorted = [...tiers].sort((a, b) => a.price - b.price);
  const stdTier = sorted[0];
  const vipTier = sorted[sorted.length - 1];

  if (event.seat_layout_type === 'theatre') {
    const row = seatLabel.slice(0, 1).toUpperCase();
    return ['D', 'E', 'F'].includes(row) ? vipTier : stdTier;
  }
  if (event.seat_layout_type === 'stadium') {
    return seatLabel.startsWith('P-') ? vipTier : stdTier;
  }
  return stdTier;
}

export function seatLayoutType(event) {
  return event.seatLayout?.type || event.seat_layout_type || 'none';
}

export function renderSeatMapHtml(event, selectedSeats = []) {
  if (event.seatLayout?.sections?.length) {
    return renderCustomSeatMap(event, event.seatLayout, selectedSeats);
  }
  const layout = event.seat_layout_type;
  if (layout !== 'theatre' && layout !== 'stadium') return '';
  return renderLegacySeatMap(event, layout, selectedSeats);
}

function customLegend(event) {
  const tiers = [...(event.tiers || [])].sort((a, b) => a.price - b.price);
  return `
    <div class="seat-legend">
      <span><i class="seat-dot avail"></i> Available</span>
      <span><i class="seat-dot sel"></i> Selected</span>
      <span><i class="seat-dot taken"></i> Booked</span>
      ${tiers
        .map(
          (t) =>
            `<span><i class="seat-dot tier-dot" style="border-color:${tierColor(event, t)};"></i>${esc(t.name)} · <strong>${fmtInr(t.price)}</strong> (${t.available_qty} left)</span>`
        )
        .join('')}
    </div>
  `;
}

const TIER_COLORS = ['#38bdf8', '#f59e0b', '#a855f7', '#10b981', '#fb7185', '#eab308'];

function tierColor(event, tier) {
  const sorted = [...(event.tiers || [])].sort((a, b) => a.price - b.price);
  return TIER_COLORS[Math.max(0, sorted.findIndex((t) => t.id === tier.id)) % TIER_COLORS.length];
}

function seatButton(event, section, tier, rowLabel, seatNumber, booked, selected) {
  const label = `${rowLabel}${seatNumber}`;
  const isTaken = booked.has(label) || !tier || tier.available_qty <= 0;
  const isSel = selected.has(label);
  const sorted = [...(event.tiers || [])].sort((a, b) => a.price - b.price);
  const isVip = tier && sorted.length > 1 && tier.id === sorted[sorted.length - 1].id;
  return `<button type="button" class="seat-btn custom ${isVip ? 'vip' : ''} ${isSel ? 'selected' : ''}"
    data-seat="${esc(label)}"
    ${isTaken ? 'disabled' : ''}
    title="${esc(`${section.name} · Seat ${label} · ${tier ? `${tier.name} ${fmtInr(tier.price)}` : 'Unavailable'}`)}"
    style="--seat-tier:${tier ? tierColor(event, tier) : '#38bdf8'}"
  >${seatNumber}</button>`;
}

function renderSectionRows(event, section, tier, booked, selected) {
  const rowLabels = section.rowLabels || [];
  return `<div class="seat-rows">
    ${rowLabels
      .map((rowLabel) => {
        const cells = [];
        for (let seat = 1; seat <= section.seatsPerRow; seat += 1) {
          if (section.aisleAfter > 0 && seat === section.aisleAfter + 1) {
            cells.push('<span class="seat-aisle"></span>');
          }
          cells.push(seatButton(event, section, tier, rowLabel, seat, booked, selected));
        }
        return `<div class="seat-row">
          <span class="seat-row-label">${esc(rowLabel)}</span>
          ${cells.join('')}
        </div>`;
      })
      .join('')}
  </div>`;
}

function renderSection(event, section, booked, selected, compact = false) {
  const tier = (event.tiers || []).find((t) => t.id === section.tierId);
  return `<div class="seat-section ${compact ? 'compact' : ''}">
    <div class="seat-section-head">
      <div class="seat-section-title">
        <strong>${esc(section.name)}</strong>
        ${tier ? `<span class="seat-section-tier">${esc(tier.name)}</span>` : ''}
      </div>
      <div class="seat-section-price">
        ${tier ? fmtInr(tier.price) : ''}
        ${tier ? `<small>${tier.available_qty} left</small>` : ''}
      </div>
    </div>
    ${renderSectionRows(event, section, tier, booked, selected)}
  </div>`;
}

function renderCustomSeatMap(event, layout, selectedSeats) {
  const booked = new Set(event.bookedSeats || []);
  const selected = new Set(selectedSeats);
  const kind = layout.type === 'hall' ? 'hall' : layout.type === 'stadium' ? 'stadium' : 'theatre';

  if (kind === 'stadium') {
    const byZone = { north: [], south: [], east: [], west: [], floor: [] };
    (layout.sections || []).forEach((section) => {
      (byZone[section.zone] || byZone.floor).push(section);
    });
    const zoneBlock = (zone) =>
      byZone[zone]
        .map((section) => `<div class="stadium-stand stadium-custom-stand">${renderSection(event, section, booked, selected, true)}</div>`)
        .join('');

    return `
      <div class="seat-map-wrap stadium-map">
        ${customLegend(event)}
        <div class="stadium-custom">
          ${zoneBlock('north')}
          <div class="stadium-custom-mid">
            <div class="stadium-custom-side">${zoneBlock('west')}</div>
            <div class="stadium-pitch">MAIN STAGE / PITCH<br /><span>360° ARENA VIEW</span></div>
            <div class="stadium-custom-side">${zoneBlock('east')}</div>
          </div>
          ${zoneBlock('south')}
          ${byZone.floor.length ? `<div class="stadium-floor">${zoneBlock('floor')}</div>` : ''}
        </div>
      </div>
    `;
  }

  return `
    <div class="seat-map-wrap ${kind === 'hall' ? 'hall-map' : 'theatre-map'}">
      <div class="theatre-screen">${kind === 'hall' ? 'STAGE THIS WAY' : 'STAGE / SCREEN THIS WAY'}</div>
      ${customLegend(event)}
      <div class="custom-sections">
        ${(layout.sections || []).map((section) => renderSection(event, section, booked, selected)).join('')}
      </div>
      <div class="seat-map-footnote">Rows closest to the stage are listed first.</div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Legacy built-in maps                                                */
/* ------------------------------------------------------------------ */

function renderLegacySeatMap(event, layout, selectedSeats) {
  const booked = new Set(event.bookedSeats || []);
  const selected = new Set(selectedSeats);
  const tiers = [...(event.tiers || [])].sort((a, b) => a.price - b.price);
  const stdTier = tiers[0];
  const vipTier = tiers[tiers.length - 1];

  const legend = `
    <div class="seat-legend">
      <span><i class="seat-dot avail"></i> Available</span>
      <span><i class="seat-dot sel"></i> Selected</span>
      <span><i class="seat-dot taken"></i> Booked</span>
      ${stdTier ? `<span>Standard: <strong>${fmtInr(stdTier.price)}</strong></span>` : ''}
      ${vipTier && vipTier.id !== stdTier?.id ? `<span style="color:var(--gold);">VIP / Premium: <strong>${fmtInr(vipTier.price)}</strong></span>` : ''}
    </div>
  `;

  if (layout === 'theatre') {
    const rows = ['A', 'B', 'C', 'D', 'E', 'F'];
    const seatBtn = (label, isVip) => {
      const isTaken = booked.has(label) || event.totalAvailable === 0;
      const isSel = selected.has(label);
      const num = label.slice(1);
      return `<button type="button" class="seat-btn ${isVip ? 'vip' : ''} ${isSel ? 'selected' : ''}" data-seat="${esc(label)}" ${isTaken ? 'disabled' : ''} title="Seat ${esc(label)}">${num}</button>`;
    };

    return `
      <div class="seat-map-wrap">
        <div class="theatre-screen">STAGE / SCREEN THIS WAY</div>
        ${legend}
        <div class="seat-rows">
          ${rows
            .map((r) => {
              const isVip = ['D', 'E', 'F'].includes(r) && vipTier?.id !== stdTier?.id;
              const left = [1, 2, 3, 4, 5].map((n) => seatBtn(`${r}${n}`, isVip)).join('');
              const right = [6, 7, 8, 9, 10].map((n) => seatBtn(`${r}${n}`, isVip)).join('');
              return `
                <div class="seat-row">
                  <span class="seat-row-label">${r}</span>
                  ${left}
                  <span class="seat-aisle"></span>
                  ${right}
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  const renderStandSeats = (prefix, count, isVip) =>
    Array.from({ length: count }, (_, idx) => {
      const label = `${prefix}-${String(idx + 1).padStart(2, '0')}`;
      const isTaken = booked.has(label) || event.totalAvailable === 0;
      const isSel = selected.has(label);
      return `<button type="button" class="seat-btn ${isVip ? 'vip' : ''} ${isSel ? 'selected' : ''}" data-seat="${esc(label)}" ${isTaken ? 'disabled' : ''} title="${esc(label)}">${idx + 1}</button>`;
    }).join('');

  return `
    <div class="seat-map-wrap">
      ${legend}
      <div style="display:flex;flex-direction:column;gap:10px;">
        <div class="stadium-stand">
          <div class="stadium-stand-title">NORTH STAND · ${esc(stdTier?.name || 'Standard')} (${fmtInr(stdTier?.price || 0)})</div>
          <div class="stadium-seat-wrap">${renderStandSeats('N', 10, false)}</div>
        </div>

        <div class="stadium-grid">
          <div class="stadium-stand">
            <div class="stadium-stand-title">WEST WING</div>
            <div class="stadium-seat-wrap">${renderStandSeats('W', 6, false)}</div>
          </div>

          <div class="stadium-pitch">
            <div>
              <div>MAIN STAGE / PITCH</div>
              <div style="font-size:10px;opacity:0.75;margin-top:2px;">360° ARENA VIEW</div>
            </div>
          </div>

          <div class="stadium-stand">
            <div class="stadium-stand-title">EAST WING</div>
            <div class="stadium-seat-wrap">${renderStandSeats('E', 6, false)}</div>
          </div>
        </div>

        <div class="stadium-stand" style="border-color:rgba(245,158,11,0.35);">
          <div class="stadium-stand-title" style="color:var(--gold);">PAVILION VIP · ${esc(vipTier?.name || 'VIP')} (${fmtInr(vipTier?.price || 0)})</div>
          <div class="stadium-seat-wrap">${renderStandSeats('P', 10, vipTier?.id !== stdTier?.id)}</div>
        </div>
      </div>
    </div>
  `;
}
