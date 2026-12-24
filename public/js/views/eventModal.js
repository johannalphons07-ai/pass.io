import { api, esc } from '../api.js';
import { renderSeatMapHtml } from './seatMap.js';

function toLocalInputValue(iso) {
  const d = iso ? new Date(iso) : new Date(Date.now() + 72 * 3_600_000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const LAYOUT_LABELS = {
  none: 'General Admission (no seats)',
  theatre: 'Theatre / Auditorium',
  hall: 'Hall / Flat Floor',
  stadium: 'Stadium / Arena',
};

const ZONES = ['floor', 'north', 'south', 'east', 'west'];

/**
 * Open a Create or Edit Event modal for Host Studio or Admin Console.
 */
export function openEventEditorModal({ scope = 'host', event = null }, ctx) {
  const isEdit = Boolean(event);
  const modalRoot = document.getElementById('modal-root');
  const close = () => {
    modalRoot.innerHTML = '';
  };

  const defaultStart = toLocalInputValue(event?.start_time);
  let posterUrl = event?.poster_url || '';
  let lineup = Array.isArray(event?.lineup) && event.lineup.length > 0
    ? event.lineup.map((a) => ({ name: a.name || '', role: a.role || '' }))
    : [{ name: '', role: 'Headliner' }];

  let tiers = isEdit
    ? event.tiers.map((t) => ({
        key: t.id,
        id: t.id,
        name: t.name,
        price: t.price,
        qty: t.total_qty,
        sold: t.total_qty - t.available_qty,
        perks: t.perks || '',
      }))
    : [{ key: 't1', name: 'General Entry', price: 1999, qty: 100, perks: 'Standard venue admission' }];
  let nextTierNumber = tiers.length + 1;

  const customJson = event?.seatLayout?.sections?.length > 0 ? event.seatLayout : null;
  let layoutType = customJson?.type || (event && event.seat_layout_type !== 'none' ? event.seat_layout_type : 'none');
  const legacyLayout = Boolean(
    isEdit && !customJson && event?.seat_layout_type && event.seat_layout_type !== 'none'
  );
  let customLayout = Boolean(customJson);
  let layoutDirty = Boolean(customJson);
  let layoutSections = customJson
    ? customJson.sections.map((s) => ({
        ...s,
        // Stored JSON uses tierId; the editor selects tiers by key.
        tierKey: s.tierKey || s.tierId,
        rowLabels: [...(s.rowLabels || [])],
      }))
    : [];

  const renderLineupRows = () => {
    const container = modalRoot.querySelector('#lineup-rows');
    if (!container) return;
    container.innerHTML = lineup
      .map(
        (item, idx) => `
        <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:center;">
          <input class="input" data-star-name="${idx}" value="${esc(item.name)}" placeholder="Star / Artist name (e.g. Diljit Dosanjh)" />
          <input class="input" data-star-role="${idx}" value="${esc(item.role)}" placeholder="Role (e.g. Headliner, Guest)" />
          <button type="button" class="btn btn-danger btn-sm" data-star-remove="${idx}" title="Remove">×</button>
        </div>`
      )
      .join('');

    container.querySelectorAll('[data-star-name]').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        lineup[Number(inp.dataset.starName)].name = e.target.value;
      });
    });
    container.querySelectorAll('[data-star-role]').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        lineup[Number(inp.dataset.starRole)].role = e.target.value;
      });
    });
    container.querySelectorAll('[data-star-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        lineup.splice(Number(btn.dataset.starRemove), 1);
        renderLineupRows();
      });
    });
  };

  const tierByKey = (key) => tiers.find((t) => t.key === key) || tiers[0] || null;
  const tierInLayout = (key) =>
    layoutType !== 'none' &&
    customLayout &&
    layoutSections.some((section) => section.tierKey === key);

  const ensureRowLabels = () => {
    const used = new Set();
    for (const section of layoutSections) {
      let labels = Array.isArray(section.rowLabels)
        ? section.rowLabels.map((l) => String(l).toUpperCase()).filter((l) => /^[A-Z]$/.test(l))
        : [];
      labels = labels.filter((l) => !used.has(l)).slice(0, section.rows);
      section.rowLabels = labels;
      labels.forEach((l) => used.add(l));
    }
    let cursor = 0;
    for (const section of layoutSections) {
      while (section.rowLabels.length < section.rows && cursor < 26) {
        while (cursor < 26 && used.has(String.fromCharCode(65 + cursor))) cursor += 1;
        if (cursor >= 26) break;
        const label = String.fromCharCode(65 + cursor);
        cursor += 1;
        section.rowLabels.push(label);
        used.add(label);
      }
    }
  };

  const layoutSeatTotal = () =>
    layoutSections.reduce((acc, section) => acc + Number(section.rows) * Number(section.seatsPerRow), 0);

  const tierSeatCount = (key) =>
    layoutSections
      .filter((section) => section.tierKey === key)
      .reduce((acc, section) => acc + Number(section.rows) * Number(section.seatsPerRow), 0);

  const updateTierCapacityLocks = () => {
    modalRoot.querySelectorAll('[data-tier-qty]').forEach((input) => {
      const idx = Number(input.dataset.tierQty);
      const tier = tiers[idx];
      if (!tier) return;
      const count = tierSeatCount(tier.key);
      if (count > 0) {
        input.value = count;
        input.disabled = true;
        input.title = 'Capacity is defined by the seat layout';
        input.classList.add('locked');
      } else {
        input.disabled = false;
        input.title = 'Total capacity';
        input.classList.remove('locked');
      }
    });
  };

  const renderPreview = () => {
    const container = modalRoot.querySelector('#layout-preview');
    if (!container) return;
    if (layoutType === 'none' || !customLayout) {
      container.innerHTML = '';
      return;
    }
    ensureRowLabels();
    const previewTiers = tiers.map((tier, index) => {
      const sectionSeats = tierSeatCount(tier.key);
      const capacity = Math.max(1, sectionSeats || Number(tier.qty) || 1);
      return {
        id: tier.id || `preview_${index}`,
        name: tier.name || `Tier ${index + 1}`,
        price: Number(tier.price) || 0,
        available_qty: capacity,
        total_qty: capacity,
      };
    });
    const keyToPreviewId = new Map(tiers.map((tier, index) => [tier.key, previewTiers[index].id]));
    const previewSections = layoutSections.map((section) => ({
      ...section,
      tierId: keyToPreviewId.get(section.tierKey) || previewTiers[0]?.id,
    }));
    const previewEvent = {
      seatLayout: { type: layoutType, sections: previewSections },
      tiers: previewTiers,
      bookedSeats: [],
      totalAvailable: previewTiers.reduce((a, t) => a + t.available_qty, 0),
      seat_layout_type: layoutType === 'hall' ? 'theatre' : layoutType,
    };
    const rows = layoutSections.reduce((a, s) => a + Number(s.rows), 0);
    container.innerHTML = `
      <div class="layout-preview-head">
        <span>Live map preview</span>
        <span>${layoutSeatTotal()} seats · ${rows} row${rows === 1 ? '' : 's'}</span>
        ${rows > 26 ? '<span style="color:var(--danger);">Too many rows (max 26)</span>' : ''}
      </div>
      <div class="layout-preview">${renderSeatMapHtml(previewEvent, [])}</div>
    `;
    updateTierCapacityLocks();
  };

  const renderSectionRows = () => {
    const container = modalRoot.querySelector('#layout-sections');
    if (!container) return;
    if (layoutType === 'none' || !customLayout) {
      container.innerHTML = '';
      return;
    }
    if (tiers.length === 0) {
      container.innerHTML = `<div class="notice warn">Add a ticket tier first.</div>`;
      return;
    }
    container.innerHTML = `
      <div class="layout-section-head">
        <span>Section / Pass</span>
        <span>Tier</span>
        <span>Zone</span>
        <span>Rows</span>
        <span>Seats / row</span>
        <span>Aisle after</span>
        <span></span>
      </div>
      ${layoutSections
        .map(
          (section, idx) => `
          <div class="layout-section-row">
            <input class="input" data-sec-name="${idx}" value="${esc(section.name)}" placeholder="e.g. Premium Recliner" />
            <select class="select" data-sec-tier="${idx}">
              ${tiers
                .map(
                  (tier) =>
                    `<option value="${esc(tier.key)}" ${section.tierKey === tier.key ? 'selected' : ''}>${esc(tier.name || `Tier ${idx + 1}`)}</option>`
                )
                .join('')}
            </select>
            <select class="select" data-sec-zone="${idx}" ${layoutType !== 'stadium' ? 'disabled' : ''}>
              ${ZONES.map(
                (zone) => `<option value="${zone}" ${section.zone === zone ? 'selected' : ''}>${zone}</option>`
              ).join('')}
            </select>
            <input class="input" data-sec-rows="${idx}" type="number" min="1" max="20" value="${section.rows}" title="Rows" />
            <input class="input" data-sec-seats="${idx}" type="number" min="1" max="40" value="${section.seatsPerRow}" title="Seats per row" />
            <input class="input" data-sec-aisle="${idx}" type="number" min="0" max="${section.seatsPerRow}" value="${section.aisleAfter}" title="Aisle after N seats" />
            <button type="button" class="btn btn-danger btn-sm" data-sec-remove="${idx}" title="Remove section">×</button>
          </div>
          <div class="layout-section-note">Seats: ${esc((section.rowLabels || []).join(', ') || '—')} · ${Number(section.rows) * Number(section.seatsPerRow)} seats · ${esc(tierByKey(section.tierKey)?.name || 'No tier')}</div>
        `
        )
        .join('')}
    `;

    container.querySelectorAll('[data-sec-name]').forEach((input) => {
      input.addEventListener('input', () => {
        layoutSections[Number(input.dataset.secName)].name = input.value;
      });
    });
    container.querySelectorAll('[data-sec-tier]').forEach((select) => {
      select.addEventListener('change', () => {
        layoutSections[Number(select.dataset.secTier)].tierKey = select.value;
        renderPreview();
      });
    });
    container.querySelectorAll('[data-sec-zone]').forEach((select) => {
      select.addEventListener('change', () => {
        layoutSections[Number(select.dataset.secZone)].zone = select.value;
        renderPreview();
      });
    });
    const numeric = (attr, field, min, max) => {
      container.querySelectorAll(`[data-sec-${attr}]`).forEach((input) => {
        input.addEventListener('input', () => {
          const section = layoutSections[Number(input.dataset[`sec${attr[0].toUpperCase()}${attr.slice(1)}`])];
          if (!section) return;
          const raw = Number(input.value);
          const value = Math.min(max(section), Math.max(min, Number.isFinite(raw) ? Math.round(raw) : min));
          section[field] = value;
          if (field === 'seatsPerRow') section.aisleAfter = Math.min(section.aisleAfter, value);
          ensureRowLabels();
          renderPreview();
        });
      });
    };
    numeric('rows', 'rows', 1, () => 20);
    numeric('seats', 'seatsPerRow', 1, () => 40);
    numeric('aisle', 'aisleAfter', 0, (section) => Number(section.seatsPerRow));
    container.querySelectorAll('[data-sec-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        layoutSections.splice(Number(btn.dataset.secRemove), 1);
        renderLayoutEditor();
      });
    });
  };

  const defaultSections = (type) => {
    const list = tiers.length > 0 ? tiers : [{ key: 't1', name: 'General Entry', qty: 100 }];
    const zones = ['north', 'south', 'east', 'west', 'floor'];
    // Keep the generated default map inside the 26-row (A–Z) limit even when
    // the event has several tiers.
    const rowsPerTier = Math.max(1, Math.floor(20 / list.length));
    return list.map((tier, index) => {
      const qty = Math.max(1, Number(tier.qty) || 100);
      const seatsPerRow = Math.min(40, Math.max(8, Math.ceil(qty / rowsPerTier)));
      const rows = Math.min(rowsPerTier, Math.max(1, Math.ceil(qty / seatsPerRow)));
      return {
        name: tier.name || `Section ${index + 1}`,
        tierKey: tier.key,
        zone: type === 'stadium' ? zones[index % zones.length] : 'floor',
        rows,
        seatsPerRow,
        aisleAfter: Math.ceil(seatsPerRow / 2),
        rowLabels: [],
      };
    });
  };

  const renderLayoutEditor = () => {
    const editor = modalRoot.querySelector('#layout-editor');
    const typeSelect = modalRoot.querySelector('#layout-type');
    if (!editor || !typeSelect) return;
    typeSelect.value = layoutType;

    if (layoutType === 'none') {
      editor.innerHTML = `<div class="notice" style="font-size:12px;margin:8px 0 0;">
        General admission — pass holders buy a quantity, no seat selection. Switch to Theatre, Hall, or Stadium to assign rows, seats, and per-section tiers.
      </div>`;
      updateTierCapacityLocks();
      return;
    }

    if (legacyLayout && !customLayout) {
      editor.innerHTML = `
        <div class="notice warn" style="margin:8px 0 0;font-size:12px;">
          This event uses the legacy built-in ${esc(layoutType)} map. Customizing will replace it with a configurable map.
          ${event?.bookedSeats?.length ? `<div style="margin-top:4px;color:var(--danger);">${event.bookedSeats.length} seat(s) are already sold — the change is blocked if those seats would disappear.</div>` : ''}
          <div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" id="btn-customize-layout">Customize seat map</button></div>
        </div>`;
      editor.querySelector('#btn-customize-layout').addEventListener('click', () => {
        customLayout = true;
        layoutDirty = true;
        layoutSections = defaultSections(layoutType);
        renderLayoutEditor();
      });
      updateTierCapacityLocks();
      return;
    }

    editor.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin:10px 0 8px;flex-wrap:wrap;">
        <span style="font-size:12px;color:var(--text-muted);">Sections are front → back. Each section is one pass category.</span>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-add-section">+ Add Section</button>
      </div>
      <div id="layout-sections" class="layout-sections"></div>
      <div id="layout-preview"></div>
    `;
    renderSectionRows();
    renderPreview();

    editor.querySelector('#btn-add-section').addEventListener('click', () => {
      const tier = tiers[0];
      layoutSections.push({
        name: `Section ${layoutSections.length + 1}`,
        tierKey: tier?.key || 't1',
        zone: layoutType === 'stadium' ? 'south' : 'floor',
        rows: 4,
        seatsPerRow: 10,
        aisleAfter: 5,
        rowLabels: [],
      });
      renderLayoutEditor();
    });
  };

  const renderTierRows = () => {
    const container = modalRoot.querySelector('#tier-rows');
    if (!container) return;
    container.innerHTML = `
      <div class="tier-editor-head">
        <span>Pass / Tier name</span>
        <span>Price (₹)</span>
        <span>Capacity</span>
        <span>Perks</span>
        <span></span>
      </div>
      ${tiers
        .map(
          (tier, idx) => `
          <div class="tier-editor-row">
            <input class="input" data-tier-name="${idx}" value="${esc(tier.name)}" placeholder="e.g. Platinum, Gold, Fan Pit" />
            <input class="input" data-tier-price="${idx}" type="number" min="100" value="${tier.price}" title="Price (₹)" />
            <input class="input" data-tier-qty="${idx}" type="number" min="1" value="${tier.qty}" title="Total capacity" />
            <input class="input" data-tier-perks="${idx}" value="${esc(tier.perks)}" placeholder="e.g. Front row, lounge access" />
            <button type="button" class="btn btn-danger btn-sm" data-tier-remove="${idx}"
              ${tier.id ? 'disabled title="Tiers with an existing allocation cannot be removed"' : ''}>×</button>
          </div>`
        )
        .join('')}
    `;

    container.querySelectorAll('[data-tier-name]').forEach((input) => {
      input.addEventListener('input', () => {
        tiers[Number(input.dataset.tierName)].name = input.value;
        renderSectionRows();
        renderPreview();
      });
    });
    container.querySelectorAll('[data-tier-price]').forEach((input) => {
      input.addEventListener('input', () => {
        tiers[Number(input.dataset.tierPrice)].price = Number(input.value) || 0;
        renderPreview();
      });
    });
    container.querySelectorAll('[data-tier-qty]').forEach((input) => {
      input.addEventListener('input', () => {
        tiers[Number(input.dataset.tierQty)].qty = Number(input.value) || 1;
      });
    });
    container.querySelectorAll('[data-tier-perks]').forEach((input) => {
      input.addEventListener('input', () => {
        tiers[Number(input.dataset.tierPerks)].perks = input.value;
      });
    });
    container.querySelectorAll('[data-tier-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.tierRemove);
        if (tiers[idx]?.id || tiers.length <= 1) return;
        const removedKey = tiers[idx].key;
        tiers.splice(idx, 1);
        layoutSections.forEach((section) => {
          if (section.tierKey === removedKey) section.tierKey = tiers[0]?.key;
        });
        renderTierRows();
        renderLayoutEditor();
      });
    });
    updateTierCapacityLocks();
  };

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="event-editor-backdrop">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <h2 style="margin:0 0 4px;">${isEdit ? `Edit Event: ${esc(event.title)}` : 'Create New Event'}</h2>
            <div style="font-size:13px;color:var(--text-muted);">
              ${scope === 'admin' ? 'Admin Control — full event & policy governance' : 'Host Studio — poster, stars, passes & seat layout'}
            </div>
          </div>
          <button class="close-btn" id="close-editor">×</button>
        </div>

        <form id="event-editor-form" class="form-grid">
          <label class="field">
            <span>Event Title</span>
            <input class="input" name="title" value="${esc(event?.title || '')}" placeholder="e.g. Dil-Luminati Stadium Tour" required />
          </label>
          <label class="field">
            <span>Subtitle / Tagline</span>
            <input class="input" name="subtitle" value="${esc(event?.subtitle || '')}" placeholder="e.g. Live Concert Experience" />
          </label>
          <label class="field">
            <span>Category</span>
            <select class="select" name="category">
              ${['Music', 'Comedy', 'Theatre', 'Sports', 'Experiences']
                .map((c) => `<option ${event?.category === c ? 'selected' : ''}>${c}</option>`)
                .join('')}
            </select>
          </label>
          <label class="field">
            <span>City</span>
            <input class="input" name="city" value="${esc(event?.city || 'Mumbai')}" required />
          </label>
          <label class="field">
            <span>Venue Name</span>
            <input class="input" name="venue" value="${esc(event?.venue || '')}" placeholder="e.g. DY Patil Stadium" required />
          </label>
          <label class="field">
            <span>Full Location / Address</span>
            <input class="input" name="venueAddress" value="${esc(event?.venue_address || '')}" placeholder="Street, landmark, gate info..." />
          </label>
          <label class="field">
            <span>Start Date &amp; Time</span>
            <input class="input" name="startTime" type="datetime-local" value="${esc(defaultStart)}" required />
          </label>
          <label class="field">
            <span>Fallback Poster Theme</span>
            <select class="select" name="posterTheme">
              ${['aurora', 'amber', 'crimson', 'cobalt', 'violet', 'emerald']
                .map((t) => `<option value="${t}" ${event?.poster_theme === t ? 'selected' : ''}>${t}</option>`)
                .join('')}
            </select>
          </label>

          <div class="field full">
            <span>Upload Event Poster / Banner Image (or paste URL)</span>
            <div class="upload-box">
              <img id="poster-preview-img" class="upload-thumb" src="${esc(posterUrl || 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 80 50%22><rect width=%2280%22 height=%2250%22 fill=%22%23171722%22/></svg>')}" alt="Poster preview" />
              <div style="flex:1;display:flex;flex-direction:column;gap:6px;">
                <input type="file" id="poster-file-input" accept="image/png,image/jpeg,image/webp,image/gif" style="font-size:12px;" />
                <input class="input" id="poster-url-input" name="posterUrl" value="${esc(posterUrl)}" placeholder="Or paste image URL (e.g. /uploads/... or https://...)" />
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-clear-poster">Clear</button>
            </div>
          </div>

          <label class="field">
            <span>Language</span>
            <input class="input" name="language" value="${esc(event?.language || 'English / Hindi')}" placeholder="e.g. Hindi / English" />
          </label>
          <label class="field">
            <span>Age Limit &amp; Duration</span>
            <div style="display:flex;gap:8px;">
              <input class="input" name="ageLimit" value="${esc(event?.age_limit || '16+ yrs')}" placeholder="16+ yrs" style="width:50%;" />
              <input class="input" name="durationText" value="${esc(event?.duration_text || '3 hrs')}" placeholder="3 hrs" style="width:50%;" />
            </div>
          </label>

          <label class="field full">
            <span>Event Details &amp; About</span>
            <textarea class="textarea" name="description" rows="2" placeholder="Describe the experience, entry rules, highlights...">${esc(event?.description || '')}</textarea>
          </label>

          <div class="field full" style="border-top:1px solid var(--border);padding-top:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <span style="font-weight:700;color:var(--text);">Stars / Artists / Cast Present</span>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-add-star">+ Add Star</button>
            </div>
            <div id="lineup-rows" style="display:flex;flex-direction:column;gap:8px;"></div>
          </div>

          <label class="field">
            <span>Organizer Cancellation Terms</span>
            <select class="select" name="cancellationPolicy">
              <option value="flexible" ${event?.cancellation_policy === 'flexible' ? 'selected' : ''}>Flexible (100% up to 24h)</option>
              <option value="moderate" ${(!event || event?.cancellation_policy === 'moderate') ? 'selected' : ''}>Moderate (75% up to 48h)</option>
              <option value="strict" ${event?.cancellation_policy === 'strict' ? 'selected' : ''}>Strict (50% up to 72h)</option>
              <option value="non_refundable" ${event?.cancellation_policy === 'non_refundable' ? 'selected' : ''}>Non-Refundable (0%)</option>
            </select>
          </label>
          <label class="field">
            <span>Max Resale Markup (%)</span>
            <input class="input" name="maxResaleMarkupPct" type="number" min="100" max="200" value="${event?.max_resale_markup_pct ?? 110}" />
          </label>
          <label class="field">
            <span>Queue Batch Size &amp; Tick (sec)</span>
            <div style="display:flex;gap:8px;">
              <input class="input" name="queueBatchSize" type="number" min="1" max="50" value="${event?.queue_batch_size ?? 2}" style="width:50%;" title="Batch size" />
              <input class="input" name="queueTickSeconds" type="number" min="3" max="60" value="${event?.queue_tick_seconds ?? 6}" style="width:50%;" title="Tick seconds" />
            </div>
          </label>
          <div class="field" style="justify-content:center;gap:8px;">
            <label style="display:flex;align-items:center;gap:8px;color:var(--text);font-size:13px;">
              <input type="checkbox" name="queueEnabled" ${event?.queue_enabled ? 'checked' : ''} /> Enable Fair Queue
            </label>
            <label style="display:flex;align-items:center;gap:8px;color:var(--text);font-size:13px;">
              <input type="checkbox" name="resaleEnabled" ${(!event || event?.resale_enabled) ? 'checked' : ''} /> Enable Verified Resale
            </label>
          </div>

          <div class="field full" style="border-top:1px solid var(--border);padding-top:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:10px;flex-wrap:wrap;">
              <span style="font-weight:700;color:var(--text);">Ticket Tiers / Passes</span>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-add-tier">+ Add Tier</button>
            </div>
            <div id="tier-rows" class="tier-editor"></div>
          </div>

          <div class="field full" style="border-top:1px solid var(--border);padding-top:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:10px;flex-wrap:wrap;">
              <span style="font-weight:700;color:var(--text);">Venue Seating Layout</span>
              <select class="select" id="layout-type" style="max-width:250px;">
                ${Object.entries(LAYOUT_LABELS)
                  .map(
                    ([value, label]) =>
                      `<option value="${value}" ${layoutType === value ? 'selected' : ''}>${label}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div id="layout-editor"></div>
          </div>

          <div class="field full" style="display:flex;flex-direction:row;justify-content:flex-end;gap:10px;margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="cancel-editor">Cancel</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Save Event Changes' : 'Publish Event'}</button>
          </div>
        </form>
      </div>
    </div>
  `;

  renderLineupRows();
  renderTierRows();
  renderLayoutEditor();

  modalRoot.querySelector('#close-editor').onclick = close;
  modalRoot.querySelector('#cancel-editor').onclick = close;
  modalRoot.querySelector('#event-editor-backdrop').onclick = (e) => {
    if (e.target.id === 'event-editor-backdrop') close();
  };

  modalRoot.querySelector('#btn-add-star').addEventListener('click', () => {
    lineup.push({ name: '', role: 'Special Guest' });
    renderLineupRows();
  });

  modalRoot.querySelector('#btn-add-tier').addEventListener('click', () => {
    const key = `t${nextTierNumber}`;
    nextTierNumber += 1;
    tiers.push({ key, name: `Tier ${tiers.length + 1}`, price: 1999, qty: 50, perks: '' });
    if (layoutType !== 'none' && customLayout) {
      layoutSections.push({
        name: `Section ${layoutSections.length + 1}`,
        tierKey: key,
        zone: layoutType === 'stadium' ? 'south' : 'floor',
        rows: 4,
        seatsPerRow: 10,
        aisleAfter: 5,
        rowLabels: [],
      });
    }
    renderTierRows();
    renderLayoutEditor();
  });

  modalRoot.querySelector('#layout-type').addEventListener('change', (e) => {
    layoutType = e.target.value;
    layoutDirty = true;
    if (layoutType === 'none') {
      customLayout = false;
      layoutSections = [];
    } else if (!customLayout || layoutSections.length === 0) {
      customLayout = true;
      layoutSections = defaultSections(layoutType);
    }
    renderTierRows();
    renderLayoutEditor();
  });

  const urlInput = modalRoot.querySelector('#poster-url-input');
  const previewImg = modalRoot.querySelector('#poster-preview-img');
  urlInput.addEventListener('input', (e) => {
    posterUrl = e.target.value.trim();
    if (posterUrl) previewImg.src = posterUrl;
  });

  modalRoot.querySelector('#btn-clear-poster').addEventListener('click', () => {
    posterUrl = '';
    urlInput.value = '';
    previewImg.src = 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 80 50%22><rect width=%2280%22 height=%2250%22 fill=%22%23171722%22/></svg>';
  });

  modalRoot.querySelector('#poster-file-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await api('/api/uploads', {
          method: 'POST',
          body: { filename: file.name, dataUrl: reader.result },
        });
        posterUrl = res.url;
        urlInput.value = res.url;
        previewImg.src = res.url;
        ctx.toast('Poster image uploaded!');
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    };
    reader.readAsDataURL(file);
  });

  modalRoot.querySelector('#event-editor-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const startVal = fd.get('startTime');
    const startIso = startVal ? new Date(startVal).toISOString() : undefined;

    if (tiers.length === 0) {
      ctx.toast('Add at least one ticket tier.', 'error');
      return;
    }
    if (layoutType !== 'none' && customLayout) {
      if (layoutSections.length === 0) {
        ctx.toast('Add at least one seat section.', 'error');
        return;
      }
      if (layoutSections.some((section) => !String(section.name || '').trim())) {
        ctx.toast('Every seat section needs a name.', 'error');
        return;
      }
      if (layoutSections.some((section) => !tiers.some((tier) => tier.key === section.tierKey))) {
        ctx.toast('Every seat section must be linked to a ticket tier.', 'error');
        return;
      }
      const totalRows = layoutSections.reduce((acc, section) => acc + Number(section.rows), 0);
      if (totalRows > 26) {
        ctx.toast('Seat maps support at most 26 rows in total (A–Z).', 'error');
        return;
      }
      ensureRowLabels();
    }

    const payload = {
      title: fd.get('title'),
      subtitle: fd.get('subtitle'),
      category: fd.get('category'),
      city: fd.get('city'),
      venue: fd.get('venue'),
      venueAddress: fd.get('venueAddress'),
      posterUrl: fd.get('posterUrl'),
      language: fd.get('language'),
      ageLimit: fd.get('ageLimit'),
      durationText: fd.get('durationText'),
      lineup: lineup.filter((item) => item.name.trim().length > 0),
      description: fd.get('description'),
      posterTheme: fd.get('posterTheme'),
      cancellationPolicy: fd.get('cancellationPolicy'),
      maxResaleMarkupPct: Number(fd.get('maxResaleMarkupPct')),
      queueEnabled: fd.get('queueEnabled') === 'on',
      resaleEnabled: fd.get('resaleEnabled') === 'on',
      queueBatchSize: Number(fd.get('queueBatchSize')) || 2,
      queueTickSeconds: Number(fd.get('queueTickSeconds')) || 6,
      startTime: startIso,
    };

    const tierPayload = tiers.map((tier) => ({
      key: tier.key,
      id: tier.id,
      name: String(tier.name || '').trim() || 'Standard',
      price: Math.max(100, Number(tier.price) || 1999),
      qty: Math.max(1, Number(tier.qty) || 1),
      totalQty: Math.max(1, Number(tier.qty) || 1),
      perks: String(tier.perks || '').trim(),
    }));

    if (layoutType !== 'none' && customLayout) {
      payload.seatLayout = {
        type: layoutType,
        sections: layoutSections.map((section) => ({
          id: section.id,
          name: String(section.name).trim(),
          tierKey: section.tierKey,
          zone: layoutType === 'stadium' ? section.zone : 'floor',
          rows: Number(section.rows),
          seatsPerRow: Number(section.seatsPerRow),
          aisleAfter: Number(section.aisleAfter),
          rowLabels: section.rowLabels,
        })),
      };
    } else if (layoutType === 'none' && (layoutDirty || !isEdit)) {
      payload.seatLayout = { type: 'none', sections: [] };
    }

    try {
      if (!isEdit) {
        payload.tiers = tierPayload;
        await api(`/api/${scope}/events`, { method: 'POST', body: payload });
        ctx.toast('Event created and published!');
      } else {
        payload.tierUpdates = tierPayload.map((tier) =>
          tier.id
            ? {
                id: tier.id,
                key: tier.key,
                name: tier.name,
                price: tier.price,
                totalQty: tier.totalQty,
                perks: tier.perks,
              }
            : {
                key: tier.key,
                name: tier.name,
                price: tier.price,
                qty: tier.qty,
                perks: tier.perks,
              }
        );
        await api(`/api/${scope}/events/${event.id}`, { method: 'PATCH', body: payload });
        ctx.toast('Event updated!');
      }
      close();
      await ctx.refreshAll();
    } catch (err) {
      ctx.toast(err.message, 'error');
    }
  });
}
