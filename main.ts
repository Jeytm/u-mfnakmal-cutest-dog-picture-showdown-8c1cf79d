// Cutest Dog Picture Showdown — u-mfnakmal-cutest-dog-picture-showdown-8c1cf79d
// Deterministic programmatic portrait of a cute golden-retriever puppy.
// Pure Node (no dependencies): a small SDF shape renderer + hand-rolled PNG
// encoder (zlib). Running it twice produces a byte-identical entry.png.
//
// Output: /output/entry.png — 1024x1024 RGB PNG, well under 1 MiB.

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------------------
// Seeded PRNG (mulberry32) — deterministic decorative scatter.
// ---------------------------------------------------------------------------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261201);

// ---------------------------------------------------------------------------
// Pixel buffer + SDF shape rasteriser.
// ---------------------------------------------------------------------------
type RGB = [number, number, number];

const buf = new Uint8Array(W * H * 3);

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Smooth alpha from a signed distance: 1 inside, 0 outside, ~1.5px feather.
function aa(d: number) {
  return clamp(0.5 - d / 1.6, 0, 1);
}

function blend(x: number, y: number, c: RGB, a: number) {
  if (a <= 0) return;
  const i = (y * W + x) * 3;
  if (a >= 1) {
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
  } else {
    buf[i] = Math.round(buf[i] * (1 - a) + c[0] * a);
    buf[i + 1] = Math.round(buf[i + 1] * (1 - a) + c[1] * a);
    buf[i + 2] = Math.round(buf[i + 2] * (1 - a) + c[2] * a);
  }
}

function sdCircle(px: number, py: number, cx: number, cy: number, r: number) {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdEllipse(px: number, py: number, cx: number, cy: number, rx: number, ry: number) {
  // Approximate SDF for an ellipse (good enough for soft raster edges).
  const dx = (px - cx) / rx;
  const dy = (py - cy) / ry;
  return (Math.hypot(dx, dy) - 1) * Math.min(rx, ry);
}

// Rotated ellipse SDF (angle in radians, cos/sin precomputed by caller).
function sdEllipseRot(
  px: number, py: number, cx: number, cy: number,
  rx: number, ry: number, cos: number, sin: number,
) {
  const dx = px - cx;
  const dy = py - cy;
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  const nx = lx / rx;
  const ny = ly / ry;
  return (Math.hypot(nx, ny) - 1) * Math.min(rx, ry);
}

// Rounded-rectangle SDF.
function sdRoundRect(px: number, py: number, cx: number, cy: number, hw: number, hh: number, r: number) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function fillCircle(cx: number, cy: number, r: number, c: RGB, alpha = 1) {
  const x0 = Math.max(0, Math.floor(cx - r - 2));
  const x1 = Math.min(W - 1, Math.ceil(cx + r + 2));
  const y0 = Math.max(0, Math.floor(cy - r - 2));
  const y1 = Math.min(H - 1, Math.ceil(cy + r + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const a = aa(sdCircle(x + 0.5, y + 0.5, cx, cy, r)) * alpha;
      if (a > 0) blend(x, y, c, a);
    }
  }
}

function fillEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, alpha = 1, rot = 0) {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const ext = Math.max(rx, ry) + 2;
  const x0 = Math.max(0, Math.floor(cx - ext));
  const x1 = Math.min(W - 1, Math.ceil(cx + ext));
  const y0 = Math.max(0, Math.floor(cy - ext));
  const y1 = Math.min(H - 1, Math.ceil(cy + ext));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = rot === 0
        ? sdEllipse(x + 0.5, y + 0.5, cx, cy, rx, ry)
        : sdEllipseRot(x + 0.5, y + 0.5, cx, cy, rx, ry, cos, sin);
      const a = aa(d) * alpha;
      if (a > 0) blend(x, y, c, a);
    }
  }
}

function fillRoundRect(cx: number, cy: number, hw: number, hh: number, r: number, c: RGB, alpha = 1) {
  const x0 = Math.max(0, Math.floor(cx - hw - 2));
  const x1 = Math.min(W - 1, Math.ceil(cx + hw + 2));
  const y0 = Math.max(0, Math.floor(cy - hh - 2));
  const y1 = Math.min(H - 1, Math.ceil(cy + hh + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const a = aa(sdRoundRect(x + 0.5, y + 0.5, cx, cy, hw, hh, r)) * alpha;
      if (a > 0) blend(x, y, c, a);
    }
  }
}

