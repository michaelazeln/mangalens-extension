/**
 * Message handler shared by the Web Worker and the main-thread fallback.
 */
import type { RGB } from '../shared/types';
import type { Mask, RGBAImage } from './img';
import { inpaintCrop, PageEngine, type CleanItem, type RefineRequest } from './pageEngine';

export type EngineRequest =
  | { op: 'init'; page: string; w: number; h: number; buffer: ArrayBuffer }
  | { op: 'refine'; page: string; reqs: RefineRequest[] }
  | { op: 'clean'; page: string; items: CleanItem[]; budgetMs?: number }
  | { op: 'apply'; page: string; patch: { x: number; y: number; w: number; h: number; data: Uint8ClampedArray } }
  | { op: 'inpaint'; w: number; h: number; buffer: ArrayBuffer; hole: Uint8Array; method: 'patchmatch' | 'pushpull' | 'fill'; fill?: RGB }
  | { op: 'release'; page: string }
  | { op: 'warmup' }
  | { op: 'encode'; bitmap: ImageBitmap; type: string; quality?: number }
  | { op: 'ping' };

const pages = new Map<string, PageEngine>();

function collectTransfers(obj: unknown, out: Set<ArrayBuffer>, depth = 0) {
  if (!obj || depth > 6) return;
  if (ArrayBuffer.isView(obj)) {
    const b = (obj as ArrayBufferView).buffer;
    if (b instanceof ArrayBuffer) out.add(b);
    return;
  }
  if (Array.isArray(obj)) for (const v of obj) collectTransfers(v, out, depth + 1);
  else if (typeof obj === 'object') for (const v of Object.values(obj as object)) collectTransfers(v, out, depth + 1);
}

export function engineHandle(msg: EngineRequest): { result: unknown; transfer: ArrayBuffer[] } {
  switch (msg.op) {
    case 'ping':
      return { result: 'pong', transfer: [] };
    case 'warmup':
      warmup();
      return { result: true, transfer: [] };
    case 'encode':
      throw new Error('encode runs in the worker only');
    case 'init': {
      const img: RGBAImage = { w: msg.w, h: msg.h, data: new Uint8ClampedArray(msg.buffer) };
      pages.set(msg.page, new PageEngine(img));
      return { result: true, transfer: [] };
    }
    case 'release':
      pages.delete(msg.page);
      return { result: true, transfer: [] };
    case 'refine': {
      const eng = pages.get(msg.page);
      if (!eng) throw new Error('page not initialised');
      const res = eng.refine(msg.reqs);
      // interiors are shared between joined regions; copy so each can be transferred
      const out = res.map((r) => ({
        ...r,
        interior: r.interior ? copyMask(r.interior) : null,
        mask: copyMask(r.mask),
      }));
      const t = new Set<ArrayBuffer>();
      collectTransfers(out, t);
      return { result: out, transfer: [...t] };
    }
    case 'clean': {
      const eng = pages.get(msg.page);
      if (!eng) throw new Error('page not initialised');
      const patches = eng.clean(msg.items, msg.budgetMs);
      const t = new Set<ArrayBuffer>();
      collectTransfers(patches, t);
      return { result: patches, transfer: [...t] };
    }
    case 'apply': {
      const eng = pages.get(msg.page);
      if (eng) eng.applyPatch(msg.patch);
      return { result: true, transfer: [] };
    }
    case 'inpaint': {
      const img: RGBAImage = { w: msg.w, h: msg.h, data: new Uint8ClampedArray(msg.buffer) };
      const out = inpaintCrop(img, msg.hole, msg.method, msg.fill);
      return { result: { w: out.w, h: out.h, data: out.data }, transfer: [out.data.buffer as ArrayBuffer] };
    }
  }
}

/**
 * Run bubble detection and every cleaning method once on a tiny synthetic page, so the JIT has
 * compiled the hot paths before the first real page arrives (saves ~100-200 ms on page one).
 */
