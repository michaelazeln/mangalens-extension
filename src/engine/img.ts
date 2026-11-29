import type { Rect, RGB } from '../shared/types';

/** Plain RGBA image buffer (works in workers, node tests, and the page). */
export interface RGBAImage {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

/** Binary / soft mask positioned in image coordinates. */
export interface Mask {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 0 = off; 1..255 = on (soft masks use the full range) */
  data: Uint8Array;
}

export function newMask(r: Rect): Mask {
  return { x: r.x, y: r.y, w: r.w, h: r.h, data: new Uint8Array(Math.max(0, r.w * r.h)) };
}

export function rectIntersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

export function rectUnion(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function rectArea(r: Rect | null | undefined): number {
  return r ? Math.max(0, r.w) * Math.max(0, r.h) : 0;
}

export function rectIoU(a: Rect, b: Rect): number {
  const i = rectIntersect(a, b);
  if (!i) return 0;
  const ia = rectArea(i);
  return ia / (rectArea(a) + rectArea(b) - ia);
}

/** fraction of `a` covered by `b` */
export function rectCoverage(a: Rect, b: Rect): number {
  const i = rectIntersect(a, b);
  return i ? rectArea(i) / Math.max(1, rectArea(a)) : 0;
}

export function expandRect(r: Rect, dx: number, dy = dx): Rect {
  return { x: r.x - dx, y: r.y - dy, w: r.w + 2 * dx, h: r.h + 2 * dy };
}

export function clampRect(r: Rect, w: number, h: number): Rect {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const x2 = Math.min(w, Math.ceil(r.x + r.w));
  const y2 = Math.min(h, Math.ceil(r.y + r.h));
  return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) };
}

export function rectCenter(r: Rect) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function distToRect(px: number, py: number, r: Rect): number {
  const dx = Math.max(r.x - px, 0, px - (r.x + r.w));
  const dy = Math.max(r.y - py, 0, py - (r.y + r.h));
  return Math.hypot(dx, dy);
}

export function lumaPlane(img: RGBAImage): Uint8Array {
  const { w, h, data } = img;
  const out = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    out[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  }
  return out;
}

export function isGrayscale(img: RGBAImage, sampleStep = 7): boolean {
  const { data } = img;
  let colored = 0;
  let n = 0;
  for (let j = 0; j < data.length; j += 4 * sampleStep) {
    const r = data[j], g = data[j + 1], b = data[j + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx - mn > 24) colored++;
    n++;
  }
  return colored / Math.max(1, n) < 0.02;
}

export function cropImage(img: RGBAImage, r: Rect): RGBAImage {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y;
    if (sy < 0 || sy >= img.h) continue;
    const srcStart = (sy * img.w + r.x) * 4;
    out.set(img.data.subarray(srcStart, srcStart + r.w * 4), y * r.w * 4);
  }
  return { w: r.w, h: r.h, data: out };
}

export function pasteImage(dst: RGBAImage, src: RGBAImage, x: number, y: number, mask?: Mask) {
  for (let yy = 0; yy < src.h; yy++) {
    const dy = y + yy;
    if (dy < 0 || dy >= dst.h) continue;
    for (let xx = 0; xx < src.w; xx++) {
      const dx = x + xx;
      if (dx < 0 || dx >= dst.w) continue;
      if (mask) {
        const mx = dx - mask.x, my = dy - mask.y;
        if (mx < 0 || my < 0 || mx >= mask.w || my >= mask.h || !mask.data[my * mask.w + mx]) continue;
      }
      const si = (yy * src.w + xx) * 4;
      const di = (dy * dst.w + dx) * 4;
      dst.data[di] = src.data[si];
      dst.data[di + 1] = src.data[si + 1];
      dst.data[di + 2] = src.data[si + 2];
      dst.data[di + 3] = src.data[si + 3];
    }
  }
}

export function colorDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number) {
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  // weighted to roughly follow perceived differences
  return Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11) * 1.0;
}

export function rgbToHex(c: RGB): string {
  return '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}

export function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex.trim());
  if (!m) {
    const s = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex.trim());
    if (s) return [parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16), parseInt(s[3] + s[3], 16)];
    return [0, 0, 0];
  }
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

export function lumaOf(c: RGB) {
  return (c[0] * 77 + c[1] * 150 + c[2] * 29) >> 8;
}