// Heart shape via two circles + a rotated square-ish triangle (approx with
// two circles and a downward triangle rasterised by half-plane tests).
function fillHeart(cx: number, cy: number, s: number, c: RGB, alpha = 1) {
  const x0 = Math.max(0, Math.floor(cx - s - 2));
  const x1 = Math.min(W - 1, Math.ceil(cx + s + 2));
  const y0 = Math.max(0, Math.floor(cy - s - 2));
  const y1 = Math.min(H - 1, Math.ceil(cy + s + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dL = sdCircle(px, py, cx - s * 0.42, cy - s * 0.28, s * 0.52);
      const dR = sdCircle(px, py, cx + s * 0.42, cy - s * 0.28, s * 0.52);
      // Triangle pointing down from the lobes.
      const tri = Math.max(
        (py - (cy - s * 0.1)) / (s * 1.05),
        Math.abs(px - cx) / (s * 0.95) - (1 - (py - (cy - s * 0.1)) / (s * 1.05)),
      ) * s;
      const d = Math.min(Math.min(dL, dR), tri);
      const a = aa(d) * alpha;
      if (a > 0) blend(x, y, c, a);
    }
  }
}

// Five-petal flower.
function flower(cx: number, cy: number, r: number, petal: RGB, centre: RGB) {
  for (let k = 0; k < 5; k++) {
    const ang = (k / 5) * Math.PI * 2 - Math.PI / 2;
    fillEllipse(
      cx + Math.cos(ang) * r * 0.62,
      cy + Math.sin(ang) * r * 0.62,
      r * 0.55, r * 0.55, petal,
    );
  }
  fillCircle(cx, cy, r * 0.42, centre);
}

// ---------------------------------------------------------------------------
// Palette.
// ---------------------------------------------------------------------------
const CREAM: RGB = [255, 244, 224];
const PEACH: RGB = [255, 214, 170];
const SKY_TOP: RGB = [255, 236, 205];
const GRASS: RGB = [168, 214, 138];
const GRASS_DARK: RGB = [139, 196, 110];
const GOLD: RGB = [232, 178, 94]; // main golden fur
const GOLD_LIGHT: RGB = [247, 208, 138];
const GOLD_DARK: RGB = [196, 138, 58];
const GOLD_DEEP: RGB = [170, 112, 44];
const EAR_BROWN: RGB = [188, 128, 52];
const CREAM_FUR: RGB = [255, 238, 205];
const DARK: RGB = [58, 38, 28]; // eyes / nose
const NOSE: RGB = [46, 30, 24];
const PINK: RGB = [244, 150, 168];
const PINK_SOFT: RGB = [250, 178, 192];
const BLUSH: RGB = [248, 160, 150];
const RED: RGB = [214, 69, 65]; // bandana
const RED_DARK: RGB = [178, 48, 48];
const WHITE: RGB = [255, 255, 255];
const SUN: RGB = [255, 213, 110];
const LEAF: RGB = [110, 178, 92];

// ---------------------------------------------------------------------------
// 1. Background: warm vertical gradient sky + soft sun + grass.
// ---------------------------------------------------------------------------
for (let y = 0; y < H; y++) {
  const t = y / (H - 1);
  // Sky warms toward the horizon, then grass takes over below y=800.
  const r = Math.round(SKY_TOP[0] + (PEACH[0] - SKY_TOP[0]) * t);
  const g = Math.round(SKY_TOP[1] + (PEACH[1] - SKY_TOP[1]) * t);
  const b = Math.round(SKY_TOP[2] + (PEACH[2] - SKY_TOP[2]) * t);
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
  }
}

// Sun glow (top-left) + sun disc.
for (let ring = 0; ring < 3; ring++) {
  fillCircle(168, 158, 150 - ring * 38, SUN, 0.16 + ring * 0.10);
}
fillCircle(168, 158, 62, [255, 226, 140]);

// Gentle rolling hill line behind the grass band.
fillEllipse(512, 1060, 900, 260, GRASS_DARK);
fillEllipse(512, 1090, 980, 240, GRASS);

// ---------------------------------------------------------------------------
// 2. Decorative scatter: tiny sparkles, floating hearts, flowers on grass.
// ---------------------------------------------------------------------------
// Sparkles in the sky.
for (let i = 0; i < 26; i++) {
  const x = 60 + rand() * 900;
  const y = 60 + rand() * 420;
  const s = 3 + rand() * 5;
  fillCircle(x, y, s, WHITE, 0.55);
  fillCircle(x, y, s * 0.45, [255, 240, 190], 0.9);
}
// Floating hearts (soft, low alpha so they never distract from the dog).
const HEART_SPOTS: Array<[number, number, number]> = [
  [150, 470, 26], [872, 400, 30], [905, 640, 22], [118, 700, 20],
];
for (const [x, y, s] of HEART_SPOTS) fillHeart(x, y, s, PINK_SOFT, 0.5);