function warmup() {
  // a small colour page: a speech bubble, a sound effect over screentone, and a glowing caption
  // on a dark sky, so every path (bubbles, colour lettering, glow, grain, patch synthesis) is hot
  const W = 240, H = 240;
  const data = new Uint8ClampedArray(W * H * 4);
  const put = (x: number, y: number, r: number, g: number, b: number) => {
    const j = (y * W + x) * 4;
    data[j] = r;
    data[j + 1] = g;
    data[j + 2] = b;
    data[j + 3] = 255;
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (y < 150) {
        const v = ((x >> 2) + (y >> 2)) % 2 ? 205 : 165; // screentone
        const dx = (x - 62) / 48, dy = (y - 60) / 36;
        const r = dx * dx + dy * dy;
        const px = r < 0.86 ? 255 : r < 1 ? 0 : v; // bubble with outline
        put(x, y, px, px, px - (r >= 1 ? 30 : 0));
      } else {
        // night sky with a few stars
        const star = (x * 7 + y * 13) % 97 === 0;
        put(x, y, star ? 230 : 12, star ? 230 : 30 + (y - 150) / 6, star ? 240 : 60 + (y - 150) / 4);
      }
    }
  const ink = (x0: number, y0: number, w: number, h: number, c: [number, number, number]) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(x, y, c[0], c[1], c[2]);
  };
  for (let i = 0; i < 4; i++) ink(40 + i * 11, 52, 6, 16, [10, 10, 10]);
  for (let i = 0; i < 3; i++) ink(142 + i * 14, 108, 9, 22, [250, 220, 40]);
  // glowing caption: cyan bars with a soft blue halo
  for (let i = 0; i < 5; i++) {
    const x0 = 40 + i * 32, y0 = 185;
    for (let y = y0 - 8; y < y0 + 26; y++)
      for (let x = x0 - 8; x < x0 + 22; x++) {
        const dx = x < x0 ? x0 - x : x >= x0 + 14 ? x - x0 - 13 : 0, dy = y < y0 ? y0 - y : y >= y0 + 18 ? y - y0 - 17 : 0;
        const d = Math.max(dx, dy);
        if (d === 0) put(x, y, 120, 220, 250);
        else if (d < 8) {
          const j = (y * W + x) * 4, a = 0.6 * (1 - d / 8);
          put(x, y, data[j] * (1 - a) + 40 * a, data[j + 1] * (1 - a) + 150 * a, data[j + 2] * (1 - a) + 255 * a);
        }
      }
  }
  const eng = new PageEngine({ w: W, h: H, data });
  const boxes = { a: { x: 36, y: 48, w: 52, h: 24 }, b: { x: 138, y: 104, w: 46, h: 30 }, c: { x: 38, y: 183, w: 160, h: 22 } };
  const res = eng.refine([
    { id: 'a', box: boxes.a, kind: 'dialogue', vertical: false, avoid: [boxes.b, boxes.c] },
    { id: 'b', box: boxes.b, kind: 'sfx', vertical: false, avoid: [boxes.a, boxes.c] },
    { id: 'c', box: boxes.c, kind: 'narration', vertical: false, avoid: [boxes.a, boxes.b] },
  ]);
  // (cheap methods only: patch synthesis gets one small, budgeted run)
  const a = res.find((r) => r.id === 'a');
  if (a) eng.clean([{ id: 'a', mask: a.mask, bg: 'flat', fill: a.fill, closed: a.closed }], 40);
  const b = res.find((r) => r.id === 'b');
  if (b) {
    eng.clean([{ id: 'b2', mask: b.mask, bg: 'art', fill: [0, 0, 0], closed: false, method: 'pushpull' }], 40);
    // a tiny hole is enough to compile patch synthesis
    const tiny = { x: 150, y: 112, w: 10, h: 10, data: new Uint8Array(100).fill(1) };
    eng.clean([{ id: 'b3', mask: tiny, bg: 'art', fill: [0, 0, 0], closed: false, method: 'patchmatch' }], 20);
  }
  const c = res.find((r) => r.id === 'c');
  if (c) eng.clean([{ id: 'c2', mask: c.mask, bg: 'gradient', fill: c.fill, closed: false }], 40);
}

function copyMask(m: Mask): Mask {
  return { x: m.x, y: m.y, w: m.w, h: m.h, data: new Uint8Array(m.data) };
}
