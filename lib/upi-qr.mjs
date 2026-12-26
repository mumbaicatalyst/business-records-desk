/**
 * Pure deterministic, zero-dependency ISO/IEC 18004 QR Code (Byte mode, ECC Level L,
 * Versions 1–10, up to 271 UTF-8 bytes) + UPI deep-link SVG generator.
 * Designed for offline A4 INR invoice rendering with zero external API calls.
 */

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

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

function rsEncode(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// Version specs for ECC Level L (versions 1–10):
// [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCoords]
const VERSION_SPECS = [
  null,
  [1, 26, 7, 1, 19, 0, 0, []],
  [2, 44, 10, 1, 34, 0, 0, [6, 18]],
  [3, 70, 15, 1, 55, 0, 0, [6, 22]],
  [4, 100, 20, 1, 80, 0, 0, [6, 26]],
  [5, 134, 26, 1, 108, 0, 0, [6, 30]],
  [6, 172, 18, 2, 68, 0, 0, [6, 34]],
  [7, 196, 20, 2, 78, 0, 0, [6, 22, 38]],
  [8, 242, 24, 2, 97, 0, 0, [6, 24, 42]],
  [9, 292, 30, 2, 116, 0, 0, [6, 26, 46]],
  [10, 346, 18, 2, 68, 2, 69, [6, 28, 50]],
];

// Version information bitstrings for versions 7–10 (18 bits)
const VERSION_INFO = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

// Format information bitstrings for ECC Level L (01) and masks 0–7 (15 bits, masked with 0x5412)
const FORMAT_INFO_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];

function chooseVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const [, , , g1b, g1d, g2b, g2d] = VERSION_SPECS[v];
    const totalDataBytes = g1b * g1d + g2b * g2d;
    const countBits = v < 10 ? 8 : 16;
    const capacityBits = totalDataBytes * 8;
    if (4 + countBits + byteLen * 8 <= capacityBits) return v;
  }
  throw Error("QR payload exceeds supported length (max 271 bytes).");
}

function encodeDataCodewords(bytes, version) {
  const [, , ecPerBlock, g1b, g1d, g2b, g2d] = VERSION_SPECS[version];
  const totalDataBytes = g1b * g1d + g2b * g2d;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const capBits = totalDataBytes * 8;
  const termLen = Math.min(4, capBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    data.push(val);
  }
  const pads = [0xec, 0x11];
  let p = 0;
  while (data.length < totalDataBytes) {
    data.push(pads[p & 1]);
    p++;
  }

  // Split into blocks & compute RS ECC
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1b; i++) {
    const blk = data.slice(offset, offset + g1d);
    offset += g1d;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }
  for (let i = 0; i < g2b; i++) {
    const blk = data.slice(offset, offset + g2d);
    offset += g2d;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const out = [];
  const maxDataLen = Math.max(g1d, g2d);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) out.push(ec[i]);
  }
  return out;
}

function buildMatrix(text) {
  const bytes = Buffer.from(String(text || ""), "utf8");
  const version = chooseVersion(bytes.length);
  const size = 17 + version * 4;
  const codewords = encodeDataCodewords(bytes, version);
  const alignCoords = VERSION_SPECS[version][7];

  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = dark ? 1 : 0;
      isFunction[r][c] = 1;
    }
  };

  // Finder patterns + separators
  const drawFinder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = tc + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const r of alignCoords) {
    for (const c of alignCoords) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 8) || (r >= size - 8 && c <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Dark module
  setFunc(size - 8, 8, true);

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
    setFunc(size - 1 - i, 8, false);
  }

  // Version info for v >= 7
  if (version >= 7) {
    const vBits = VERSION_INFO[version];
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >>> i) & 1);
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFunc(r, c, bit);
      setFunc(c, r, bit);
    }
  }

  // Place data bits in upward/downward zigzag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunction[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        // Apply mask 0: (r + c) % 2 === 0
        modules[r][c] = (r + c) % 2 === 0 ? bit ^ 1 : bit;
      }
    }
  }

  // Write format info for ECC L, mask 0
  const fmt = FORMAT_INFO_L[0];
  for (let i = 0; i < 6; i++) setFunc(8, i, Boolean((fmt >>> (14 - i)) & 1));
  setFunc(8, 7, Boolean((fmt >>> 8) & 1));
  setFunc(8, 8, Boolean((fmt >>> 7) & 1));
  setFunc(7, 8, Boolean((fmt >>> 6) & 1));
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, Boolean((fmt >>> (14 - i)) & 1));
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, Boolean((fmt >>> i) & 1));
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, Boolean((fmt >>> i) & 1));
  setFunc(size - 8, 8, true);

  return { size, version, modules };
}

export function buildUpiUri({ upiId, payeeName = "", amountMinor = 0, note = "" }) {
  const pa = String(upiId || "").trim().slice(0, 80);
  if (!pa) return "";
  const params = new URLSearchParams();
  params.set("pa", pa);
  if (payeeName) params.set("pn", String(payeeName).trim().replace(/[^\x20-\x7E]/g, "").slice(0, 48));
  if (Number(amountMinor) > 0) params.set("am", (Number(amountMinor) / 100).toFixed(2));
  params.set("cu", "INR");
  if (note) params.set("tn", String(note).trim().replace(/[^\x20-\x7E]/g, "").slice(0, 40));
  return `upi://pay?${params.toString()}`;
}

export function renderQrSvg(payload, { pixelSize = 112, darkColor = "#123944", quietZone = 2 } = {}) {
  const { size, modules } = buildMatrix(payload);
  const viewSize = size + quietZone * 2;
  const rects = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        rects.push(`<rect x="${c + quietZone}" y="${r + quietZone}" width="1" height="1"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${pixelSize}" height="${pixelSize}" role="img" aria-label="UPI Payment QR Code" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="#ffffff"/><g fill="${darkColor}">${rects.join("")}</g></svg>`;
}

export function renderUpiQrSvg({ upiId, payeeName = "", amountMinor = 0, note = "", pixelSize = 112 } = {}) {
  const uri = buildUpiUri({ upiId, payeeName, amountMinor, note });
  if (!uri) return "";
  try {
    return renderQrSvg(uri, { pixelSize });
  } catch {
    return "";
  }
}