// ---------------------------------------------------------------------------
// 3. The puppy — big centred portrait.
// ---------------------------------------------------------------------------
const CX = 512;

// Body / chest (bottom centre, behind the head).
fillEllipse(CX, 1010, 300, 250, GOLD);
fillEllipse(CX, 1010, 300, 250, GOLD_LIGHT, 0.35);
fillEllipse(CX, 930, 190, 130, CREAM_FUR); // chest patch

// Tail wagging out to the right, behind the body.
fillEllipse(800, 880, 90, 42, GOLD, 1, 0.6);
fillEllipse(856, 838, 52, 30, GOLD_LIGHT, 1, 0.6);

// Back ears first (floppy, darker golden), then the head on top.
fillEllipse(300, 480, 92, 165, EAR_BROWN, 1, 0.42); // left ear
fillEllipse(724, 480, 92, 165, EAR_BROWN, 1, -0.42); // right ear
fillEllipse(300, 500, 66, 128, GOLD_DARK, 1, 0.42);
fillEllipse(724, 500, 66, 128, GOLD_DARK, 1, -0.42);

// Head.
fillCircle(CX, 520, 252, GOLD);
// Lighter face patch + forehead tuft.
fillEllipse(CX, 545, 205, 185, GOLD_LIGHT, 0.55);
fillEllipse(CX, 330, 78, 52, GOLD_LIGHT); // forehead tuft
fillEllipse(CX - 46, 305, 46, 30, GOLD_LIGHT, 1, 0.18);
fillEllipse(CX + 46, 305, 46, 30, GOLD_LIGHT, 1, -0.18);

// Muzzle (cream) + chin.
fillEllipse(CX, 640, 150, 108, CREAM_FUR);
fillEllipse(CX, 700, 96, 62, CREAM_FUR);

// Nose — dark, glossy, rounded triangle.
fillEllipse(CX, 596, 62, 42, NOSE);
fillEllipse(CX - 16, 582, 18, 12, [120, 92, 80], 0.85); // shine
fillEllipse(CX + 20, 590, 10, 7, [120, 92, 80], 0.6);

// Mouth: smile curve under the nose + tongue sticking out.
fillEllipse(CX - 52, 668, 52, 26, GOLD_DARK, 0.9, 0.35);
fillEllipse(CX + 52, 668, 52, 26, GOLD_DARK, 0.9, -0.35);
// Open happy mouth.
fillEllipse(CX, 700, 74, 52, [122, 62, 58]);
// Tongue.
fillEllipse(CX, 726, 52, 46, PINK);
fillEllipse(CX, 742, 30, 22, [250, 178, 192]);
fillEllipse(CX, 716, 4, 26, [214, 110, 128], 0.8); // tongue centre line

// Eyes — big, dark, glossy, with white catchlights (the charm).
for (const ex of [CX - 118, CX + 118]) {
  fillEllipse(ex, 470, 46, 56, WHITE); // eye white rim
  fillEllipse(ex, 472, 38, 48, DARK); // pupil
  fillCircle(ex - 13, 452, 13, WHITE); // main catchlight
  fillCircle(ex + 14, 486, 6, WHITE, 0.9); // secondary catchlight
  // Happy upper eyelid arc (fur over the top of the eye).
  fillEllipse(ex, 424, 48, 26, GOLD);
}
// Eyebrows — two soft raised dots above the eyes.
fillEllipse(CX - 118, 392, 34, 14, GOLD_DARK, 1, -0.12);
fillEllipse(CX + 118, 392, 34, 14, GOLD_DARK, 1, 0.12);

// Blush cheeks.
fillEllipse(CX - 168, 596, 42, 26, BLUSH, 0.55);
fillEllipse(CX + 168, 596, 42, 26, BLUSH, 0.55);

// Little pink bow pinned to the puppy's left ear — extra charm detail.
const BOWX = 296;
const BOWY = 372;
fillEllipse(BOWX - 26, BOWY, 28, 18, PINK, 1, -0.45);
fillEllipse(BOWX + 26, BOWY, 28, 18, PINK, 1, 0.45);
fillEllipse(BOWX - 26, BOWY, 28, 18, PINK_SOFT, 0.35, -0.45);
fillEllipse(BOWX + 26, BOWY, 28, 18, PINK_SOFT, 0.35, 0.45);
fillCircle(BOWX, BOWY, 12, RED);
fillCircle(BOWX, BOWY, 5, [255, 220, 225]);

// Freckle dots on the muzzle.
for (const [fx, fy] of [[CX - 96, 636], [CX - 74, 656], [CX + 96, 636], [CX + 74, 656]] as const) {
  fillCircle(fx, fy, 4, GOLD_DEEP, 0.7);
}

