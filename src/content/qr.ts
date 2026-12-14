// Pure local ISO/IEC 18004 QR Code Byte-mode encoder (Versions 1–10, Error Correction Level L, up to 271 UTF-8 bytes).
// Zero dependencies, zero network requests.

const QR_GF_EXP = new Uint8Array(512);
const QR_GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    QR_GF_EXP[i] = x;
    QR_GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
})();

function qrGfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
}

function qrRsGenPoly(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = QR_GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= qrGfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function qrRsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = qrRsGenPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) res[i + j] ^= qrGfMul(gen[j], coef);
    }
  }
  return res.slice(data.length);
}

// [dataBytes, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] for Versions 1..10 Level L
const QR_V_SPEC: [number, number, number, number, number, number][] = [
  [19, 7, 1, 19, 0, 0],    // V1
  [34, 10, 1, 34, 0, 0],   // V2
  [55, 15, 1, 55, 0, 0],   // V3
  [80, 20, 1, 80, 0, 0],   // V4
  [108, 26, 1, 108, 0, 0], // V5
  [136, 18, 2, 68, 0, 0],  // V6
  [156, 20, 2, 78, 0, 0],  // V7
  [194, 24, 2, 97, 0, 0],  // V8
  [232, 30, 2, 116, 0, 0], // V9
  [274, 18, 2, 68, 2, 69], // V10
];

const QR_ALIGN: number[][] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

function qrBchFormat(mask: number): number {
  const data = (1 << 3) | mask; // EC Level L = 01
  let d = data << 10;
  const g = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((d >> i) & 1) d ^= g << (i - 10);
  }
  return ((data << 10) | d) ^ 0x5412;
}

function qrBchVersion(ver: number): number {
  let d = ver << 12;
  const g = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((d >> i) & 1) d ^= g << (i - 12);
  }
  return (ver << 12) | d;
}

function encodeQrMatrix(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  let verIdx = -1;
  for (let i = 0; i < QR_V_SPEC.length; i++) {
    const ccBits = i + 1 <= 9 ? 8 : 16;
    const maxBytes = Math.floor((QR_V_SPEC[i][0] * 8 - 4 - ccBits) / 8);
    if (bytes.length <= maxBytes) { verIdx = i; break; }
  }
  if (verIdx === -1) return null;

  const ver = verIdx + 1;
  const [totalData, ecPerBlock, g1B, g1D, g2B, g2D] = QR_V_SPEC[verIdx];
  const size = 21 + (ver - 1) * 4;

  // Build bit stream: Byte mode (0100), char count (8 or 16 bits), payload, terminator, pad
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalData * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  let padByte = 0xec;
  while (bits.length < maxBits) {
    pushBits(padByte, 8);
    padByte = padByte === 0xec ? 0x11 : 0xec;
  }

  const dataBytes = new Uint8Array(totalData);
  for (let i = 0; i < totalData; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
    dataBytes[i] = v;
  }

  // Split into blocks + Reed-Solomon EC + interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let off = 0;
  for (let i = 0; i < g1B; i++) {
    const blk = dataBytes.slice(off, off + g1D);
    off += g1D;
    dataBlocks.push(blk);
    ecBlocks.push(qrRsEncode(blk, ecPerBlock));
  }
  for (let i = 0; i < g2B; i++) {
    const blk = dataBytes.slice(off, off + g2D);
    off += g2D;
    dataBlocks.push(blk);
    ecBlocks.push(qrRsEncode(blk, ecPerBlock));
  }

  const codewords: number[] = [];
  const maxD = Math.max(g1D, g2D);
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) if (i < blk.length) codewords.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) codewords.push(blk[i]);
  }

  // Build function-module map
  const mod: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const func: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    mod[r][c] = dark;
    func[r][c] = true;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6);
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter || inInner);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const align = QR_ALIGN[verIdx];
  for (const ar of align) {
    for (const ac of align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9) || (ar >= size - 9 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Dark module
  setFunc(4 * ver + 9, 8, true);

  // Reserve format info
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) { setFunc(8, i, false); setFunc(i, 8, false); }
  }
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false);
  for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, false);

  // Version info for V7+
  if (ver >= 7) {
    const vBits = qrBchVersion(ver);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3), b = i % 3;
      setFunc(a, size - 11 + b, bit);
      setFunc(size - 11 + b, a, bit);
    }
  }

  // Place data bits in zig-zag order
  const bitStream: boolean[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) bitStream.push(((cw >> b) & 1) === 1);
  }
  let bi = 0;
  let dir = -1;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = dir === -1 ? size - 1 - step : step;
      for (const c of [col, col - 1]) {
        if (!func[r][c]) {
          mod[r][c] = bi < bitStream.length ? bitStream[bi++] : false;
        }
      }
    }
    dir = -dir;
  }

  // Evaluate all 8 masks and pick the lowest penalty
  const applyMask = (m: number): boolean[][] => {
    const grid = mod.map((row) => row.slice());
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (func[r][c]) continue;
        let inv = false;
        if (m === 0) inv = (r + c) % 2 === 0;
        else if (m === 1) inv = r % 2 === 0;
        else if (m === 2) inv = c % 3 === 0;
        else if (m === 3) inv = (r + c) % 3 === 0;
        else if (m === 4) inv = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
        else if (m === 5) inv = ((r * c) % 2) + ((r * c) % 3) === 0;
        else if (m === 6) inv = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
        else inv = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
        if (inv) grid[r][c] = !grid[r][c];
      }
    }
    const fmt = qrBchFormat(m);
    for (let i = 0; i <= 5; i++) grid[8][i] = ((fmt >> (14 - i)) & 1) === 1;
    grid[8][7] = ((fmt >> 8) & 1) === 1;
    grid[8][8] = ((fmt >> 7) & 1) === 1;
    grid[7][8] = ((fmt >> 6) & 1) === 1;
    for (let i = 0; i < 6; i++) grid[5 - i][8] = ((fmt >> (5 - i)) & 1) === 1;
    for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = ((fmt >> (14 - i)) & 1) === 1;
    for (let i = 0; i < 8; i++) grid[8][size - 8 + i] = ((fmt >> (7 - i)) & 1) === 1;
    return grid;
  };

  const penalty = (g: boolean[][]): number => {
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (g[r][c] === g[r][c - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
        else run = 1;
      }
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (g[r][c] === g[r - 1][c]) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
        else run = 1;
      }
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = g[r][c];
        if (g[r][c + 1] === v && g[r + 1][c] === v && g[r + 1][c + 1] === v) score += 3;
      }
    }
    return score;
  };

  let bestGrid = applyMask(0);
  let bestScore = penalty(bestGrid);
  for (let m = 1; m < 8; m++) {
    const g = applyMask(m);
    const s = penalty(g);
    if (s < bestScore) { bestScore = s; bestGrid = g; }
  }
  return bestGrid;
}

function renderQrCanvas(text: string, pxSize = 180): HTMLCanvasElement | null {
  const mat = encodeQrMatrix(text);
  if (!mat) return null;
  const n = mat.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const scale = Math.max(2, Math.floor(pxSize / total));
  const c = document.createElement('canvas');
  c.width = c.height = total * scale;
  const g = c.getContext('2d')!;
  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#111111';
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      if (mat[r][col]) g.fillRect((col + quiet) * scale, (r + quiet) * scale, scale, scale);
    }
  }
  return c;
}