/** Bounding box of non-zero mask pixels in image coordinates, or null. */
export function maskBounds(m: Mask): Rect | null {
  let x0 = m.w, y0 = m.h, x1 = -1, y1 = -1;
  for (let y = 0; y < m.h; y++) {
    const row = y * m.w;
    for (let x = 0; x < m.w; x++) {
      if (m.data[row + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: m.x + x0, y: m.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function maskCount(m: Mask): number {
  let n = 0;
  for (let i = 0; i < m.data.length; i++) if (m.data[i]) n++;
  return n;
}

/** Re-crop a mask to its bounds (+pad), returns null when empty. */
export function trimMask(m: Mask, pad = 0, limitW = Infinity, limitH = Infinity): Mask | null {
  const b = maskBounds(m);
  if (!b) return null;
  const r = clampRect(expandRect(b, pad), limitW, limitH);
  const out = newMask(r);
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y - m.y;
    if (sy < 0 || sy >= m.h) continue;
    for (let x = 0; x < r.w; x++) {
      const sx = r.x + x - m.x;
      if (sx < 0 || sx >= m.w) continue;
      out.data[y * r.w + x] = m.data[sy * m.w + sx];
    }
  }
  return out;
}

/** Square-structuring-element dilation via two separable passes (radius r). */
export function dilate(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src.slice();
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  // horizontal: sliding count
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let count = 0;
    for (let x = 0; x < Math.min(r, w); x++) if (src[row + x]) count++;
    for (let x = 0; x < w; x++) {
      const add = x + r;
      if (add < w && src[row + add]) count++;
      const rem = x - r - 1;
      if (rem >= 0 && src[row + rem]) count--;
      tmp[row + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y < Math.min(r, h); y++) if (tmp[y * w + x]) count++;
    for (let y = 0; y < h; y++) {
      const add = y + r;
      if (add < h && tmp[add * w + x]) count++;
      const rem = y - r - 1;
      if (rem >= 0 && tmp[rem * w + x]) count--;
      out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

/** Square erosion; pixels outside the array count as background (so borders erode too). */
export function erode(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src.slice();
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const left = new Int32Array(w);
  const up = new Int32Array(h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    // run length of consecutive "on" pixels ending at x (left) and starting at x (right)
    let run = 0;
    for (let x = 0; x < w; x++) {
      run = src[row + x] ? run + 1 : 0;
      left[x] = run;
    }
    run = 0;
    for (let x = w - 1; x >= 0; x--) {
      run = src[row + x] ? run + 1 : 0;
      tmp[row + x] = left[x] > r && run > r ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y < h; y++) {
      run = tmp[y * w + x] ? run + 1 : 0;
      up[y] = run;
    }
    run = 0;
    for (let y = h - 1; y >= 0; y--) {
      run = tmp[y * w + x] ? run + 1 : 0;
      out[y * w + x] = up[y] > r && run > r ? 1 : 0;
    }
  }
  return out;
}

/** Morphological closing that never adds pixels outside `limit` (if given). */
export function closeMask(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  // pad so the dilation has room, then crop back
  const pw = w + 2 * r, ph = h + 2 * r;
  const padded = new Uint8Array(pw * ph);
  for (let y = 0; y < h; y++) padded.set(src.subarray(y * w, y * w + w), (y + r) * pw + r);
  const c = erode(dilate(padded, pw, ph, r), pw, ph, r);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) out.set(c.subarray((y + r) * pw + r, (y + r) * pw + r + w), y * w);
  return out;
}

/** Round-ish dilation (diamond+square alternation approximates a disc). */
export function dilateRound(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  let cur = src;
  for (let i = 0; i < r; i++) {
    const out = new Uint8Array(w * h);
    const useSquare = i % 2 === 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = y * w + x;
        if (cur[k]) {
          out[k] = 1;
          continue;
        }
        let on = (x > 0 && cur[k - 1]) || (x < w - 1 && cur[k + 1]) || (y > 0 && cur[k - w]) || (y < h - 1 && cur[k + w]);
        if (!on && useSquare) {
          on = (x > 0 && y > 0 && cur[k - w - 1]) || (x < w - 1 && y > 0 && cur[k - w + 1]) || (x > 0 && y < h - 1 && cur[k + w - 1]) || (x < w - 1 && y < h - 1 && cur[k + w + 1]);
        }
        out[k] = on ? 1 : 0;
      }
    }
    cur = out;
  }
  return cur === src ? src.slice() : cur;
}

/**
 * Fill holes: pixels that are 0 and not connected (4-conn) to the border become 1.
 */
export function fillHoles(src: Uint8Array, w: number, h: number, seed: { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean } = {}): Uint8Array {
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (k: number) => {
    if (!src[k] && !outside[k]) {
      outside[k] = 1;
      stack.push(k);
    }
  };
  // borders that coincide with the image edge can be excluded: a bubble cut by the edge of the
  // image is still closed there, so glyphs touching that edge must count as holes
  const s = { top: true, bottom: true, left: true, right: true, ...seed };
  for (let x = 0; x < w; x++) {
    if (s.top) push(x);
    if (s.bottom) push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    if (s.left) push(y * w);
    if (s.right) push(y * w + w - 1);
  }
  if (!stack.length) {
    // nothing seeded (bubble fills the whole image): fall back to all borders
    for (let x = 0; x < w; x++) {
      push(x);
      push((h - 1) * w + x);
    }
  }
  while (stack.length) {
    const k = stack.pop()!;
    const x = k % w, y = (k / w) | 0;
    if (x > 0) push(k - 1);
    if (x < w - 1) push(k + 1);
    if (y > 0) push(k - w);
    if (y < h - 1) push(k + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/**
 * Grow `seed` outward, at most `maxR` steps (8-connected), into pixels where `ok(index)` holds.
 * Used for halos: soft edges, blur and glow around glyphs that a colour threshold misses.
 */
export function growMask(seed: Uint8Array, w: number, h: number, maxR: number, ok: (k: number) => boolean, maxSpread = Infinity): Uint8Array {
  const out = seed.slice();
  if (maxR <= 0) return out;
  let firstFront = 0;
  let front: Int32Array = new Int32Array(Math.min(seed.length, 1 << 16));
  let fn = 0;
  const push = (arr: Int32Array, n: number, k: number): [Int32Array, number] => {
    if (n >= arr.length) {
      const b = new Int32Array(arr.length * 2);
      b.set(arr);
      arr = b;
    }
    arr[n] = k;
    return [arr, n + 1];
  };
  // start from the seed's border pixels only
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (!seed[k]) continue;
      if ((x > 0 && !seed[k - 1]) || (x < w - 1 && !seed[k + 1]) || (y > 0 && !seed[k - w]) || (y < h - 1 && !seed[k + w])) [front, fn] = push(front, fn, k);
    }
  let next: Int32Array = new Int32Array(front.length);
  for (let step = 0; step < maxR && fn; step++) {
    let nn = 0;
    for (let q = 0; q < fn; q++) {
      const k = front[q];
      const x = k % w, y = (k / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const nk = yy * w + xx;
          if (out[nk] || !ok(nk)) continue;
          out[nk] = 1;
          [next, nn] = push(next, nn, nk);
        }
      }
    }
    // a halo is a thin layer around the glyphs; a front that keeps widening is running into
    // a region of similar colour (artwork), not a halo: undo that step and stop
    if (step === 0) firstFront = Math.max(nn, fn);
    else if (nn > firstFront * maxSpread) {
      for (let q = 0; q < nn; q++) out[next[q]] = 0;
      break;
    }
    const t = front;
    front = next;
    next = t.length >= front.length ? t : new Int32Array(front.length);
    fn = nn;
  }
  return out;
}

export interface Component {
  id: number;
  area: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  touchesBorder: boolean;
  sumX: number;
  sumY: number;
}

/**
 * Connected components labelling (8-connected) of a binary plane. Returns labels (0 = background)
 * and component stats. Uses an explicit stack to stay iterative.
 */
export function labelComponents(bin: Uint8Array, w: number, h: number, eight = true): { labels: Int32Array; comps: Component[] } {
  const labels = new Int32Array(w * h);
  const comps: Component[] = [];
  const stack = new Int32Array(w * h);
  let id = 0;
  for (let start = 0; start < bin.length; start++) {
    if (!bin[start] || labels[start]) continue;
    id++;
    const c: Component = { id, area: 0, x0: w, y0: h, x1: -1, y1: -1, touchesBorder: false, sumX: 0, sumY: 0 };
    let sp = 0;
    stack[sp++] = start;
    labels[start] = id;
    while (sp) {
      const k = stack[--sp];
      const x = k % w, y = (k / w) | 0;
      c.area++;
      c.sumX += x;
      c.sumY += y;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) c.touchesBorder = true;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if (!eight && dx && dy) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nk = ny * w + nx;
          if (bin[nk] && !labels[nk]) {
            labels[nk] = id;
            stack[sp++] = nk;
          }
        }
      }
    }
    comps.push(c);
  }
  return { labels, comps };
}

/** Median of a numeric array (mutates order). */
export function median(arr: number[]): number {
  if (!arr.length) return 0;
  arr.sort((a, b) => a - b);
  const m = arr.length >> 1;
  return arr.length % 2 ? arr[m] : (arr[m - 1] + arr[m]) / 2;
}

export function percentile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)));
  return s[i];
}
