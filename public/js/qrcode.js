/**
 * Lightweight ISO 18004 Byte-mode QR Code Generator (Versions 1-6, ECC Level M).
 * Zero external dependencies — renders crisp SVG QR matrices offline.
 */

// Version specs for ECC Level M: [totalCodewords, dataCodewords, eccPerBlock, alignmentCenters]
const VERSION_SPECS_M = {
  1: [26, 16, 10, []],
  2: [44, 28, 16, [6, 18]],
  3: [70, 44, 26, [6, 22]],
  4: [100, 64, 18, [6, 26]], // 2 blocks of 32 data + 18 ecc
  5: [134, 86, 24, [6, 30]], // 2 blocks of 43 data + 24 ecc
  6: [172, 108, 16, [6, 34]], // 4 blocks of 27 data + 16 ecc
};

const BLOCK_COUNTS_M = { 1: 1, 2: 1, 3: 1, 4: 2, 5: 2, 6: 4 };

// GF(256) exp & log tables (primitive poly 0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, eccLen) {
  const gen = rsGeneratorPoly(eccLen);
  const res = new Array(data.length + eccLen).fill(0);
  for (let i = 0; i < data.length; i++) res[i] = data[i];
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function encodeDataBits(bytes, version) {
  const [, dataCodewords] = VERSION_SPECS_M[version];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for versions 1-9)
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = dataCodewords * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let p = 0;
  while (codewords.length < dataCodewords) {
    codewords.push(padBytes[p % 2]);
    p++;
  }
  return codewords;
}

function interleaveCodewords(dataCodewords, version) {
  const [, totalData, eccPerBlock] = VERSION_SPECS_M[version];
  const blocksCount = BLOCK_COUNTS_M[version];
  const blockSize = Math.floor(totalData / blocksCount);
  const dataBlocks = [];
  const eccBlocks = [];

  for (let b = 0; b < blocksCount; b++) {
    const slice = dataCodewords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    eccBlocks.push(rsRemainder(slice, eccPerBlock));
  }

  const out = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < blocksCount; b++) out.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < eccPerBlock; i++) {
    for (let b = 0; b < blocksCount; b++) out.push(eccBlocks[b][i]);
  }
  return out;
}

function createMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));

  const setFunc = (r, c, val) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = val ? 1 : 0;
    isFunction[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inSep = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        setFunc(r, c, !inSep && (inBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const centers = VERSION_SPECS_M[version][3];
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!isFunction[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunction[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Dark module
  setFunc(size - 8, 8, true);

  // Reserve format info strips
  for (let i = 0; i < 9; i++) {
    if (!isFunction[8][i]) {
      modules[8][i] = 0;
      isFunction[8][i] = true;
    }
    if (!isFunction[i][8]) {
      modules[i][8] = 0;
      isFunction[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    if (!isFunction[8][size - 1 - i]) {
      modules[8][size - 1 - i] = 0;
      isFunction[8][size - 1 - i] = true;
    }
    if (!isFunction[size - 1 - i][8]) {
      modules[size - 1 - i][8] = 0;
      isFunction[size - 1 - i][8] = true;
    }
  }

  return { size, modules, isFunction };
}

function placeDataBits(matrix, codewords) {
  const { size, modules, isFunction } = matrix;
  const bits = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (!isFunction[r][c]) {
          modules[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }
}

function writeFormatInfo(modules, size, maskPattern) {
  // ECC M = 00 (2 bits) + 3-bit maskPattern
  const data = (0b00 << 3) | maskPattern;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) modules[8][i] = (bits >>> (14 - i)) & 1;
  modules[8][7] = (bits >>> 8) & 1;
  modules[8][8] = (bits >>> 7) & 1;
  modules[7][8] = (bits >>> 6) & 1;
  for (let i = 9; i < 15; i++) modules[14 - i][8] = (bits >>> (14 - i)) & 1;

  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = (bits >>> i) & 1;
  for (let i = 0; i < 7; i++) modules[size - 7 + i][8] = (bits >>> (14 - i)) & 1;
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMaskAndScore(base, maskId) {
  const { size, modules, isFunction } = base;
  const grid = modules.map((row) => row.slice());
  const fn = MASK_FNS[maskId];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunction[r][c] && fn(r, c)) {
        grid[r][c] ^= 1;
      }
    }
  }
  writeFormatInfo(grid, size, maskId);

  // Simple penalty score (runs + 2x2 blocks + balance)
  let penalty = 0;
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === grid[r][c - 1]) run++;
      else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === grid[r - 1][c]) run++;
      else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const sum = grid[r][c] + grid[r + 1][c] + grid[r][c + 1] + grid[r + 1][c + 1];
      if (sum === 0 || sum === 4) penalty += 3;
    }
  }
  return { grid, penalty };
}

export function generateQrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let version = null;
  for (let v = 1; v <= 6; v++) {
    const capacity = VERSION_SPECS_M[v][1] - 2; // minus mode+count overhead
    if (bytes.length <= capacity) {
      version = v;
      break;
    }
  }
  if (!version) {
    throw new Error('QR payload exceeds version 6 capacity');
  }

  const dataCw = encodeDataBits(bytes, version);
  const fullCw = interleaveCodewords(dataCw, version);
  const matrix = createMatrix(version);
  placeDataBits(matrix, fullCw);

  let best = null;
  for (let m = 0; m < 8; m++) {
    const candidate = applyMaskAndScore(matrix, m);
    if (!best || candidate.penalty < best.penalty) {
      best = candidate;
    }
  }
  return best.grid;
}

export function renderQrSvg(text, { sizePx = 196, dark = '#0b0b10', light = '#ffffff' } = {}) {
  const grid = generateQrMatrix(text);
  const n = grid.length;
  const quiet = 3;
  const total = n + quiet * 2;
  const rects = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="Dynamic Rotating Ticket QR Code">
    <rect width="${total}" height="${total}" fill="${light}" rx="1.5"/>
    <g fill="${dark}">${rects.join('')}</g>
  </svg>`;
}
