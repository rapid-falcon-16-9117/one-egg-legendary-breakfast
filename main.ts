// One Egg, One Legendary Breakfast — entry renderer.
//
// A single egg stretched into a "sunrise" plate: one glossy sunny-side egg,
// its molten yolk the sun, set in a ring of golden turmeric fried rice with
// chilli oil, scallions and two toast soldiers for dipping. One plate, one
// hero dish, top-down.
//
// Renders procedurally to a 1024x1024 PNG with zero dependencies (plain Node
// 22 stdlib only: fs + zlib). No browser is available in the grading sandbox
// (pinned node:22-slim image, no network), so the scene is rasterised
// pixel-by-pixel here and encoded as PNG by hand. Deterministic: same bytes
// every run.
//
// Usage: node main.ts   (writes $MAKEFUN_OUTPUT_DIR/entry.png, /output by
// default; falls back to ./output when /output cannot be created)

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';

const W = 1024;
const H = 1024;
const MAX_BYTES = 1_048_576;

type Color = [number, number, number, number]; // r, g, b, a (0..1)

// ---------------------------------------------------------------- utilities
const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 974634211)) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967295;
}

function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbm(x: number, y: number, seed: number): number {
  return vnoise(x, y, seed) * 0.65 + vnoise(x * 2.13 + 7.7, y * 2.13 + 3.1, seed + 5) * 0.35;
}

// ---------------------------------------------------------------- framebuffer
const buf = new Uint8ClampedArray(W * H * 4);

function blend(x: number, y: number, r: number, g: number, b: number, a: number): void {
  const xi = x | 0;
  const yi = y | 0;
  if (xi < 0 || yi < 0 || xi >= W || yi >= H || a <= 0) return;
  if (a > 1) a = 1;
  const i = (yi * W + xi) * 4;
  const ia = 1 - a;
  buf[i] = r * a + buf[i] * ia;
  buf[i + 1] = g * a + buf[i + 1] * ia;
  buf[i + 2] = b * a + buf[i + 2] * ia;
  buf[i + 3] = 255;
}

function mix(c1: Color, c2: Color, t: number): Color {
  return [
    lerp(c1[0], c2[0], t),
    lerp(c1[1], c2[1], t),
    lerp(c1[2], c2[2], t),
    lerp(c1[3], c2[3], t),
  ];
}