// Whisker dots.
for (const [wx, wy] of [[CX - 128, 610], [CX - 136, 640], [CX + 128, 610], [CX + 136, 640]] as const) {
  fillCircle(wx, wy, 3, [120, 84, 52], 0.5);
}

// ---------------------------------------------------------------------------
// 4. Red bandana + tag, front paws.
// ---------------------------------------------------------------------------
// Bandana knot + triangle flap over the chest.
fillEllipse(CX, 800, 128, 44, RED); // bandana band
fillRoundRect(CX, 800, 150, 26, 12, RED_DARK, 0.35);
fillEllipse(CX, 862, 84, 62, RED); // flap
fillEllipse(CX, 862, 84, 62, RED_DARK, 0.25);
fillCircle(CX, 800, 20, RED_DARK); // knot
// Polka dots on the bandana.
for (const [dx, dy] of [[-84, 786], [-40, 812], [8, 786], [52, 812], [92, 788], [-8, 842], [44, 852]] as const) {
  fillCircle(CX + dx, dy, 7, WHITE, 0.85);
}
// Little gold tag hanging from the knot.
fillCircle(CX, 852, 22, [255, 209, 102]);
fillCircle(CX, 852, 22, [200, 150, 40], 0.35);
fillCircle(CX, 852, 8, [255, 240, 180]);
// Tiny white heart stitched on the bandana flap below the tag.
fillHeart(CX, 908, 13, WHITE, 0.9);

// Front paws at the bottom edge.
for (const px of [CX - 150, CX + 150]) {
  fillEllipse(px, 985, 92, 58, GOLD);
  fillEllipse(px, 985, 92, 58, GOLD_LIGHT, 0.3);
  // Toe lines.
  for (const tx of [-34, 0, 34]) {
    fillEllipse(px + tx, 1006, 5, 16, GOLD_DARK, 0.55);
  }
}

// ---------------------------------------------------------------------------
// 5. Foreground flowers + a butterfly (bottom corners, framing the puppy).
// ---------------------------------------------------------------------------
flower(96, 930, 34, [255, 255, 255], [255, 205, 80]);
flower(928, 946, 30, [255, 183, 197], [255, 205, 80]);
flower(872, 896, 22, [255, 255, 255], [255, 205, 80]);
flower(150, 968, 24, [255, 183, 197], [255, 205, 80]);
fillEllipse(96, 972, 26, 8, LEAF, 1, 0.5);
fillEllipse(928, 982, 26, 8, LEAF, 1, -0.5);

// Butterfly near the puppy's right ear.
const BX = 830;
const BY = 300;
fillEllipse(BX - 26, BY - 12, 30, 18, [255, 183, 197], 1, -0.5);
fillEllipse(BX + 26, BY - 12, 30, 18, [255, 183, 197], 1, 0.5);
fillEllipse(BX - 22, BY + 16, 22, 14, [255, 205, 222], 1, 0.4);
fillEllipse(BX + 22, BY + 16, 22, 14, [255, 205, 222], 1, -0.4);
fillEllipse(BX, BY, 7, 22, DARK);
fillCircle(BX - 18, BY - 14, 5, WHITE, 0.8);
fillCircle(BX + 18, BY - 14, 5, WHITE, 0.8);

// ---------------------------------------------------------------------------
// 6. Soft vignette (keeps the focus on the puppy) — subtle darkening at the
//    extreme corners only.
// ---------------------------------------------------------------------------
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dx = (x - CX) / 720;
    const dy = (y - 512) / 720;
    const d2 = dx * dx + dy * dy;
    if (d2 > 0.72) {
      const a = clamp((d2 - 0.72) / 0.5, 0, 1) * 0.10;
      const i = (y * W + x) * 3;
      buf[i] = Math.round(buf[i] * (1 - a));
      buf[i + 1] = Math.round(buf[i + 1] * (1 - a));
      buf[i + 2] = Math.round(buf[i + 2] * (1 - a));
    }
  }
}

// ---------------------------------------------------------------------------
// PNG encoder (colour type 2, 8-bit RGB, filter 0, zlib level 9).
// ---------------------------------------------------------------------------
function crc32(data: Buffer): number {
  let table = (crc32 as unknown as { t?: Uint32Array }).t;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    (crc32 as unknown as { t: Uint32Array }).t = table;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function encodePNG(): Buffer {
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0; // filter: none
    raw.set(buf.subarray(y * W * 3, (y + 1) * W * 3), y * (1 + W * 3) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = encodePNG();
const outDir = "/output";
const outPath = path.join(outDir, "entry.png");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outPath, png);
console.log(`wrote ${outPath} (${png.length} bytes, ${W}x${H})`);
