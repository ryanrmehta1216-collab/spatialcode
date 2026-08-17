/**
 * Icon Generator - SpatialCode
 *
 * Generates media/icon.png (256×256 RGBA) with ZERO runtime dependencies:
 * the PNG is encoded manually (chunks + zlib deflate from Node's stdlib),
 * and the artwork is a simple sound-wave motif — five rounded bars rising
 * left-to-right with a teal → amber gradient — on a dark rounded tile.
 *
 * Why: `vsce package` hard-fails when the `icon` field references a file
 * that doesn't exist. Committing a binary is awkward for a code-first
 * project, so we generate the asset at build time instead (see the
 * `package` npm script and the CI workflow, which both call this script
 * before packaging).
 */

import { deflateSync } from 'zlib';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SIZE = 256;

// ── Minimal PNG encoder ─────────────────────────────────────────────────

/** Precomputed CRC-32 table (IEEE 802.3 polynomial). */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Build one PNG chunk: length + type + data + CRC. */
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

/** Encode an RGBA pixel buffer (width × height × 4) as a PNG file. */
function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  // bytes 10–12: compression=0, filter=0, interlace=0 (already zeroed)

  // Each scanline is prefixed with filter type 0 (None).
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ── Artwork ─────────────────────────────────────────────────────────────

/**
 * Render the icon with 2×2 supersampling for smooth edges. For every
 * output pixel we average four sub-samples, giving clean anti-aliased
 * rounded corners and bar edges.
 */
function render() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const bars = [
    { x: 38, height: 74 },
    { x: 78, height: 128 },
    { x: 118, height: 182 },
    { x: 158, height: 124 },
    { x: 198, height: 72 },
  ];
  const barWidth = 24;
  const cornerRadius = 10;
  const barBottom = 216;

  // Dark rounded tile inset from the canvas edge.
  const tile = { x: 8, y: 8, w: SIZE - 16, h: SIZE - 16, r: 40 };

  /** Is point (x, y) inside a rounded rectangle? */
  const inRoundRect = (x, y, rx, ry, w, h, r) => {
    if (x < rx || x >= rx + w || y < ry || y >= ry + h) return false;
    const cx = Math.max(rx + r, Math.min(x, rx + w - 1 - r));
    const cy = Math.max(ry + r, Math.min(y, ry + h - 1 - r));
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  };

  const sample = (x, y) => {
    // Tile edge: outside the rounded tile → transparent.
    if (!inRoundRect(x, y, tile.x, tile.y, tile.w, tile.h, tile.r)) {
      return [0, 0, 0, 0];
    }
    // Tile background: subtle vertical gradient (near-black navy).
    const t = y / SIZE;
    const bg = [
      Math.round(24 + (14 - 24) * t),
      Math.round(28 + (18 - 28) * t),
      Math.round(40 + (26 - 40) * t),
    ];

    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const top = barBottom - bar.height;
      if (inRoundRect(x, y, bar.x, top, barWidth, bar.height, cornerRadius)) {
        // Teal (#4ecdc4) → amber (#ff9f43) across the five bars.
        const f = i / (bars.length - 1);
        return [
          Math.round(0x4e + (0xff - 0x4e) * f),
          Math.round(0xcd + (0x9f - 0xcd) * f),
          Math.round(0xc4 + (0x43 - 0xc4) * f),
          255,
        ];
      }
    }
    return [bg[0], bg[1], bg[2], 255];
  };

  const offsets = [0.25, 0.75]; // 2×2 supersampling
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const oy of offsets) {
        for (const ox of offsets) {
          const [sr, sg, sb, sa] = sample(x + ox, y + oy);
          r += sr;
          g += sg;
          b += sb;
          a += sa;
        }
      }
      const i = (y * SIZE + x) * 4;
      rgba[i] = Math.round(r / 4);
      rgba[i + 1] = Math.round(g / 4);
      rgba[i + 2] = Math.round(b / 4);
      rgba[i + 3] = Math.round(a / 4);
    }
  }
  return rgba;
}

// ── Write the file ──────────────────────────────────────────────────────

const outDir = join(__dirname, '..', 'media');
const outPath = join(outDir, 'icon.png');
mkdirSync(outDir, { recursive: true });
writeFileSync(outPath, encodePng(SIZE, SIZE, render()));
console.log(`[generate-icon] ✓ Wrote ${outPath} (${SIZE}x${SIZE})`);