// Soft-edged disc; colorFn(t) maps 0 (centre) .. 1 (rim) to a colour.
function disc(cx: number, cy: number, r: number, colorFn: (t: number) => Color, soft = 2): void {
  const x0 = Math.max(0, Math.floor(cx - r - soft));
  const x1 = Math.min(W - 1, Math.ceil(cx + r + soft));
  const y0 = Math.max(0, Math.floor(cy - r - soft));
  const y1 = Math.min(H - 1, Math.ceil(cy + r + soft));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + soft) continue;
      const cov = clamp((r + soft * 0.5 - d) / soft, 0, 1);
      const c = colorFn(clamp(d / r, 0, 1));
      blend(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

function solidDisc(cx: number, cy: number, r: number, c: Color, soft = 2): void {
  disc(cx, cy, r, () => c, soft);
}

// Wobbly-edged blob (fried-egg white): radius modulated by angle.
function blob(
  cx: number, cy: number, r: number,
  wobble: (ang: number) => number,
  colorFn: (t: number, ang: number) => Color,
  soft = 3,
): void {
  const x0 = Math.max(0, Math.floor(cx - r * 1.25));
  const x1 = Math.min(W - 1, Math.ceil(cx + r * 1.25));
  const y0 = Math.max(0, Math.floor(cy - r * 1.25));
  const y1 = Math.min(H - 1, Math.ceil(cy + r * 1.25));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      const edge = r * (1 + wobble(ang));
      if (d > edge + soft) continue;
      const cov = clamp((edge + soft * 0.5 - d) / soft, 0, 1);
      const c = colorFn(clamp(d / edge, 0, 1), ang);
      blend(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

function distToSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

// Polyline stroke with round caps.
function stroke(points: Array<[number, number]>, width: number, c: Color, soft = 2): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const pad = width / 2 + soft + 1;
  const x0 = Math.max(0, Math.floor(minX - pad));
  const x1 = Math.min(W - 1, Math.ceil(maxX + pad));
  const y0 = Math.max(0, Math.floor(minY - pad));
  const y1 = Math.min(H - 1, Math.ceil(maxY + pad));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let d = Infinity;
      for (let s = 0; s < points.length - 1; s++) {
        const dd = distToSeg(x, y, points[s][0], points[s][1], points[s + 1][0], points[s + 1][1]);
        if (dd < d) d = dd;
      }
      if (d > width / 2 + soft) continue;
      const cov = clamp((width / 2 + soft * 0.5 - d) / soft, 0, 1);
      blend(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

// Arc polyline helper: points along a circle arc.
function arcPoints(cx: number, cy: number, r: number, a0: number, a1: number, steps = 24): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

// Arc with a wavy radius, so drizzles look hand-poured, not compass-drawn.
function wavyArcPoints(cx: number, cy: number, r: number, a0: number, a1: number, amp: number, freq: number, phase: number, steps = 32): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    const rr = r + Math.sin(a * freq + phase) * amp;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return pts;
}

// Rotated rounded rectangle (toast soldier), drawn via signed distance.
function roundRect(cx: number, cy: number, w: number, h: number, rad: number, angle: number, c: Color, soft = 2): void {
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  const ext = Math.hypot(w, h) / 2 + soft + 2;
  const x0 = Math.max(0, Math.floor(cx - ext));
  const x1 = Math.min(W - 1, Math.ceil(cx + ext));
  const y0 = Math.max(0, Math.floor(cy - ext));
  const y1 = Math.min(H - 1, Math.ceil(cy + ext));
  const hw = w / 2;
  const hh = h / 2;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      const qx = Math.abs(lx) - (hw - rad);
      const qy = Math.abs(ly) - (hh - rad);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const d = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - rad;
      if (d > soft) continue;
      const cov = clamp((soft * 0.5 - d) / soft, 0, 1);
      blend(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

// ---------------------------------------------------------------- the scene
// detail scales the texture density (1 = full); lowered only if the PNG
// would otherwise bust the 1 MiB gate, so the picture stays the same dish.
function drawScene(detail: number): void {
  const rng = mulberry32(20261206);

  // 1) Warm walnut table.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const n = fbm(x * 0.008, y * 0.008, 11) * 0.5 + fbm(x * 0.03 + 40, y * 0.03, 23) * 0.5;
      const base = 0.32 + n * 0.22;
      let r = 116 * base * 2.1;
      let g = 76 * base * 2.1;
      let b = 46 * base * 2.1;
      // plank seams
      const seam = Math.abs(((x + 60) % 210) - 105);
      if (seam < 1.6) {
        r *= 0.72;
        g *= 0.72;
        b *= 0.72;
      }
      // warm light from top-left
      const dl = Math.hypot(x - 300, y - 220) / 900;
      const light = Math.max(0, 1 - dl) * 0.35;
      r = lerp(r, 255, light * 0.45);
      g = lerp(g, 225, light * 0.4);
      b = lerp(b, 180, light * 0.35);
      const i = (y * W + x) * 4;
      buf[i] = clamp(r, 0, 255);
      buf[i + 1] = clamp(g, 0, 255);
      buf[i + 2] = clamp(b, 0, 255);
      buf[i + 3] = 255;
    }
  }

  const CX = 512;
  const CY = 512;

  // 2) Plate shadow, then the plate.
  disc(CX + 16, CY + 22, 452, () => [20, 10, 4, 0.42], 26);
  disc(CX, CY, 445, (t) => {
    const c = mix([252, 247, 236, 1], [232, 220, 196, 1], smoothstep(0.55, 1, t));
    return c;
  }, 3);
  // rim ring + thin gold line
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = Math.hypot(x - CX, y - CY);
      if (d > 396 && d < 402) blend(x, y, 196, 164, 110, 0.55);
      if (d > 438 && d < 441) blend(x, y, 214, 196, 168, 0.7);
    }
  }

  // 3) Golden turmeric fried-rice ring.
  {
    const rOut = 342;
    const rIn = 148;
    const x0 = CX - rOut - 4;
    const x1 = CX + rOut + 4;
    const y0 = CY - rOut - 4;
    const y1 = CY + rOut + 4;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - CX, y - CY);
        if (d < rIn || d > rOut) continue;
        const edge = smoothstep(rOut - 6, rOut - 26, d) * smoothstep(rIn, rIn + 14, d);
        const n = fbm(x * 0.045, y * 0.045, 31);
        const grain = hash2(x >> 1, y >> 1, 77);
        let r = lerp(214, 248, n);
        let g = lerp(138, 196, n);
        let b = lerp(28, 96, n);
        if (detail >= 0.8) {
          if (grain > 0.93) {
            r = 255;
            g = 224;
            b = 138; // bright grain highlight
          } else if (grain < 0.06) {
            r = 190;
            g = 120;
            b = 30; // toasted crisp bit
          }
        }
        // crispier, darker toward the outer rim
        const crisp = smoothstep(rOut - 40, rOut - 2, d) * 0.35;
        r = lerp(r, 150, crisp);
        g = lerp(g, 88, crisp);
        b = lerp(b, 16, crisp);
        blend(x, y, r, g, b, edge);
      }
    }
    // peas + diced carrot folded through the rice
    for (let i = 0; i < 14; i++) {
      const a = rng() * Math.PI * 2;
      const rr = 175 + rng() * 145;
      const px = CX + Math.cos(a) * rr;
      const py = CY + Math.sin(a) * rr;
      solidDisc(px, py, 6 + rng() * 2.5, [86, 148, 52, 1], 1.5);
      solidDisc(px - 1.5, py - 1.5, 2.2, [150, 205, 90, 0.9], 1);
    }
    for (let i = 0; i < 11; i++) {
      const a = rng() * Math.PI * 2;
      const rr = 180 + rng() * 140;
      const px = CX + Math.cos(a) * rr;
      const py = CY + Math.sin(a) * rr;
      roundRect(px, py, 9 + rng() * 4, 8 + rng() * 3, 2.5, rng() * Math.PI, [232, 110, 32, 1], 1.5);
    }
    // distinct rice grains: hundreds of small golden kernels
    const grainPalette: Array<Color> = [
      [255, 233, 168, 0.9],
      [250, 214, 120, 0.9],
      [240, 190, 80, 0.9],
      [226, 164, 52, 0.9],
      [255, 244, 200, 0.9],
      [206, 138, 32, 0.9],
    ];
    for (let i = 0; i < Math.round(850 * detail); i++) {
      const a = rng() * Math.PI * 2;
      const rr = 158 + rng() * 175;
      const px = CX + Math.cos(a) * rr;
      const py = CY + Math.sin(a) * rr;
      const c = grainPalette[(rng() * grainPalette.length) | 0];
      roundRect(px, py, 7 + rng() * 5, 3.2 + rng() * 1.8, 1.8, rng() * Math.PI, c, 1.2);
    }
  }

  // 4) Toast soldiers, leaning on the plate's lower-right rim.
  roundRect(798, 748, 168, 60, 14, -0.62, [146, 94, 30, 1], 3);
  roundRect(798, 748, 152, 46, 10, -0.62, [242, 192, 74, 1], 2);
  roundRect(700, 812, 168, 60, 14, -0.5, [146, 94, 30, 1], 3);
  roundRect(700, 812, 152, 46, 10, -0.5, [238, 186, 66, 1], 2);
  // butter gloss on the toast
  stroke([[742, 716], [838, 758]], 12, [255, 233, 168, 0.75], 4);
  stroke([[648, 782], [742, 822]], 12, [255, 233, 168, 0.7], 4);
  // toast speckle
  for (let i = 0; i < 26; i++) {
    const t = rng();
    const along = -70 + t * 140;
    const across = (rng() - 0.5) * 34;
    const ca = Math.cos(-0.62);
    const sa = Math.sin(-0.62);
    const px = 798 + along * ca - across * sa;
    const py = 748 + along * sa + across * ca;
    solidDisc(px, py, 1.6 + rng() * 1.8, [176, 118, 40, 0.55], 1);
  }

  // 5) The egg: crispy golden lace, then the white, then the yolk sun.
  blob(CX + 6, CY + 4, 172, (ang) => 0.05 * Math.sin(3 * ang + 1.2) + 0.03 * Math.sin(7 * ang + 4.0), () => [214, 158, 74, 1], 4);
  blob(
    CX, CY, 162,
    (ang) => 0.045 * Math.sin(3 * ang + 1.2) + 0.028 * Math.sin(7 * ang + 4.0) + 0.02 * Math.sin(11 * ang + 2.0),
    (t) => {
      const c = mix([255, 253, 246, 1], [243, 233, 208, 1], smoothstep(0.55, 1, t));
      return c;
    },
    4,
  );
  // a few browned bubbles on the white
  for (let i = 0; i < 9; i++) {
    const a = rng() * Math.PI * 2;
    const rr = 120 + rng() * 38;
    solidDisc(CX + Math.cos(a) * rr, CY + Math.sin(a) * rr, 2 + rng() * 2.4, [196, 138, 58, 0.5], 1);
  }
  // yolk: glossy molten sun
  disc(CX, CY - 4, 84, (t) => {
    if (t < 0.35) return [255, 196, 32, 1];
    if (t < 0.7) return mix([255, 178, 20, 1], [245, 128, 0, 1], (t - 0.35) / 0.35);
    return mix([245, 128, 0, 1], [214, 92, 0, 1], (t - 0.7) / 0.3);
  }, 3);
  // yolk drip: a runny bead escaping down-right
  blob(CX + 78, CY + 52, 26, (ang) => 0.12 * Math.sin(2 * ang + 0.6), (t) => {
    if (t < 0.4) return [255, 186, 24, 1];
    return [240, 120, 0, 1];
  }, 3);
  stroke([[CX + 62, CY + 34], [CX + 74, CY + 46]], 16, [248, 150, 8, 1], 4);
  // specular highlight on the yolk
  disc(CX - 26, CY - 30, 26, (t) => [255, 255, 255, 0.85 * (1 - t)], 6);
  solidDisc(CX - 30, CY - 34, 7, [255, 255, 255, 0.95], 2);
  // soft shadow under the yolk
  stroke(arcPoints(CX, CY - 4, 86, Math.PI * 0.15, Math.PI * 0.85), 7, [120, 50, 0, 0.28], 5);

  // 6) Chilli-oil drizzle across the rice (glossy red ribbons + droplets).
  stroke(wavyArcPoints(CX, CY, 258, Math.PI * 1.05, Math.PI * 1.75, 9, 5, 0.7), 11, [178, 38, 0, 0.95], 3);
  stroke(wavyArcPoints(CX, CY, 258, Math.PI * 1.08, Math.PI * 1.72, 9, 5, 0.7), 4, [255, 106, 42, 0.9], 2);
  stroke(wavyArcPoints(CX, CY, 292, Math.PI * 0.08, Math.PI * 0.62, 9, 5, 2.2), 10, [178, 38, 0, 0.95], 3);
  stroke(wavyArcPoints(CX, CY, 292, Math.PI * 0.12, Math.PI * 0.58, 9, 5, 2.2), 4, [255, 106, 42, 0.9], 2);
  stroke(wavyArcPoints(CX, CY, 214, Math.PI * 0.62, Math.PI * 0.95, 8, 5, 4.1), 9, [178, 38, 0, 0.95], 3);
  for (let i = 0; i < 6; i++) {
    const a = rng() * Math.PI * 2;
    const rr = 200 + rng() * 110;
    const px = CX + Math.cos(a) * rr;
    const py = CY + Math.sin(a) * rr;
    solidDisc(px, py, 4.5 + rng() * 4, [190, 44, 0, 0.95], 2);
    solidDisc(px - 1.5, py - 1.5, 1.6, [255, 140, 80, 0.95], 1);
  }

  // 7) Scallion ribbons, crispy shallots, pickled red onion.
  const scallion = (cx: number, cy: number, r: number, a0: number, a1: number): void => {
    const pts = wavyArcPoints(cx, cy, r, a0, a1, 4, 6, 1.3);
    stroke(pts, 5.5, [74, 158, 58, 1], 2);
    stroke(pts, 2, [140, 193, 66, 1], 1.5);
  };
  scallion(CX, CY, 238, Math.PI * 1.15, Math.PI * 1.45);
  scallion(CX, CY, 300, Math.PI * 1.3, Math.PI * 1.62);
  scallion(CX, CY, 226, Math.PI * 0.18, Math.PI * 0.5);
  scallion(CX, CY, 316, Math.PI * 0.75, Math.PI * 1.0);
  scallion(CX, CY, 186, Math.PI * 1.7, Math.PI * 1.95);
  for (let i = 0; i < 12; i++) {
    const a = rng() * Math.PI * 2;
    const rr = 185 + rng() * 135;
    const px = CX + Math.cos(a) * rr;
    const py = CY + Math.sin(a) * rr;
    roundRect(px, py, 10 + rng() * 8, 5 + rng() * 3, 2.5, rng() * Math.PI, [172, 106, 26, 0.95], 1.5);
    solidDisc(px - 2, py - 1, 1.6, [232, 178, 92, 0.9], 1);
  }
  // pickled red onion arcs, left side
  stroke(arcPoints(CX, CY, 268, Math.PI * 0.82, Math.PI * 1.02), 6, [216, 106, 138, 1], 2);
  stroke(arcPoints(CX, CY, 268, Math.PI * 0.84, Math.PI * 1.0), 2.5, [240, 160, 184, 1], 1.5);
  stroke(arcPoints(CX, CY, 282, Math.PI * 0.88, Math.PI * 1.08), 5, [216, 106, 138, 1], 2);
  // micro-herb leaves near the yolk
  for (let i = 0; i < 7; i++) {
    const a = 0.3 + i * 0.85 + rng() * 0.3;
    const px = CX + Math.cos(a) * 108;
    const py = CY + Math.sin(a) * 108;
    disc(px, py, 5.5, () => [58, 140, 52, 1], 1.5);
    disc(px - 1, py - 1, 2.2, () => [120, 190, 80, 1], 1);
  }

  // 8) Steam: soft translucent wisps rising off the hot plate.
  const steam = (bx: number, top: number, bottom: number, amp: number, phase: number): void => {
    for (let y = bottom; y >= top; y -= 2) {
      const t = (bottom - y) / (bottom - top);
      const x = bx + Math.sin(y * 0.02 + phase) * amp * (0.4 + t);
      const w = 10 + t * 12;
      const a = 0.05 * (1 - t) + 0.015;
      disc(x, y, w, () => [255, 255, 255, a], 14);
    }
  };
  steam(468, 180, 335, 26, 0.4);
  steam(516, 165, 325, 28, 2.1);
  steam(562, 185, 335, 24, 4.0);

  // 9) Warm light + gentle vignette so the plate pops.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const d = Math.hypot(x - CX, y - CY) / 720;
      const vig = 1 - 0.16 * smoothstep(0.62, 1.05, d);
      buf[i] = clamp(buf[i] * vig, 0, 255);
      buf[i + 1] = clamp(buf[i + 1] * vig, 0, 255);
      buf[i + 2] = clamp(buf[i + 2] * vig, 0, 255);
    }
  }
}

