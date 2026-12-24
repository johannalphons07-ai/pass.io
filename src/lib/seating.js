import crypto from 'node:crypto';

/**
 * Seat-map layout helpers shared by the event editor and booking API.
 *
 * Stored JSON shape:
 * {
 *   type: 'none' | 'theatre' | 'hall' | 'stadium',
 *   sections: [{
 *     id, name, tierId, zone, rows, seatsPerRow, aisleAfter, rowLabels: ['A', ...]
 *   }]
 * }
 *
 * Seat labels are `<rowLabel><seatNumber>` (A1, A2, … B1) and are unique across
 * the whole layout because row labels are unique across sections.
 */
export const SEAT_LAYOUT_TYPES = ['none', 'theatre', 'hall', 'stadium'];
export const SEAT_ZONES = ['floor', 'north', 'south', 'east', 'west'];
export const MAX_LAYOUT_SECTIONS = 16;
export const MAX_SECTION_ROWS = 20;
export const MAX_SEATS_PER_ROW = 40;
export const MAX_TOTAL_ROWS = 26;
export const MAX_TOTAL_SEATS = 1200;

function fail(message, code = 'INVALID_SEAT_LAYOUT') {
  throw Object.assign(new Error(message), { statusCode: 400, code });
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function nextFreeRow(used, cursor) {
  while (cursor < MAX_TOTAL_ROWS) {
    const label = String.fromCharCode(65 + cursor);
    if (!used.has(label)) return { label, cursor: cursor + 1 };
    cursor += 1;
  }
  return null;
}

export function parseSeatLayout(raw) {
  if (!raw) return null;
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (!SEAT_LAYOUT_TYPES.includes(parsed.type) || parsed.type === 'none') return null;
  if (!Array.isArray(parsed.sections) || parsed.sections.length === 0) return null;
  return parsed;
}

/**
 * Validate + normalize a client supplied layout against the event's tiers.
 * `tiers` items must expose { id, key?, name }.
 */
export function normalizeSeatLayout(raw, tiers = []) {
  if (!raw || typeof raw !== 'object') return { type: 'none', sections: [] };
  const type = SEAT_LAYOUT_TYPES.includes(raw.type) ? raw.type : 'none';
  const rawSections = Array.isArray(raw.sections) ? raw.sections : [];

  if (type === 'none') {
    return { type: 'none', sections: [] };
  }
  if (rawSections.length === 0) {
    fail(`Add at least one seat section for a ${type} layout.`);
  }
  if (tiers.length === 0) {
    fail('Add at least one ticket tier before configuring seat sections.');
  }
  if (rawSections.length > MAX_LAYOUT_SECTIONS) {
    fail(`A layout can have at most ${MAX_LAYOUT_SECTIONS} sections.`);
  }

  const tierByKey = new Map();
  tiers.forEach((tier) => {
    if (tier.key !== undefined) tierByKey.set(String(tier.key), tier);
    if (tier.id !== undefined) tierByKey.set(String(tier.id), tier);
  });

  const usedRows = new Set();
  let rowCursor = 0;
  let totalSeats = 0;
  let totalRows = 0;
  const sections = [];

  rawSections.forEach((rawSection, index) => {
    const name = String(rawSection?.name || '').trim().slice(0, 48) || `Section ${index + 1}`;
    const tierKey = String(rawSection?.tierKey ?? rawSection?.tierId ?? '').trim();
    const tier = tierKey ? tierByKey.get(tierKey) : tiers[index] || tiers[0];
    if (!tier) {
      fail(
        tierKey
          ? `Section "${name}" references an unknown ticket tier (${tierKey}).`
          : `Section "${name}" must be linked to a ticket tier.`
      );
    }

    const rows = clampInt(rawSection?.rows, 1, MAX_SECTION_ROWS, 1);
    const seatsPerRow = clampInt(rawSection?.seatsPerRow, 1, MAX_SEATS_PER_ROW, 10);
    const aisleAfter = clampInt(
      rawSection?.aisleAfter,
      0,
      seatsPerRow,
      Math.ceil(seatsPerRow / 2)
    );
    const zone = type === 'stadium' && SEAT_ZONES.includes(rawSection?.zone)
      ? rawSection.zone
      : 'floor';

    totalRows += rows;
    if (totalRows > MAX_TOTAL_ROWS) {
      fail(`Layouts support at most ${MAX_TOTAL_ROWS} rows in total (A–Z).`);
    }

    let rowLabels = Array.isArray(rawSection?.rowLabels)
      ? rawSection.rowLabels.map((label) => String(label).toUpperCase().trim())
      : null;

    const validLabels =
      Array.isArray(rowLabels) &&
      rowLabels.length === rows &&
      rowLabels.every((label) => /^[A-Z]$/.test(label)) &&
      new Set(rowLabels).size === rowLabels.length &&
      rowLabels.every((label) => !usedRows.has(label));

    if (!validLabels) {
      rowLabels = [];
      for (let i = 0; i < rows; i += 1) {
        const next = nextFreeRow(usedRows, rowCursor);
        if (!next) fail(`Layouts support at most ${MAX_TOTAL_ROWS} rows in total (A–Z).`);
        rowCursor = next.cursor;
        usedRows.add(next.label);
        rowLabels.push(next.label);
      }
    } else {
      rowLabels.forEach((label) => usedRows.add(label));
    }

    const sectionSeats = rows * seatsPerRow;
    totalSeats += sectionSeats;
    if (totalSeats > MAX_TOTAL_SEATS) {
      fail(`A layout can hold at most ${MAX_TOTAL_SEATS} seats.`);
    }

    sections.push({
      id: /^sec_[a-z0-9]+$/i.test(String(rawSection?.id || ''))
        ? rawSection.id
        : `sec_${crypto.randomBytes(4).toString('hex')}`,
      name,
      tierId: tier.id,
      zone,
      rows,
      seatsPerRow,
      aisleAfter,
      rowLabels,
    });
  });

  return { type, sections };
}

export function seatLabelFor(section, rowIndex, seatNumber) {
  return `${section.rowLabels[rowIndex]}${seatNumber}`;
}

export function seatLabelsForLayout(layout) {
  const labels = new Set();
  if (!layout || layout.type === 'none') return labels;
  for (const section of layout.sections || []) {
    const rows = Array.isArray(section.rowLabels) ? section.rowLabels : [];
    for (const row of rows) {
      for (let seat = 1; seat <= section.seatsPerRow; seat += 1) {
        labels.add(`${row}${seat}`);
      }
    }
  }
  return labels;
}

export function findSeatTier(layout, seatLabel) {
  if (!layout || layout.type === 'none') return null;
  for (const section of layout.sections || []) {
    for (const row of section.rowLabels || []) {
      for (let seat = 1; seat <= section.seatsPerRow; seat += 1) {
        if (`${row}${seat}` === seatLabel) return section.tierId;
      }
    }
  }
  return null;
}

export function tierSeatCounts(layout) {
  const counts = new Map();
  if (!layout || layout.type === 'none') return counts;
  for (const section of layout.sections || []) {
    const sectionSeats = section.rows * section.seatsPerRow;
    counts.set(section.tierId, (counts.get(section.tierId) || 0) + sectionSeats);
  }
  return counts;
}

export function layoutSeatCount(layout) {
  if (!layout || layout.type === 'none') return 0;
  return (layout.sections || []).reduce((acc, s) => acc + s.rows * s.seatsPerRow, 0);
}