// ---------------------------------------------------------------- PNG encode
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  dv.setUint32(8 + data.length, crc);
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function encodePng(): Uint8Array {
  // Per-row filter selection (None/Sub/Up/Avg/Paeth), smallest residual wins.
  const stride = W * 3;
  const raw = new Uint8Array((stride + 1) * H);
  const prev = new Uint8Array(stride);
  for (let y = 0; y < H; y++) {
    const row = new Uint8Array(stride);
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      row[x * 3] = buf[i];
      row[x * 3 + 1] = buf[i + 1];
      row[x * 3 + 2] = buf[i + 2];
    }
    let bestFilter = 0;
    let bestScore = Infinity;
    let best: Uint8Array = row;
    for (let f = 0; f <= 4; f++) {
      const filtered = new Uint8Array(stride);
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const left = i >= 3 ? row[i - 3] : 0;
        const up = prev[i];
        const upLeft = i >= 3 ? prev[i - 3] : 0;
        let v: number;
        if (f === 0) v = row[i];
        else if (f === 1) v = row[i] - left;
        else if (f === 2) v = row[i] - up;
        else if (f === 3) v = row[i] - ((left + up) >> 1);
        else v = row[i] - paeth(left, up, upLeft);
        filtered[i] = v & 0xff;
        const s = v & 0xff;
        score += s < 128 ? s : 256 - s;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
        best = filtered;
      }
    }
    const off = y * (stride + 1);
    raw[off] = bestFilter;
    raw.set(best, off + 1);
    prev.set(row);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W);
  dv.setUint32(4, H);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  const idat = deflateSync(raw, { level: 9 });
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------------------------------------------------------------- validation
function validatePng(path: string): void {
  const data = readFileSync(path);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (data[i] !== sig[i]) throw new Error(`not a PNG: bad signature byte ${i}`);
  }
  if (data.length < 33) throw new Error('not a PNG: file too short for IHDR');
  if (data.toString('ascii', 12, 16) !== 'IHDR') throw new Error('not a PNG: first chunk is not IHDR');
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width !== W || height !== H) {
    throw new Error(`entry.png is ${width}x${height}, expected ${W}x${H}`);
  }
  if (data.length > MAX_BYTES) {
    throw new Error(`entry.png is ${data.length} bytes, over the 1 MiB cap`);
  }
}

// ---------------------------------------------------------------- main
function main(): void {
  // Adaptive size guard: if the full-detail render busts the 1 MiB gate,
  // re-render with less texture until it fits (same dish, fewer grains).
  let png: Uint8Array | null = null;
  for (const detail of [1, 0.6, 0.35]) {
    buf.fill(0);
    drawScene(detail);
    const attempt = encodePng();
    if (attempt.length <= MAX_BYTES) {
      png = attempt;
      break;
    }
    console.log(`oversize at detail ${detail}: ${attempt.length} bytes, retrying with less texture`);
  }
  if (png === null || png.length > MAX_BYTES) {
    throw new Error('entry.png still over the 1 MiB cap at minimum detail');
  }
  let outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  try {
    mkdirSync(outDir, { recursive: true });
  } catch {
    outDir = join(process.cwd(), 'output');
    mkdirSync(outDir, { recursive: true });
  }
  const outPath = join(outDir, 'entry.png');
  writeFileSync(outPath, png);
  validatePng(outPath);
  console.log(`wrote ${outPath} (${png.length} bytes, ${W}x${H})`);
}

main();
