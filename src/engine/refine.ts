/**
 * Local analysis of a detected text block: find the speech bubble (if any), build the
 * cleaning mask, classify the background and work out where translated text can go.
 */
import type { BgKind, LetterLook, Rect, RegionKind, RGB, ShapeProfile } from '../shared/types';
import { pushPullFill } from './fill';
import {
  clampRect,
  closeMask,
  colorDist,
  cropImage,
  dilate,
  erode,
  expandRect,
  fillHoles,
  growMask,
  labelComponents,
  lumaOf,
  type Component,
  maskBounds,
  newMask,
  rectArea,
  rectUnion,
  type Mask,
  type RGBAImage,
} from './img';

export interface RefineContext {
  img: RGBAImage;
  luma: Uint8Array;
  /** bubble interiors already found on this page (joined bubbles share one) */
  known?: { interior: Mask; fill: RGB; tol: number; bg: BgKind }[];
  /** black-and-white page: letters are told apart by brightness alone */
  gray?: boolean;
}

export interface RefineResult {
  textBox: Rect;
  closed: boolean;
  bubble: Rect | null;
  /** bubble interior (incl. text) — typesetting space; null when not in a bubble */
  interior: Mask | null;
  /** pixels to clean */
  mask: Mask;
  /** typesetting rectangle when there is no interior */
  area: Rect;
  bg: BgKind;
  fill: RGB;
  ink: RGB;
  glyphSize: number;
  /** measured style of lettering over art (null inside bubbles or when it can't be measured) */
  look: LetterLook | null;
}

const MAX_SEARCH = 420;

const inRects = (rs: Rect[], x: number, y: number) => {
  for (const a of rs) if (x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h) return true;
  return false;
};

/**
 * @param avoid boxes of the page's other text blocks: their pixels never count as this block's
 *              surroundings
 */
export function refineRegion(ctx: RefineContext, box0: Rect, kind: RegionKind, vertical = false, avoid: Rect[] = []): RefineResult {
  const { img } = ctx;
  const W = img.w, H = img.h;
  const pad = Math.max(2, Math.round(0.05 * Math.max(box0.w, box0.h)));
  const B = clampRect(expandRect(box0, pad), W, H);
  if (B.w < 3 || B.h < 3) {
    const m = newMask(B);
    m.data.fill(1);
    return {
      textBox: B,
      closed: false,
      bubble: null,
      interior: null,
      mask: m,
      area: B,
      bg: 'art',
      fill: [255, 255, 255],
      ink: [0, 0, 0],
      glyphSize: Math.min(B.w, B.h),
      look: null,
    };
  }
  const others = avoid.filter((a) => a.w > 0 && a.h > 0);
  if (kind !== 'sfx') {
    const b = findBubble(ctx, B, box0, vertical, others);
    if (b) return b;
  }
  return containedText(ctx, B, box0, kind, vertical, others);
}

/** Most common colour (quantised) in a rect and the fraction of pixels close to it. */
export function dominantColor(img: RGBAImage, r: Rect, tol = 34): { rgb: RGB; frac: number } {
  const bins = new Uint32Array(4096);
  const step = Math.max(1, Math.floor(Math.sqrt((r.w * r.h) / 20000)));
  let n = 0;
  for (let y = r.y; y < r.y + r.h; y += step) {
    for (let x = r.x; x < r.x + r.w; x += step) {
      const j = (y * img.w + x) * 4;
      bins[((img.data[j] >> 4) << 8) | ((img.data[j + 1] >> 4) << 4) | (img.data[j + 2] >> 4)]++;
      n++;
    }
  }
  let best = 0;
  for (let i = 1; i < 4096; i++) if (bins[i] > bins[best]) best = i;
  const cr = ((best >> 8) & 15) * 16 + 8, cg = ((best >> 4) & 15) * 16 + 8, cb = (best & 15) * 16 + 8;
  // refine: mean of pixels close to the bin centre
  let sr = 0, sg = 0, sb = 0, m = 0;
  for (let y = r.y; y < r.y + r.h; y += step) {
    for (let x = r.x; x < r.x + r.w; x += step) {
      const j = (y * img.w + x) * 4;
      if (colorDist(img.data[j], img.data[j + 1], img.data[j + 2], cr, cg, cb) <= tol) {
        sr += img.data[j];
        sg += img.data[j + 1];
        sb += img.data[j + 2];
        m++;
      }
    }
  }
  if (!m) return { rgb: [cr, cg, cb], frac: 0 };
  const rgb: RGB = [sr / m, sg / m, sb / m];
  // fraction close to the refined colour
  let close = 0;
  for (let y = r.y; y < r.y + r.h; y += step) {
    for (let x = r.x; x < r.x + r.w; x += step) {
      const j = (y * img.w + x) * 4;
      if (colorDist(img.data[j], img.data[j + 1], img.data[j + 2], rgb[0], rgb[1], rgb[2]) <= tol) close++;
    }
  }
  return { rgb, frac: close / Math.max(1, n) };
}

interface BubbleComponent {
  R: Rect;
  F: Uint8Array;
  compRect: Rect;
}

/** Flood the background-like component around the text, growing the window if it leaks. */
function floodBubble(img: RGBAImage, B: Rect, C: Rect, bg: RGB, tol: number): BubbleComponent | 'open' | null {
  const W = img.w, H = img.h;
  let ext = Math.min(MAX_SEARCH, Math.round(Math.max(B.w, B.h) * 1.3) + 16);
  for (let attempt = 0; attempt < 3; attempt++) {
    const S = clampRect(expandRect(B, ext), W, H);
    const sw = S.w, sh = S.h;
    const like = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      let j = ((S.y + y) * W + S.x) * 4;
      for (let x = 0; x < sw; x++, j += 4) {
        if (colorDist(img.data[j], img.data[j + 1], img.data[j + 2], bg[0], bg[1], bg[2]) <= tol) like[y * sw + x] = 1;
      }
    }
    const { labels, comps } = labelComponents(like, sw, sh, false);
    if (!comps.length) return null;
    // component with the most pixels in the centre area C
    const counts = new Map<number, number>();
    for (let y = C.y - S.y; y < C.y - S.y + C.h; y++) {
      for (let x = C.x - S.x; x < C.x - S.x + C.w; x++) {
        const l = labels[y * sw + x];
        if (l) counts.set(l, (counts.get(l) || 0) + 1);
      }
    }
    let bestLabel = 0, bestCount = 0;
    counts.forEach((c, l) => {
      if (c > bestCount) {
        bestCount = c;
        bestLabel = l;
      }
    });
    if (!bestLabel) return null;
    const comp = comps[bestLabel - 1];
    // closed? The component may touch the window border only where the window is clipped by the image edge.
    let leak = 0;
    for (let x = 0; x < sw; x++) {
      if (S.y > 0 && labels[x] === bestLabel) leak++;
      if (S.y + sh < H && labels[(sh - 1) * sw + x] === bestLabel) leak++;
    }
    for (let y = 0; y < sh; y++) {
      if (S.x > 0 && labels[y * sw] === bestLabel) leak++;
      if (S.x + sw < W && labels[y * sw + sw - 1] === bestLabel) leak++;
    }
    if (leak > 2) {
      // a component that already fills most of a huge window is page background, not a bubble
      if (comp.area > sw * sh * 0.55 || attempt === 2) return 'open';
      ext = Math.round(ext * 2.2);
      continue;
    }
    const compRect: Rect = { x: S.x + comp.x0, y: S.y + comp.y0, w: comp.x1 - comp.x0 + 1, h: comp.y1 - comp.y0 + 1 };
    const R = clampRect(expandRect(compRect, 2), W, H);
    const F = new Uint8Array(R.w * R.h);
    for (let y = 0; y < R.h; y++) {
      const sy = R.y + y - S.y;
      if (sy < 0 || sy >= sh) continue;
      for (let x = 0; x < R.w; x++) {
        const sx = R.x + x - S.x;
        if (sx < 0 || sx >= sw) continue;
        if (labels[sy * sw + sx] === bestLabel) F[y * R.w + x] = 1;
      }
    }
    return { R, F, compRect };
  }
  return 'open';
}

function findBubble(ctx: RefineContext, B: Rect, box0: Rect, vertical: boolean, avoid: Rect[]): RefineResult | null {
  const { img } = ctx;
  const W = img.w, H = img.h;
  const inset = Math.round(Math.min(B.w, B.h) * 0.15);
  const C = { x: B.x + inset, y: B.y + inset, w: Math.max(1, B.w - 2 * inset), h: Math.max(1, B.h - 2 * inset) };

  // Reuse an interior found for another region (joined / shared bubbles)
  let reused: { interior: Mask; fill: RGB; tol: number; bg: BgKind } | null = null;
  if (ctx.known) {
    for (const k of ctx.known) {
      const m = k.interior;
      let inside = 0, total = 0;
      for (let y = C.y; y < C.y + C.h; y += 2) for (let x = C.x; x < C.x + C.w; x += 2) {
        total++;
        const mx = x - m.x, my = y - m.y;
        if (mx >= 0 && my >= 0 && mx < m.w && my < m.h && m.data[my * m.w + mx]) inside++;
      }
      if (total && inside / total > 0.85) {
        reused = k;
        break;
      }
    }
  }

  let R: Rect, F: Uint8Array, Hc: Uint8Array, compRect: Rect, bgRgb: RGB, tol: number;
  if (reused) {
    const m = reused.interior;
    R = { x: m.x, y: m.y, w: m.w, h: m.h };
    Hc = m.data;
    bgRgb = reused.fill;
    tol = reused.tol;
    F = new Uint8Array(R.w * R.h);
    for (let y = 0; y < R.h; y++) for (let x = 0; x < R.w; x++) {
      const k = y * R.w + x;
      if (!Hc[k]) continue;
      const j = ((R.y + y) * W + R.x + x) * 4;
      if (colorDist(img.data[j], img.data[j + 1], img.data[j + 2], bgRgb[0], bgRgb[1], bgRgb[2]) <= tol) F[k] = 1;
    }
    compRect = maskBounds(m) || R;
  } else {
    const bg = dominantColor(img, C);
    if (bg.frac < 0.3) return null;
    const L = lumaOf(bg.rgb);
    tol = L > 200 ? 58 : L < 60 ? 46 : 40;
    bgRgb = bg.rgb;
    const comp = floodBubble(img, B, C, bg.rgb, tol);
    if (!comp || comp === 'open') return null;
    ({ R, F, compRect } = comp);
    // a "bubble" that is smaller than the text itself is a letter counter or similar
    if (rectArea(compRect) < rectArea(box0) * 0.6) return null;
    if (compRect.w < box0.w * 0.7 || compRect.h < box0.h * 0.7) return null;
    const Hf = fillHoles(F, R.w, R.h, { top: R.y > 0, bottom: R.y + R.h < H, left: R.x > 0, right: R.x + R.w < W });
    const closeR = Math.max(1, Math.min(4, Math.round(Math.min(compRect.w, compRect.h) * 0.02)));
    Hc = closeMask(Hf, R.w, R.h, closeR);
    for (let i = 0; i < Hc.length; i++) if (Hf[i]) Hc[i] = 1;
  }
  const rw = R.w, rh = R.h;
  const bg = { rgb: bgRgb };

  // is the text actually inside this interior?
  let nonBg = 0, nonBgInside = 0;
  for (let y = Math.max(B.y, R.y); y < Math.min(B.y + B.h, R.y + rh); y++) {
    for (let x = Math.max(B.x, R.x); x < Math.min(B.x + B.w, R.x + rw); x++) {
      const k = (y - R.y) * rw + (x - R.x);
      const j = (y * W + x) * 4;
      if (colorDist(img.data[j], img.data[j + 1], img.data[j + 2], bg.rgb[0], bg.rgb[1], bg.rgb[2]) > tol) {
        nonBg++;
        if (Hc[k]) nonBgInside++;
      }
    }
  }
  // count text pixels of B outside R as well
  const outsideR = countNonBgOutside(img, B, R, bg.rgb, tol);
  nonBg += outsideR;
  if (nonBg > 12 && nonBgInside / nonBg < 0.6) return null;

  // text mask = interior minus background-like pixels near this block (a bubble may hold other
  // blocks; anything else in it is not lettering), dilated by 1 inside the interior
  const lim = clampRect(expandRect(B, Math.round(Math.max(B.w, B.h) * 0.25)), W, H);
  const text0 = new Uint8Array(rw * rh);
  let textCount = 0;
  for (let y = 0; y < rh; y++) {
    const iy = R.y + y;
    if (iy < lim.y || iy >= lim.y + lim.h) continue;
    for (let x = 0; x < rw; x++) {
      const ix = R.x + x;
      if (ix < lim.x || ix >= lim.x + lim.w) continue;
      const i = y * rw + x;
      if (Hc[i] && !F[i]) {
        text0[i] = 1;
        textCount++;
      }
    }
  }
  if (!textCount) return null;
  // A page or panel closed off by gutters floods like a bubble: nothing more to do there
  if (!reused && compRect.w >= W * 0.9 && compRect.h >= B.h * 2.5) return null;
  // letters of this block outside its box (the model boxed one column of two, or stopped short):
  // everything in a bubble is lettering, so letters chained to the text are cleaned with it
  // (most bubbles hold nothing beyond the box's surroundings: skip the work there)
  const all = new Uint8Array(rw * rh);
  let beyond = 0;
  for (let y = 0; y < rh; y++) {
    const iy = R.y + y;
    const inY = iy >= lim.y && iy < lim.y + lim.h;
    for (let x = 0; x < rw; x++) {
      const i = y * rw + x;
      if (!Hc[i] || F[i]) continue;
      all[i] = 1;
      const ix = R.x + x;
      if (!inY || ix < lim.x || ix >= lim.x + lim.w) beyond++;
    }
  }
  // where this block's own text sits: the bubble is shared out between its blocks by these, so
  // letters nearer another block's box (or taken over from a misplaced one below) are not ours
  const ownBox = ownText(text0, R, box0, avoid, vertical);
  if (beyond) {
    const outside = new Uint8Array(rw * rh);
    for (let i = 0; i < outside.length; i++) if (!Hc[i]) outside[i] = 1;
    const nearOut = dilate(outside, rw, rh, 2);
    const g0 = estimateGlyphSize({ x: R.x, y: R.y, w: rw, h: rh, data: text0 }, vertical);
    const more = chainGlyphs(all, rw, rh, text0, {
      ox: R.x,
      oy: R.y,
      g: g0,
      maxGap: g0 * 1.25,
      avoid,
      // the bubble's outline and tail, bridged into the interior where it narrows
      bannedPx: nearOut,
      maxGrowth: 3,
    });
    if (more) for (let i = 0; i < more.length; i++) if (more[i] && !text0[i]) {
      text0[i] = 1;
      textCount++;
    }
  }
  if (!reused) {
    // A whole page or panel closed off by gutters (a starfield, a plain page with line art)
    // floods like a bubble. A real bubble holds little besides its text (another block of the
    // same bubble may sit next to this one), and no specks.
    const inner = erode(Hc, rw, rh, 3);
    const clut = new Uint8Array(rw * rh);
    let clutter = 0, interiorArea = 0;
    for (let y = 0; y < rh; y++) {
      const iy = R.y + y;
      for (let x = 0; x < rw; x++) {
        const i = y * rw + x;
        if (Hc[i]) interiorArea++;
        if (!Hc[i] || F[i] || !inner[i] || text0[i]) continue;
        const ix = R.x + x;
        if (ix >= lim.x && ix < lim.x + lim.w && iy >= lim.y && iy < lim.y + lim.h) continue;
        if (inRects(avoid, ix, iy)) continue;
        clutter++;
        clut[i] = 1;
      }
    }
    if (clutter >= 24) {
      if (interiorArea > B.w * B.h * 6) return null;
      let specks = 0;
      for (const c of labelComponents(clut, rw, rh, true).comps) if (c.area <= 60) specks++;
      if (specks >= 12) return null;
    }
  }
  let textD = dilate(text0, rw, rh, 1);
  for (let i = 0; i < textD.length; i++) if (!Hc[i]) textD[i] = 0;
  const glyphSize = estimateGlyphSize({ x: R.x, y: R.y, w: rw, h: rh, data: text0 }, vertical);
  // soft edges, blur and anti-aliasing can reach this far beyond the glyphs
  const haloMax = Math.max(2, Math.min(14, Math.round(glyphSize * 0.2)));

  // background statistics right around the lettering, beyond any halo (a bevel or shading near
  // the bubble border says nothing about the background the letters sit on)
  const ringO = dilate(textD, rw, rh, haloMax + 9), ringI = dilate(textD, rw, rh, haloMax + 3);
  const ring = new Uint8Array(rw * rh);
  let ringCount = 0;
  for (let i = 0; i < ring.length; i++)
    if (ringO[i] && !ringI[i] && F[i]) {
      ring[i] = 1;
      ringCount++;
    }
  const core = erode(F, rw, rh, 2);
  let coreCount = 0;
  for (let i = 0; i < core.length; i++) coreCount += core[i];
  const stats = sampleStats(img, R, ringCount > 60 ? ring : coreCount > 50 ? core : F);
  const bgKind: BgKind = reused ? reused.bg : stats.std < 6 ? 'flat' : stats.std < 20 ? 'gradient' : 'texture';
  const ink = inkColor(img, R, text0, stats.median);

  // halo cleanup: anti-aliasing, blur and soft shadows around the glyphs that slipped under the
  // colour tolerance. Grow until the pixels match the bubble fill, or the halo would be left as
  // ghost letters (and smeared further by a gradient fill).
  if (bgKind === 'flat' || bgKind === 'gradient') {
    const fl = stats.median;
    const thr = bgKind === 'flat' ? 9 : 16;
    textD = growMask(
      textD,
      rw,
      rh,
      haloMax,
      (i) => {
        if (!Hc[i]) return false;
        const j = ((R.y + ((i / rw) | 0)) * W + R.x + (i % rw)) * 4;
        return colorDist(img.data[j], img.data[j + 1], img.data[j + 2], fl[0], fl[1], fl[2]) > thr;
      },
      2.5,
    );
    // one more pixel: the last faint anti-aliasing would otherwise show as a hairline contour
    const pad1 = dilate(textD, rw, rh, 1);
    for (let i = 0; i < pad1.length; i++) if (pad1[i] && Hc[i]) textD[i] = 1;
  }
  if (!reused && ctx.known) ctx.known.push({ interior: { x: R.x, y: R.y, w: rw, h: rh, data: Hc }, fill: stats.median, tol, bg: bgKind });

  const mask: Mask = { x: R.x, y: R.y, w: rw, h: rh, data: textD };
  const interior: Mask = { x: R.x, y: R.y, w: rw, h: rh, data: Hc };
  const tb = ownBox || box0;
  return {
    textBox: tb,
    closed: true,
    bubble: maskBounds(interior) || compRect,
    interior,
    mask,
    area: compRect,
    bg: bgKind,
    fill: stats.median,
    ink,
    glyphSize,
    look: null,
  };
}

/**
 * Bounds of the letters in `text` (a mask over R) that belong to this block: whole columns of
 * vertical text (rows of horizontal text) go to the block whose box they are nearest.
 */
function ownText(text: Uint8Array, R: Rect, box0: Rect, others: Rect[], vertical: boolean): Rect | null {
  const all = maskBounds({ x: R.x, y: R.y, w: R.w, h: R.h, data: text });
  if (!others.length || !all) return all;
  const gap = (a: Rect, b: Rect) => Math.hypot(Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w)), Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h)));
  // lines: components overlapping across the reading direction
  const lines: Rect[] = [];
  const comps = labelComponents(text, R.w, R.h, true).comps.map((c) => ({ x: R.x + c.x0, y: R.y + c.y0, w: c.x1 - c.x0 + 1, h: c.y1 - c.y0 + 1 }));
  comps.sort((a, b) => (vertical ? a.x - b.x : a.y - b.y));
  for (const c of comps) {
    const [c0, c1] = vertical ? [c.x, c.x + c.w] : [c.y, c.y + c.h];
    const line = lines.find((l) => {
      const [l0, l1] = vertical ? [l.x, l.x + l.w] : [l.y, l.y + l.h];
      return Math.min(c1, l1) - Math.max(c0, l0) >= Math.min(c1 - c0, l1 - l0) * 0.5;
    });
    if (line) {
      const x0 = Math.min(line.x, c.x), y0 = Math.min(line.y, c.y);
      line.w = Math.max(line.x + line.w, c.x + c.w) - x0;
      line.h = Math.max(line.y + line.h, c.y + c.h) - y0;
      line.x = x0;
      line.y = y0;
    } else lines.push({ ...c });
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of lines) {
    const mine = gap(l, box0);
    if (others.some((o) => gap(l, o) < mine)) continue;
    x0 = Math.min(x0, l.x);
    y0 = Math.min(y0, l.y);
    x1 = Math.max(x1, l.x + l.w);
    y1 = Math.max(y1, l.y + l.h);
  }
  return x1 > x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : all;
}

function countNonBgOutside(img: RGBAImage, B: Rect, R: Rect, bg: RGB, tol: number): number {
  let n = 0;
  for (let y = B.y; y < B.y + B.h; y++) {
    for (let x = B.x; x < B.x + B.w; x++) {
      if (x >= R.x && x < R.x + R.w && y >= R.y && y < R.y + R.h) continue;
      const j = (y * img.w + x) * 4;
      if (colorDist(img.data[j], img.data[j + 1], img.data[j + 2], bg[0], bg[1], bg[2]) > tol) n++;
    }
  }
  return n;
}

function sampleStats(img: RGBAImage, R: Rect, sel: Uint8Array): { median: RGB; std: number } {
  const rs: number[] = [], gs: number[] = [], bs: number[] = [], ls: number[] = [];
  const total = sel.reduce((a, v) => a + (v ? 1 : 0), 0);
  const step = Math.max(1, Math.floor(total / 5000));
  let c = 0;
  for (let y = 0; y < R.h; y++) {
    for (let x = 0; x < R.w; x++) {
      if (!sel[y * R.w + x]) continue;
      if (c++ % step) continue;
      const j = ((R.y + y) * img.w + R.x + x) * 4;
      rs.push(img.data[j]);
      gs.push(img.data[j + 1]);
      bs.push(img.data[j + 2]);
      ls.push((img.data[j] * 77 + img.data[j + 1] * 150 + img.data[j + 2] * 29) >> 8);
    }
  }
  if (!ls.length) return { median: [255, 255, 255], std: 0 };
  const med = (a: number[]) => {
    a.sort((p, q) => p - q);
    return a[a.length >> 1];
  };
  const mean = ls.reduce((a, v) => a + v, 0) / ls.length;
  const varr = ls.reduce((a, v) => a + (v - mean) * (v - mean), 0) / ls.length;
  return { median: [med(rs), med(gs), med(bs)], std: Math.sqrt(varr) };
}

/**
 * How much the selected pixels' colour drifts across the selection (top half vs bottom half,
 * left vs right): a gentle gradient keeps the deviation of a narrow ring small, but a flat fill
 * would still show as a band across it.
 */
function drift(img: RGBAImage, R: Rect, sel: Uint8Array): number {
  const b = maskBounds({ x: 0, y: 0, w: R.w, h: R.h, data: sel });
  if (!b) return 0;
  const sums = [new Float64Array(4), new Float64Array(4), new Float64Array(4), new Float64Array(4)];
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      if (!sel[y * R.w + x]) continue;
      const j = ((R.y + y) * img.w + R.x + x) * 4;
      for (const k of [y < cy ? 0 : 1, x < cx ? 2 : 3]) {
        const a = sums[k];
        a[0] += img.data[j];
        a[1] += img.data[j + 1];
        a[2] += img.data[j + 2];
        a[3]++;
      }
    }
  const avg = (a: Float64Array): RGB => [a[0] / Math.max(1, a[3]), a[1] / Math.max(1, a[3]), a[2] / Math.max(1, a[3])];
  const d = (p: Float64Array, q: Float64Array) => {
    if (p[3] < 10 || q[3] < 10) return 0;
    const A = avg(p), B = avg(q);
    return colorDist(A[0], A[1], A[2], B[0], B[1], B[2]);
  };
  return Math.max(d(sums[0], sums[1]), d(sums[2], sums[3]));
}

/** Mean colour of the text pixels that differ most from the background. */
function inkColor(img: RGBAImage, R: Rect, sel: Uint8Array, bg: RGB): RGB {
  const px: { d: number; r: number; g: number; b: number }[] = [];
  const total = sel.reduce((a, v) => a + (v ? 1 : 0), 0);
  const step = Math.max(1, Math.floor(total / 3000));
  let c = 0;
  for (let y = 0; y < R.h; y++) {
    for (let x = 0; x < R.w; x++) {
      if (!sel[y * R.w + x]) continue;
      if (c++ % step) continue;
      const j = ((R.y + y) * img.w + R.x + x) * 4;
      const r = img.data[j], g = img.data[j + 1], b = img.data[j + 2];
      px.push({ d: colorDist(r, g, b, bg[0], bg[1], bg[2]), r, g, b });
    }
  }
  if (!px.length) return lumaOf(bg) > 128 ? [0, 0, 0] : [255, 255, 255];
  px.sort((a, b) => b.d - a.d);
  const n = Math.max(1, Math.round(px.length * 0.4));
  let sr = 0, sg = 0, sb = 0;
  for (let i = 0; i < n; i++) {
    sr += px[i].r;
    sg += px[i].g;
    sb += px[i].b;
  }
  return [sr / n, sg / n, sb / n];
}

/**
 * Text that is not inside a closed bubble (captions on art, SFX, text on flat webtoon
 * backgrounds). Text is found as dark/light connected components contained in the box.
 */
// ---------------------------------------------------------------- colour-contrast segmentation
const NB = 4096;
const binAt = (d: Uint8ClampedArray, j: number) => ((d[j] >> 4) << 8) | ((d[j + 1] >> 4) << 4) | (d[j + 2] >> 4);
const binRgb = (b: number): RGB => [((b >> 8) & 15) * 16 + 8, ((b >> 4) & 15) * 16 + 8, (b & 15) * 16 + 8];

/** For every colour bin, the largest share among it and its 26 neighbours (tolerates shading). */
function spreadBins(p: Float32Array): Float32Array {
  const out = new Float32Array(NB);
  for (let r = 0; r < 16; r++)
    for (let g = 0; g < 16; g++)
      for (let b = 0; b < 16; b++) {
        let m = 0;
        for (let dr = -1; dr <= 1; dr++) {
          const rr = r + dr;
          if (rr < 0 || rr > 15) continue;
          for (let dg = -1; dg <= 1; dg++) {
            const gg = g + dg;
            if (gg < 0 || gg > 15) continue;
            for (let db = -1; db <= 1; db++) {
              const bb = b + db;
              if (bb < 0 || bb > 15) continue;
              const v = p[(rr << 8) | (gg << 4) | bb];
              if (v > m) m = v;
            }
          }
        }
        out[(r << 8) | (g << 4) | b] = m;
      }
  return out;
}

interface ColorSeg {
  /** image rect the masks below cover */
  win: Rect;
  /** letters incl. the holes they enclose */
  glyph: Uint8Array;
  /** letter-coloured pixels */
  sel: Uint8Array;
  /** letters + halo / glow, padded: the pixels to clean */
  mask: Uint8Array;
  look: LetterLook;
}

/**
 * Lettering drawn over artwork in any colour (cyan glowing titles, yellow SFX with a brown
 * outline, grey blurred captions): letter colours are the ones that are common inside the box
 * but rare all around it. Luma thresholds can't see mid-tone letters and mistake the dark
 * holes inside them for text, which leaves blotches. Returns null when the surroundings share
 * the letters' colours (black-and-white art), where the luma method does better.
 */
function colorSegment(img: RGBAImage, Wr: Rect, B: Rect, kind: RegionKind, vertical: boolean, avoid: Rect[]): ColorSeg | null {
  const W = img.w, H = img.h, d = img.data;
  const minSide = Math.min(B.w, B.h);
  const gIn = Math.max(2, Math.round(minSide * 0.04));
  const gFar = Math.max(8, Math.round(minSide * 0.22));
  const av = avoid.filter((a) => a.x < Wr.x + Wr.w && a.x + a.w > Wr.x && a.y < Wr.y + Wr.h && a.y + a.h > Wr.y);
  const hIn = new Float32Array(NB), hNear = new Float32Array(NB), hFar = new Float32Array(NB);
  let nIn = 0, nNear = 0, nFar = 0;
  const fr: number[] = [], fg: number[] = [], fb: number[] = [];
  // colour statistics (sampled on big windows)
  const st = Wr.w * Wr.h > 150000 ? 2 : 1;
  let colourful = 0, samples = 0;
  for (let y = Wr.y; y < Wr.y + Wr.h; y += st) {
    const dy = y < B.y ? B.y - y : y >= B.y + B.h ? y - B.y - B.h + 1 : 0;
    for (let x = Wr.x; x < Wr.x + Wr.w; x += st) {
      const dx = x < B.x ? B.x - x : x >= B.x + B.w ? x - B.x - B.w + 1 : 0;
      const dist = Math.max(dx, dy);
      const j = (y * W + x) * 4;
      samples++;
      if (Math.max(d[j], d[j + 1], d[j + 2]) - Math.min(d[j], d[j + 1], d[j + 2]) > 24) colourful++;
      if (dist === 0) {
        hIn[binAt(d, j)]++;
        nIn++;
        continue;
      }
      if (dist <= gIn) continue; // glyph edges may still sit here
      if (av.length && inRects(av, x, y)) continue;
      // straight past the ends of the line may be letters the box missed: not the surroundings
      if (kind !== 'sfx' && (vertical ? x >= B.x && x < B.x + B.w : y >= B.y && y < B.y + B.h)) continue;
      if (dist <= gFar) {
        hNear[binAt(d, j)]++;
        nNear++;
      } else {
        hFar[binAt(d, j)]++;
        if ((nFar++ & 3) === 0) {
          fr.push(d[j]);
          fg.push(d[j + 1]);
          fb.push(d[j + 2]);
        }
      }
    }
  }
  // black-and-white art (grey screentone fills, black outlines shared with the drawing): the
  // brightness method knows these pages better
  if (colourful < samples * 0.005) return null;
  if (nIn * st * st < 50 || nNear * st * st < 40 || nFar * st * st < 200) return null;
  for (let i = 0; i < NB; i++) {
    hIn[i] /= nIn;
    hNear[i] /= nNear;
    hFar[i] /= nFar;
  }
  const nearS = spreadBins(hNear), farS = spreadBins(hFar);
  const med = (a: number[]) => (a.sort((p, q) => p - q), a[a.length >> 1]);
  const bg: RGB = [med(fr), med(fg), med(fb)];
  // letter colours: common inside the box, rare all around it, unlike the background
  // (strict near the box: a burst or glow centred on the lettering is brightest inside the box,
  // but its shades still show up right around it, unlike the letters' own colours)
  const textBin = new Uint8Array(NB);
  let textShare = 0;
  for (let i = 0; i < NB; i++) {
    const p = hIn[i];
    if (p < 0.0008 || nearS[i] > Math.min(0.004, p / 20) || farS[i] > p / 10) continue;
    const c = binRgb(i);
    if (colorDist(c[0], c[1], c[2], bg[0], bg[1], bg[2]) < 30) continue;
    textBin[i] = 1;
    textShare += p;
  }
  if (textShare < 0.02) return null;
  // A burst or spotlight centred on the lettering is brightest inside the box, so some of its
  // shades pass too. Letters stand out from the background far more: keep the colour groups that
  // contrast about as much as the strongest one (an outline, or the fill itself); what the
  // letters enclose is added below.
  const groups: { rgb: RGB; share: number; bins: number[] }[] = [];
  const order: number[] = [];
  for (let i = 0; i < NB; i++) if (textBin[i]) order.push(i);
  order.sort((a, b) => hIn[b] - hIn[a]);
  for (const i of order) {
    const c = binRgb(i);
    let g = groups.find((G) => colorDist(c[0], c[1], c[2], G.rgb[0], G.rgb[1], G.rgb[2]) < 48);
    if (!g) groups.push((g = { rgb: c, share: 0, bins: [] }));
    g.bins.push(i);
    g.share += hIn[i];
  }
  const contrast = (g: { rgb: RGB }) => colorDist(g.rgb[0], g.rgb[1], g.rgb[2], bg[0], bg[1], bg[2]);
  let maxC = 0;
  for (const g of groups) if (g.share >= 0.01) maxC = Math.max(maxC, contrast(g));
  if (!maxC) return null;
  const anchor = new Uint8Array(NB);
  let anchorShare = 0;
  for (const g of groups)
    if (g.share >= 0.004 && contrast(g) >= maxC * 0.5) {
      for (const i of g.bins) anchor[i] = 1;
      anchorShare += g.share;
    }
  if (anchorShare < 0.015) return null;

  // from here on: the box and the reach of any halo
  const margin = gIn + (kind === 'sfx' ? 14 : 46);
  const win = clampRect(expandRect(B, margin), W, H);
  const ww = win.w, wh = win.h, N = ww * wh;
  const bx0 = B.x - win.x, by0 = B.y - win.y, bx1 = bx0 + B.w, by1 = by0 + B.h;
  const cand = new Uint8Array(N);
  for (let y = Math.max(0, by0 - gIn); y < Math.min(wh, by1 + gIn); y++)
    for (let x = Math.max(0, bx0 - gIn); x < Math.min(ww, bx1 + gIn); x++) if (anchor[binAt(d, ((win.y + y) * W + win.x + x) * 4)]) cand[y * ww + x] = 1;
  const { labels, comps } = labelComponents(cand, ww, wh, true);
  const inside = new Uint32Array(comps.length + 1);
  for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
    const l = labels[y * ww + x];
    if (l) inside[l]++;
  }
  const minInside = kind === 'sfx' ? 0.72 : 0.86;
  const minArea = Math.max(3, Math.round(B.w * B.h * 0.0003));
  const keep = new Uint8Array(comps.length + 1);
  let selCount = 0;
  for (const c of comps) {
    if (c.area < minArea || inside[c.id] / c.area < minInside) continue;
    keep[c.id] = 1;
    selCount += c.area;
  }
  if (selCount < B.w * B.h * 0.015) return null;
  const sel = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (keep[labels[i]]) sel[i] = 1;
  // letters beyond the box (it stopped a letter short or cut one in half): the letters' colours
  // are rare around the box, so more of them on the same line is more of the same text
  if (kind !== 'sfx') {
    const all = new Uint8Array(N);
    let beyond = 0;
    for (let y = 0; y < wh; y++)
      for (let x = 0; x < ww; x++) {
        const k = y * ww + x;
        if (x >= bx0 - gIn && x < bx1 + gIn && y >= by0 - gIn && y < by1 + gIn) {
          all[k] = cand[k];
          continue;
        }
        if (anchor[binAt(d, ((win.y + y) * W + win.x + x) * 4)]) {
          all[k] = 1;
          beyond++;
        }
      }
    const g0 = beyond ? estimateGlyphSize({ x: 0, y: 0, w: ww, h: wh, data: sel }, vertical) : 0;
    const onLine = g0 > 4 ? textLines(sel, ww, wh, g0, vertical) : null;
    const more = onLine ? chainGlyphs(all, ww, wh, sel, { ox: win.x, oy: win.y, g: g0, maxGap: g0 * 0.9, avoid: av, banned: clippedBy(win, img), accept: onLine, maxGrowth: 2.5 }) : null;
    if (more) for (let i = 0; i < N; i++) if (more[i]) sel[i] = 1;
  }
  // holes enclosed by letters (counters, dark letter bodies inside a light outline) belong to
  // the lettering: erasing only the coloured strokes around them leaves blotches
  // (bridging one-pixel gaps in outlines first)
  const sel1 = dilate(sel, ww, wh, 1);
  const filled = fillHoles(sel1, ww, wh);
  const holes = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (filled[i] && !sel[i]) holes[i] = 1;
  const hl = labelComponents(holes, ww, wh, false);
  const holeMax = B.w * B.h * 0.12;
  const glyph = sel.slice();
  for (let i = 0; i < N; i++) if (holes[i] && hl.comps[hl.labels[i] - 1].area <= holeMax) glyph[i] = 1;
  const lineH = estimateGlyphSize({ x: 0, y: 0, w: ww, h: wh, data: glyph }, vertical);
  let grown: Uint8Array;
  let reach: HaloReach | null = null;
  if (kind === 'sfx') {
    // sound effects sit on busy art: only their anti-aliasing, into colours the background lacks
    const farCommon = new Uint8Array(NB);
    for (let i = 0; i < NB; i++) if (farS[i] >= 0.002) farCommon[i] = 1;
    const notBg = (k: number) => {
      const y = (k / ww) | 0;
      const j = ((win.y + y) * W + win.x + (k - y * ww)) * 4;
      if (farCommon[binAt(d, j)]) return false;
      return colorDist(d[j], d[j + 1], d[j + 2], bg[0], bg[1], bg[2]) >= 22;
    };
    grown = growMask(glyph, ww, wh, Math.max(2, Math.min(8, Math.round(lineH * 0.08))), notBg, 2.2);
  } else {
    // titles and captions may glow or be blurred: measure how far the letters still tint the
    // background, against a smooth estimate of the background itself
    reach = haloReach(img, win, glyph, Math.max(3, Math.min(36, Math.round(lineH * 0.35))), av);
    grown = reach.band;
  }
  const mask = dilate(grown, ww, wh, 2);
  const look = measureLook(img, win, sel, glyph, grown, bg, lineH, reach);
  return { win, glyph, sel, mask, look };
}

interface HaloReach {
  /** letters + everything within `r` of them */
  band: Uint8Array;
  r: number;
  /** mean colour just outside the letters, and of the estimated background there */
  inner: RGB | null;
  under: RGB | null;
}

/** Steps (8-connected) to the nearest set pixel, up to maxD; 0 on the mask, 255 beyond. */
function stepDistance(m: Uint8Array, w: number, h: number, maxD: number): Uint8Array {
  const dist = new Uint8Array(w * h).fill(255);
  let front: number[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (!m[k]) continue;
      dist[k] = 0;
      if ((x > 0 && !m[k - 1]) || (x < w - 1 && !m[k + 1]) || (y > 0 && !m[k - w]) || (y < h - 1 && !m[k + w])) front.push(k);
    }
  for (let s = 1; s <= maxD && front.length; s++) {
    const next: number[] = [];
    for (const k of front) {
      const x = k % w, y = (k / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const nk = yy * w + xx;
          if (dist[nk] !== 255) continue;
          dist[nk] = s;
          next.push(nk);
        }
      }
    }
    front = next;
  }
  return dist;
}

/** Separable box blur of the colour channels. */
function boxBlurRgb(img: RGBAImage, r: number): RGBAImage {
  const { w, h } = img;
  const tmp = new Float32Array(w * h * 3), out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let c = 0; c < 3; c++) {
      let s = 0, n = 0;
      for (let x = 0; x < Math.min(r, w); x++) {
        s += img.data[(y * w + x) * 4 + c];
        n++;
      }
      for (let x = 0; x < w; x++) {
        if (x + r < w) {
          s += img.data[(y * w + x + r) * 4 + c];
          n++;
        }
        if (x - r - 1 >= 0) {
          s -= img.data[(y * w + x - r - 1) * 4 + c];
          n--;
        }
        tmp[(y * w + x) * 3 + c] = s / n;
      }
    }
  for (let x = 0; x < w; x++)
    for (let c = 0; c < 3; c++) {
      let s = 0, n = 0;
      for (let y = 0; y < Math.min(r, h); y++) {
        s += tmp[(y * w + x) * 3 + c];
        n++;
      }
      for (let y = 0; y < h; y++) {
        if (y + r < h) {
          s += tmp[((y + r) * w + x) * 3 + c];
          n++;
        }
        if (y - r - 1 >= 0) {
          s -= tmp[((y - r - 1) * w + x) * 3 + c];
          n--;
        }
        out[(y * w + x) * 4 + c] = s / n;
      }
    }
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  return { w, h, data: out };
}

/**
 * How far glow, blur or a soft shadow around the letters reaches: the mean difference between
 * the picture and a smooth background estimate (filled in from beyond `maxR`), ring by ring
 * outward from the letters, until it sinks to the background's own texture level. Plain art
 * around unglowing letters stays at that level, so the band stays a few pixels wide there.
 */
function haloReach(img: RGBAImage, Wr: Rect, glyph: Uint8Array, maxR: number, avoid: Rect[]): HaloReach {
  const ww = Wr.w, wh = Wr.h;
  const gb = maskBounds({ x: 0, y: 0, w: ww, h: wh, data: glyph })!;
  // work on the letters' neighbourhood only, at half resolution when it is big (a halo is soft)
  const S = clampRect(expandRect(gb, maxR + 12), ww, wh);
  const f = S.w * S.h > 50000 ? 2 : 1;
  const sw = Math.ceil(S.w / f), sh = Math.ceil(S.h / f), N = sw * sh;
  const mr = Math.ceil(maxR / f), far = mr + Math.max(4, Math.ceil(8 / f));
  const g = new Uint8Array(N);
  const small: RGBAImage = { w: sw, h: sh, data: new Uint8ClampedArray(N * 4) };
  const W = img.w, d = img.data;
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      let r = 0, gg = 0, b = 0, n = 0, on = 0;
      for (let yy = y * f; yy < Math.min(S.h, y * f + f); yy++)
        for (let xx = x * f; xx < Math.min(S.w, x * f + f); xx++) {
          if (glyph[(S.y + yy) * ww + S.x + xx]) on = 1;
          const j = ((Wr.y + S.y + yy) * W + Wr.x + S.x + xx) * 4;
          r += d[j];
          gg += d[j + 1];
          b += d[j + 2];
          n++;
        }
      const k = y * sw + x;
      g[k] = on;
      small.data[k * 4] = r / n;
      small.data[k * 4 + 1] = gg / n;
      small.data[k * 4 + 2] = b / n;
      small.data[k * 4 + 3] = 255;
    }
  const dist = stepDistance(g, sw, sh, far);
  const orig = small.data.slice();
  const known = new Uint8Array(N);
  for (let k = 0; k < N; k++) known[k] = dist[k] > mr ? 1 : 0;
  pushPullFill(small, known);
  const est = boxBlurRgb(small, Math.max(1, Math.round(3 / f)));
  const sum = new Float64Array(far + 1), cnt = new Uint32Array(far + 1);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      const k = y * sw + x;
      const dd = dist[k];
      if (dd < 1 || dd > far) continue;
      if (avoid.length && inRects(avoid, Wr.x + S.x + x * f, Wr.y + S.y + y * f)) continue;
      const j = k * 4;
      sum[dd] += colorDist(orig[j], orig[j + 1], orig[j + 2], est.data[j], est.data[j + 1], est.data[j + 2]);
      cnt[dd]++;
    }
  let ls = 0, ln = 0;
  for (let dd = mr + 2; dd <= far; dd++) {
    ls += sum[dd];
    ln += cnt[dd];
  }
  const level = ln ? ls / ln : 0;
  const thr = Math.max(9, level + 5);
  let rs = 0;
  while (rs < mr && cnt[rs + 1] && sum[rs + 1] / cnt[rs + 1] > thr) rs++;
  const r = Math.max(1, Math.min(maxR, rs * f)); // anti-aliasing at least
  const band = dilate(glyph, ww, wh, r);
  // colour right next to the letters vs the background there (glow is lighter, a blur darker)
  let ir = 0, ig = 0, ib = 0, ur = 0, ug = 0, ub = 0, n = 0;
  const lim = Math.max(1, Math.min(Math.ceil(3 / f), rs));
  for (let k = 0; k < N; k++) {
    if (dist[k] < 1 || dist[k] > lim) continue;
    const j = k * 4;
    ir += orig[j];
    ig += orig[j + 1];
    ib += orig[j + 2];
    ur += est.data[j];
    ug += est.data[j + 1];
    ub += est.data[j + 2];
    n++;
  }
  return { band, r: rs ? r : 0, inner: n ? [ir / n, ig / n, ib / n] : null, under: n ? [ur / n, ug / n, ub / n] : null };
}

/** Colour, outline, glow / soft shadow and size of the original letters. */
function measureLook(img: RGBAImage, Wr: Rect, sel: Uint8Array, glyph: Uint8Array, grown: Uint8Array, bg: RGB, lineH: number, reach: HaloReach | null): LetterLook {
  const W = img.w, d = img.data, ww = Wr.w, wh = Wr.h, N = ww * wh;
  const at = (k: number) => {
    const y = (k / ww) | 0;
    return ((Wr.y + y) * W + Wr.x + (k - y * ww)) * 4;
  };
  const mode = (pick: (k: number) => boolean): { rgb: RGB; n: number } | null => {
    const h = new Uint32Array(NB);
    let n = 0;
    for (let k = 0; k < N; k++) if (pick(k)) {
      h[binAt(d, at(k))]++;
      n++;
    }
    if (!n) return null;
    let best = 0;
    for (let i = 1; i < NB; i++) if (h[i] > h[best]) best = i;
    let r = 0, g = 0, b = 0, m = 0;
    for (let k = 0; k < N; k++) if (pick(k)) {
      const j = at(k);
      if (binAt(d, j) !== best) continue;
      r += d[j];
      g += d[j + 1];
      b += d[j + 2];
      m++;
    }
    return { rgb: [r / m, g / m, b / m], n };
  };
  const dist = (k: number, c: RGB) => {
    const j = at(k);
    return colorDist(d[j], d[j + 1], d[j + 2], c[0], c[1], c[2]);
  };
  const core1 = erode(glyph, ww, wh, 1), core2 = erode(glyph, ww, wh, 2);
  let fill = (mode((k) => !!(core1[k] && sel[k])) || mode((k) => !!sel[k]))!.rgb;
  let perim = 0;
  for (let k = 0; k < N; k++) if (glyph[k] && !core1[k]) perim++;
  const look: LetterLook = { fill, lineH };
  // outline: the letters' outer layer is mostly one colour, clearly unlike their insides
  const edge = mode((k) => !!(sel[k] && glyph[k] && !core2[k]));
  if (edge && colorDist(edge.rgb[0], edge.rgb[1], edge.rgb[2], fill[0], fill[1], fill[2]) > 90) {
    // the letters' deepest pixels (away from any outline): steps to the nearest non-letter pixel
    const outside = new Uint8Array(N);
    for (let k = 0; k < N; k++) outside[k] = glyph[k] ? 0 : 1;
    const depth = stepDistance(outside, ww, wh, 80);
    let maxDepth = 0;
    for (let k = 0; k < N; k++) if (glyph[k] && depth[k] !== 255 && depth[k] > maxDepth) maxDepth = depth[k];
    const deepAt = Math.max(3, Math.round(maxDepth * 0.5));
    let edgeN = 0, edgeOn = 0, coreN = 0, coreOn = 0, on = 0;
    for (let k = 0; k < N; k++) {
      if (!sel[k]) continue;
      const close = dist(k, edge.rgb) < 50;
      if (close) on++;
      if (glyph[k] && !core2[k]) {
        edgeN++;
        if (close) edgeOn++;
      } else if (depth[k] >= deepAt && depth[k] !== 255) {
        coreN++;
        if (close) coreOn++;
      }
    }
    // (complex glyphs outline their inner strokes too, so the deep interior may hold some)
    if (edgeOn >= edgeN * 0.6 && coreOn <= coreN * 0.5) {
      look.outline = edge.rgb;
      // width: how many layers in from the background the outline colour still dominates
      const atD = new Uint32Array(41), onD = new Uint32Array(41);
      for (let k = 0; k < N; k++) {
        const dd = depth[k];
        if (!glyph[k] || dd === 255 || dd > 40) continue;
        atD[dd]++;
        if (dist(k, edge.rgb) < 50) onD[dd]++;
      }
      // (the outermost layer is often anti-aliased into the background)
      let wdt = onD[1] >= atD[1] * 0.5 ? 0 : 1;
      while (wdt < 40 && atD[wdt + 1] && onD[wdt + 1] >= atD[wdt + 1] * 0.5) wdt++;
      if (wdt === 1 && onD[1] < atD[1] * 0.5) wdt = 0;
      look.outlineW = Math.max(1, Math.min(lineH * 0.2, wdt || on / Math.max(1, perim)));
      const inner = mode((k) => !!(sel[k] && core1[k] && dist(k, edge.rgb) > 60));
      if (inner) fill = look.fill = inner.rgb;
    }
  }
  // glow (lighter than the background) or soft shadow / blur (darker)
  if (reach) {
    if (reach.r >= 3 && reach.inner && reach.under) {
      const c = reach.inner, u = reach.under;
      const lc = lumaOf(c), lu = lumaOf(u);
      const sat = Math.max(...c) - Math.min(...c);
      if (lc > lu + 15 || (sat > 50 && lc >= lu && colorDist(c[0], c[1], c[2], u[0], u[1], u[2]) > 50)) {
        // the glow's own colour: what is measured beside the letters is already mixed with the
        // background, and a rendered glow fades further
        look.glow = [0, 1, 2].map((i) => Math.max(0, Math.min(255, u[i] + (c[i] - u[i]) * 1.5))) as RGB;
        look.glowR = Math.min(lineH * 0.6, reach.r);
      } else if (lc < lu - 15) {
        look.shadow = c;
        look.shadowR = Math.min(lineH * 0.4, reach.r);
      }
    }
    return look;
  }
  let haloN = 0;
  for (let k = 0; k < N; k++) if (grown[k] && !glyph[k]) haloN++;
  const haloW = haloN / Math.max(1, perim);
  if (haloW >= 2.5) {
    const near = dilate(glyph, ww, wh, 3);
    let r = 0, g = 0, b = 0, m = 0;
    for (let k = 0; k < N; k++) if (grown[k] && !glyph[k] && near[k]) {
      const j = at(k);
      r += d[j];
      g += d[j + 1];
      b += d[j + 2];
      m++;
    }
    if (m) {
      const c: RGB = [r / m, g / m, b / m];
      const lc = lumaOf(c), lb = lumaOf(bg);
      const sat = Math.max(...c) - Math.min(...c);
      if (lc > lb + 18 || (sat > 60 && lc >= lb && colorDist(c[0], c[1], c[2], bg[0], bg[1], bg[2]) > 60)) {
        look.glow = c;
        look.glowR = Math.max(2, Math.min(lineH * 0.6, haloW * 1.6));
      } else if (lc < lb - 18) {
        look.shadow = c;
        look.shadowR = Math.max(1, Math.min(lineH * 0.4, haloW * 1.4));
      }
    }
  }
  return look;
}

function containedText(ctx: RefineContext, B: Rect, box0: Rect, kind: RegionKind, vertical: boolean, avoid: Rect[]): RefineResult {
  const { img, luma } = ctx;
  const W = img.w, H = img.h;
  const ext = Math.min(MAX_SEARCH, Math.round(Math.max(B.w, B.h) * 0.3) + 6);
  const seg = ctx.gray ? null : colorSegment(img, clampRect(expandRect(B, ext), W, H), B, kind, vertical, avoid);
  if (seg) return fromColorSeg(img, B, box0, kind, seg);
  // room for a couple of letters beyond the box along short lines (the model's boxes can stop short)
  const extL = kind === 'sfx' ? ext : Math.min(MAX_SEARCH, Math.max(ext, Math.round(Math.min(B.w, B.h) * 2.2) + 6));
  const Wr = clampRect(expandRect(B, extL), W, H);
  const ww = Wr.w, wh = Wr.h;
  const dark = new Uint8Array(ww * wh);
  const light = new Uint8Array(ww * wh);
  for (let y = 0; y < wh; y++) {
    const row = (Wr.y + y) * W + Wr.x;
    for (let x = 0; x < ww; x++) {
      const l = luma[row + x];
      if (l < 100) dark[y * ww + x] = 1;
      else if (l > 195) light[y * ww + x] = 1;
    }
  }
  const bx0 = B.x - Wr.x, by0 = B.y - Wr.y, bx1 = bx0 + B.w, by1 = by0 + B.h;
  const minInside = kind === 'sfx' ? 0.72 : 0.86;
  const sel = new Uint8Array(ww * wh);
  // letters the box cuts at the end of a line (one outline can join a whole word): on a plain
  // background a component that only runs past the box along the line, by about a letter, is text
  // (about a letter: the box's depth across the line, at most a quarter of its length)
  const letter = Math.min(vertical ? B.w : B.h, Math.max(B.w, B.h) * 0.25);
  const straddles = kind !== 'sfx' && plainAround(img, B) ? (c: Component, inside: number) => {
    if (inside / c.area < 0.5) return false;
    const [a0, a1, p0, p1, A0, A1, P0, P1] = vertical ? [c.y0, c.y1, c.x0, c.x1, by0, by1, bx0, bx1] : [c.x0, c.x1, c.y0, c.y1, bx0, bx1, by0, by1];
    if (p0 < P0 - 2 || p1 >= P1 + 2) return false;
    return Math.max(A0 - a0, a1 - (A1 - 1), 0) <= letter * 1.6;
  } : null;
  const pick = (plane: Uint8Array) => {
    const { labels, comps } = labelComponents(plane, ww, wh, true);
    const inside = new Uint32Array(comps.length + 1);
    for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
      const l = labels[y * ww + x];
      if (l) inside[l]++;
    }
    const keep = new Uint8Array(comps.length + 1);
    let pixels = 0;
    for (const c of comps) {
      const touchesClip =
        (c.x0 === 0 && Wr.x > 0) || (c.y0 === 0 && Wr.y > 0) || (c.x1 === ww - 1 && Wr.x + ww < W) || (c.y1 === wh - 1 && Wr.y + wh < H);
      if (touchesClip) continue;
      if (inside[c.id] / c.area < minInside && !straddles?.(c, inside[c.id])) continue;
      // a component covering most of the box is background, not glyphs
      if ((c.x1 - c.x0 + 1) >= B.w * 0.96 && (c.y1 - c.y0 + 1) >= B.h * 0.96 && c.area > B.w * B.h * 0.5) continue;
      keep[c.id] = 1;
      pixels += c.area;
    }
    for (let i = 0; i < labels.length; i++) if (keep[labels[i]]) sel[i] = 1;
    return pixels;
  };
  let darkPx = pick(dark);
  let lightPx = pick(light);
  const boxArea = B.w * B.h;
  /** pixels of an outline taken around the letters, and its tone */
  const edgeSel = new Uint8Array(ww * wh);
  let edge: { n: number; dark: boolean } | null = null;
  if (kind !== 'sfx') {
    // Letters that touch a line of the artwork are one shape with it, reaching far outside the
    // box, so they were not picked and stayed behind. On the lines of the letters that were
    // found, take glyph-like pieces of such shapes (not thin strokes of the art passing through).
    const rescue = (plane: Uint8Array): number => {
      const seed = new Uint8Array(ww * wh);
      let n = 0;
      for (let i = 0; i < seed.length; i++)
        if (sel[i] && plane[i]) {
          seed[i] = 1;
          n++;
        }
      if (n < boxArea * 0.012) return 0;
      const g = estimateGlyphSize({ x: 0, y: 0, w: ww, h: wh, data: seed }, vertical);
      if (!(g > 5)) return 0;
      // rows (columns for vertical text) the found letters occupy
      const len = vertical ? ww : wh;
      const band = new Uint8Array(len);
      for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) if (seed[y * ww + x]) band[vertical ? x : y] = 1;
      const cand = new Uint8Array(ww * wh);
      let any = 0;
      for (let y = Math.max(0, by0); y < Math.min(wh, by1); y++)
        for (let x = Math.max(0, bx0); x < Math.min(ww, bx1); x++) {
          const k = y * ww + x;
          if (plane[k] && !sel[k] && band[vertical ? x : y]) {
            cand[k] = 1;
            any++;
          }
        }
      if (any < g * g * 0.06) return 0;
      const { labels, comps } = labelComponents(cand, ww, wh, true);
      const take = new Uint8Array(comps.length + 1);
      let added = 0;
      for (const c of comps) {
        const cw = c.x1 - c.x0 + 1, chh = c.y1 - c.y0 + 1, ext = Math.max(cw, chh);
        if (ext > g * 1.6 || c.area < g * g * 0.06) continue;
        if (c.area < 0.15 * g * ext || c.area < cw * chh * 0.12) continue;
        take[c.id] = 1;
        added += c.area;
      }
      if (!added || added > n * 1.5) return 0;
      for (let i = 0; i < labels.length; i++) if (take[labels[i]]) sel[i] = 1;
      return added;
    };
    if (darkPx >= lightPx) darkPx += rescue(dark);
    else lightPx += rescue(light);
    // Outlined lettering: the edge around the letters is often one shape with the art it touches
    // too, and stayed behind as hollow letters. Take the band in the edge's tone wrapped around
    // the letters' insides (a band that ends: a tone that just goes on is the background).
    const addEdge = (inner: Uint8Array): { n: number; dark: boolean } | null => {
      const innerSel = new Uint8Array(ww * wh);
      let n = 0;
      for (let i = 0; i < innerSel.length; i++)
        if (sel[i] && inner[i]) {
          innerSel[i] = 1;
          n++;
        }
      if (n < boxArea * 0.012) return null;
      const maxW = Math.max(3, Math.min(20, Math.round(Math.min(B.w, B.h) * 0.2)));
      const dist = stepDistance(innerSel, ww, wh, maxW + 3);
      const lumAt = (k: number) => luma[(Wr.y + ((k / ww) | 0)) * W + Wr.x + (k % ww)];
      // the edge's tone: what sits two steps out (the first step is anti-aliased)
      const hist = new Uint32Array(256);
      let n2 = 0;
      for (let k = 0; k < dist.length; k++)
        if (dist[k] === 2) {
          hist[lumAt(k)]++;
          n2++;
        }
      if (n2 < 12) return null;
      let tone = 0, acc = 0;
      for (; tone < 255 && acc + hist[tone] < n2 / 2; tone++) acc += hist[tone];
      const innerDark = inner === dark;
      // an edge contrasts with the letters it surrounds
      if (innerDark ? tone < 170 : tone > 110) return null;
      const at = new Uint32Array(maxW + 4), on = new Uint32Array(maxW + 4);
      for (let k = 0; k < dist.length; k++) {
        const dd = dist[k];
        if (dd === 0 || dd === 255) continue;
        at[dd]++;
        if (Math.abs(lumAt(k) - tone) <= 26) on[dd]++;
      }
      if (on[2] < at[2] * 0.6) return null;
      let wdt = 2;
      while (wdt < maxW && on[wdt + 1] >= at[wdt + 1] * 0.5) wdt++;
      if (wdt >= maxW || on[wdt + 2] > at[wdt + 2] * 0.35) return null;
      let added = 0;
      for (let k = 0; k < dist.length; k++) {
        const dd = dist[k];
        if (dd < 1 || dd > wdt + 1 || sel[k]) continue;
        if (dd <= wdt ? Math.abs(lumAt(k) - tone) <= 40 || dd === 1 : Math.abs(lumAt(k) - tone) <= 26) {
          sel[k] = 1;
          edgeSel[k] = 1;
          added++;
        }
      }
      return added ? { n: added, dark: !innerDark } : null;
    };
    edge = lightPx >= darkPx ? addEdge(light) : addEdge(dark);
  }
  let coverage = (darkPx + lightPx) / Math.max(1, boxArea);
  let grown = false;
  if (kind !== 'sfx' && coverage >= 0.012 && inkBeyond(Wr, sel, darkPx >= lightPx ? dark : light, vertical)) {
    grown = continueLines(img, Wr, sel, darkPx >= lightPx ? dark : light, vertical, avoid);
  }

  let maskData: Uint8Array;
  let usedBox = false;
  if (coverage < 0.012) {
    // nothing recognisable: clean the whole box
    maskData = new Uint8Array(ww * wh);
    for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) maskData[y * ww + x] = 1;
    usedBox = true;
  } else {
    const r = Math.max(2, Math.round(Math.min(B.w, B.h) * 0.015));
    maskData = dilate(sel, ww, wh, r);
    // blurred or soft-edged captions on a plain background: the halo beyond the dark / light
    // threshold would stay behind as ghost letters (and smear under a smooth fill). Sound
    // effects sit on artwork, where this does not apply.
    if (kind !== 'sfx') maskData = growPlainHalo(img, Wr, sel, maskData, vertical);
  }
  // ring around the mask inside B for background statistics
  const ringSel = new Uint8Array(ww * wh);
  const around = dilate(maskData, ww, wh, 3);
  const ringOuter = dilate(maskData, ww, wh, 8);
  for (let i = 0; i < ringSel.length; i++) if (ringOuter[i] && !around[i]) ringSel[i] = 1;
  const stats = sampleStats(img, Wr, ringSel);
  let bg: BgKind = stats.std < 6 ? (drift(img, Wr, ringSel) > 8 ? 'gradient' : 'flat') : stats.std < 22 ? 'gradient' : 'art';
  if (kind === 'sfx' && bg === 'gradient') bg = 'art';
  let ink = darkPx >= lightPx ? meanOf(img, Wr, sel, dark) : meanOf(img, Wr, sel, light);
  const glyphSize = usedBox ? Math.min(box0.w, box0.h) : estimateGlyphSize({ x: Wr.x, y: Wr.y, w: ww, h: wh, data: sel }, vertical);
  // outlined lettering (white letters with a black edge, or the reverse): the edge often has
  // more pixels than the letters' insides, but the colour inside is the lettering's colour
  let look: LetterLook | null = null;
  if (!usedBox && kind !== 'sfx') {
    let outer: Uint8Array | null = null, outerPx = 0, tot = 0;
    if (edge) {
      outer = edgeSel;
      outerPx = edge.n;
      for (let y = 1; y < wh - 1; y++)
        for (let x = 1; x < ww - 1; x++) {
          const k = y * ww + x;
          if (edgeSel[k] && !(sel[k - 1] && sel[k + 1] && sel[k - ww] && sel[k + ww])) tot++;
        }
    } else if (Math.min(darkPx, lightPx) > Math.max(darkPx, lightPx) * 0.18) {
      let bd = 0, bl = 0;
      for (let y = 0; y < wh; y++)
        for (let x = 0; x < ww; x++) {
          const k = y * ww + x;
          if (!sel[k]) continue;
          if (x > 0 && x < ww - 1 && y > 0 && y < wh - 1 && sel[k - 1] && sel[k + 1] && sel[k - ww] && sel[k + ww]) continue;
          if (dark[k]) bd++;
          else if (light[k]) bl++;
        }
      tot = bd + bl;
      outer = tot > 24 ? (bd >= tot * 0.72 ? dark : bl >= tot * 0.72 ? light : null) : null;
      if (outer) outerPx = outer === dark ? darkPx : lightPx;
    }
    if (outer && tot > 24) {
      const innerPlane = edge ? (edge.dark ? light : dark) : outer === dark ? light : dark;
      ink = meanOf(img, Wr, sel, innerPlane);
      look = { fill: ink, outline: meanOf(img, Wr, sel, outer), outlineW: Math.max(1, Math.min(glyphSize * 0.16, outerPx / tot)), lineH: glyphSize };
    }
  }

  const mask: Mask = { x: Wr.x, y: Wr.y, w: ww, h: wh, data: maskData };
  const textBox = usedBox ? box0 : maskBounds({ x: Wr.x, y: Wr.y, w: ww, h: wh, data: sel }) || box0;
  // the translation goes where all of the original was, letters beyond the box included
  let area = grown ? clampRect(rectUnion(B, expandRect(textBox, 2)), W, H) : B;
  if (bg === 'flat' || bg === 'gradient') area = growFreeRect(img, area, stats.median, 30, mask);
  return {
    textBox,
    closed: false,
    bubble: null,
    interior: null,
    mask,
    area,
    bg,
    fill: stats.median,
    ink,
    glyphSize,
    look,
  };
}

/** Is there ink right past either end of the selected text's lines (a letter the box missed)? */
function inkBeyond(Wr: Rect, sel: Uint8Array, plane: Uint8Array, vertical: boolean): boolean {
  const ww = Wr.w, wh = Wr.h;
  const b = maskBounds({ x: 0, y: 0, w: ww, h: wh, data: sel });
  if (!b) return false;
  const reach = Math.max(4, Math.round(Math.min(b.w, b.h) * 0.9));
  const has = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = Math.max(0, y0); y < Math.min(wh, y1); y++) for (let x = Math.max(0, x0); x < Math.min(ww, x1); x++) if (plane[y * ww + x] && !sel[y * ww + x]) return true;
    return false;
  };
  // also inside the text's extent: letters cut by the box edge were not selected
  if (vertical) return has(b.x, b.y - reach, b.x + b.w, b.y + 1) || has(b.x, b.y + b.h - 1, b.x + b.w, b.y + b.h + reach) || has(b.x, b.y, b.x + b.w, b.y + b.h);
  return has(b.x - reach, b.y, b.x + 1, b.y + b.h) || has(b.x + b.w - 1, b.y, b.x + b.w + reach, b.y + b.h) || has(b.x, b.y, b.x + b.w, b.y + b.h);
}

/** Is the page plain right around this box (no artwork the letters could be confused with)? */
function plainAround(img: RGBAImage, B: Rect): boolean {
  const W = img.w, H = img.h, d = img.data;
  const R = clampRect(expandRect(B, 12), W, H);
  let s = 0, s2 = 0, n = 0;
  const step = R.w * R.h > 40000 ? 2 : 1;
  for (let y = R.y; y < R.y + R.h; y += step)
    for (let x = R.x; x < R.x + R.w; x += step) {
      if (x >= B.x - 4 && x < B.x + B.w + 4 && y >= B.y - 4 && y < B.y + B.h + 4) continue;
      const j = (y * W + x) * 4;
      const v = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
      s += v;
      s2 += v * v;
      n++;
    }
  if (n < 20) return false;
  const m = s / n;
  return Math.sqrt(Math.max(0, s2 / n - m * m)) < 22;
}

/** Components cut by the edge of a window that does not end at the image edge. */
function clippedBy(Wr: Rect, img: RGBAImage) {
  return (c: Component) => (c.x0 === 0 && Wr.x > 0) || (c.y0 === 0 && Wr.y > 0) || (c.x1 === Wr.w - 1 && Wr.x + Wr.w < img.w) || (c.y1 === Wr.h - 1 && Wr.y + Wr.h < img.h);
}

/**
 * The lines letters sit on (rows of horizontal text, columns of vertical text): a test for
 * components on one of them and no taller than its letters.
 */
function textLines(seed: Uint8Array, w: number, h: number, g: number, vertical: boolean): ((c: Component) => boolean) | null {
  const bands: [number, number][] = [];
  for (const c of labelComponents(seed, w, h, true).comps) {
    if (Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1 < g * 0.35) continue;
    bands.push(vertical ? [c.x0, c.x1] : [c.y0, c.y1]);
  }
  bands.sort((a, b) => a[0] - b[0]);
  const lines: [number, number][] = [];
  for (const b of bands) {
    const last = lines[lines.length - 1];
    if (last && b[0] <= last[1]) last[1] = Math.max(last[1], b[1]);
    else lines.push([b[0], b[1]]);
  }
  if (!lines.length) return null;
  return (c) => {
    const lo = vertical ? c.x0 : c.y0, hi = vertical ? c.x1 : c.y1;
    const mid = (lo + hi) / 2;
    const line = lines.find(([a, b]) => mid >= a - g * 0.2 && mid <= b + g * 0.2);
    return !!line && hi - lo + 1 <= (line[1] - line[0] + 1) * 1.35 + 2;
  };
}

/**
 * Letters on the same lines as the selected text that its box missed (a sign or caption whose box
 * stops a character short, or cuts one in half). Only on a plain background, where letters stand
 * out: next to artwork, strokes of the art can look just like letters. Adds them to `sel`.
 */
function continueLines(img: RGBAImage, Wr: Rect, sel: Uint8Array, plane: Uint8Array, vertical: boolean, avoid: Rect[]): boolean {
  const ww = Wr.w, wh = Wr.h, W = img.w;
  const seed = new Uint8Array(ww * wh);
  let seedPx = 0;
  for (let i = 0; i < seed.length; i++)
    if (sel[i] && plane[i]) {
      seed[i] = 1;
      seedPx++;
    }
  if (seedPx < 12) return false;
  const g = estimateGlyphSize({ x: 0, y: 0, w: ww, h: wh, data: seed }, vertical);
  if (!(g > 4)) return false;
  // background right around the letters (a step away from their anti-aliased edges)
  const near = dilate(plane, ww, wh, 2);
  const ringO = dilate(seed, ww, wh, 8);
  const ring = new Uint8Array(ww * wh);
  for (let i = 0; i < ring.length; i++) if (ringO[i] && !near[i]) ring[i] = 1;
  const st = sampleStats(img, Wr, ring);
  if (st.std >= 22) return false;
  const bgL = lumaOf(st.median);
  const onLine = textLines(seed, ww, wh, g, vertical);
  if (!onLine) return false;
  const lum = (x: number, y: number) => {
    const j = ((Wr.y + y) * W + Wr.x + x) * 4;
    return (img.data[j] * 77 + img.data[j + 1] * 150 + img.data[j + 2] * 29) >> 8;
  };
  const accept = (c: Component) => {
    if (!onLine(c)) return false;
    // on the same plain background as the text
    let s = 0, s2 = 0, n = 0;
    for (let y = Math.max(0, c.y0 - 4); y <= Math.min(wh - 1, c.y1 + 4); y++)
      for (let x = Math.max(0, c.x0 - 4); x <= Math.min(ww - 1, c.x1 + 4); x++) {
        if (near[y * ww + x]) continue;
        const v = lum(x, y);
        s += v;
        s2 += v * v;
        n++;
      }
    if (n < 8) return false;
    const m = s / n, sd = Math.sqrt(Math.max(0, s2 / n - m * m));
    return Math.abs(m - bgL) <= 40 && sd < 28;
  };
  const more = chainGlyphs(plane, ww, wh, seed, { ox: Wr.x, oy: Wr.y, g, maxGap: g * 0.9, avoid, banned: clippedBy(Wr, img), accept, maxGrowth: 2.5 });
  if (!more) return false;
  let added = 0;
  for (let i = 0; i < more.length; i++)
    if (more[i] && !sel[i]) {
      sel[i] = 1;
      added++;
    }
  return added > 0;
}

/**
 * Grow a brightness-method mask over the blur / soft edge of its letters when the background
 * around them is plain. Works on the letters' neighbourhood only.
 */
function growPlainHalo(img: RGBAImage, Wr: Rect, sel: Uint8Array, mask: Uint8Array, vertical: boolean): Uint8Array {
  const ww = Wr.w, wh = Wr.h, W = img.w;
  const mb = maskBounds({ x: 0, y: 0, w: ww, h: wh, data: mask });
  if (!mb) return mask;
  const glyphSize = estimateGlyphSize({ x: 0, y: 0, w: ww, h: wh, data: sel }, vertical);
  const haloMax = Math.max(2, Math.min(14, Math.round(glyphSize * 0.2)));
  const S = clampRect(expandRect(mb, haloMax + 11), ww, wh);
  const sw = S.w, sh = S.h;
  const m = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) m.set(mask.subarray((S.y + y) * ww + S.x, (S.y + y) * ww + S.x + sw), y * sw);
  // the background just beyond any halo
  const fo = dilate(m, sw, sh, haloMax + 9), fi = dilate(m, sw, sh, haloMax + 3);
  const far = new Uint8Array(sw * sh);
  for (let i = 0; i < far.length; i++) if (fo[i] && !fi[i]) far[i] = 1;
  const SR = { x: Wr.x + S.x, y: Wr.y + S.y, w: sw, h: sh };
  const pre = sampleStats(img, SR, far);
  if (pre.std >= 20) return mask;
  const fl = pre.median, thr = pre.std < 6 ? 9 : 16;
  let g = growMask(
    m,
    sw,
    sh,
    haloMax,
    (i) => {
      const j = ((SR.y + ((i / sw) | 0)) * W + SR.x + (i % sw)) * 4;
      return colorDist(img.data[j], img.data[j + 1], img.data[j + 2], fl[0], fl[1], fl[2]) > thr;
    },
    2.5,
  );
  g = dilate(g, sw, sh, 1);
  const out = mask.slice();
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (g[y * sw + x]) out[(S.y + y) * ww + S.x + x] = 1;
  return out;
}

function fromColorSeg(img: RGBAImage, B: Rect, box0: Rect, kind: RegionKind, seg: ColorSeg): RefineResult {
  const Wr = seg.win;
  const ww = Wr.w, wh = Wr.h;
  const around = dilate(seg.mask, ww, wh, 3);
  const ringOuter = dilate(seg.mask, ww, wh, 9);
  const ringSel = new Uint8Array(ww * wh);
  for (let i = 0; i < ringSel.length; i++) if (ringOuter[i] && !around[i]) ringSel[i] = 1;
  const stats = sampleStats(img, Wr, ringSel);
  let bg: BgKind = stats.std < 6 ? (drift(img, Wr, ringSel) > 8 ? 'gradient' : 'flat') : stats.std < 22 ? 'gradient' : 'art';
  if (kind === 'sfx' && bg === 'gradient') bg = 'art';
  // sparse specks (stars, dust) barely move the deviation, but a smooth fill would wipe them out
  // (dense dots like screentone need patch synthesis; sparse ones a smooth fill plus grain)
  if (bg === 'flat' || bg === 'gradient') {
    const sp = speckle(img, Wr, ringSel);
    if (sp > 0.03) bg = 'texture';
    else if (sp > 0.004) bg = 'gradient';
  }
  const mask: Mask = { x: Wr.x, y: Wr.y, w: ww, h: wh, data: seg.mask };
  const textBox = maskBounds({ x: Wr.x, y: Wr.y, w: ww, h: wh, data: seg.glyph }) || box0;
  // the translation goes where all of the original was, letters beyond the box included
  let area = clampRect(rectUnion(B, expandRect(textBox, 2)), img.w, img.h);
  if (bg === 'flat' || bg === 'gradient') area = growFreeRect(img, area, stats.median, 30, mask);
  return {
    textBox,
    closed: false,
    bubble: null,
    interior: null,
    mask,
    area,
    bg,
    fill: stats.median,
    ink: seg.look.fill,
    glyphSize: seg.look.lineH,
    look: seg.look,
  };
}

/** Share of selected pixels that stand out sharply from their neighbours (stars, dust, dots). */
function speckle(img: RGBAImage, R: Rect, sel: Uint8Array): number {
  const W = img.w, H = img.h, d = img.data;
  const L = (x: number, y: number) => {
    const j = (Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x))) * 4;
    return (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  };
  let n = 0, s = 0;
  for (let y = 0; y < R.h; y++)
    for (let x = 0; x < R.w; x++) {
      if (!sel[y * R.w + x]) continue;
      const px = R.x + x, py = R.y + y;
      const c = L(px, py);
      const m = (L(px - 2, py) + L(px + 2, py) + L(px, py - 2) + L(px, py + 2)) / 4;
      n++;
      if (Math.abs(c - m) > 30) s++;
    }
  return n < 50 ? 0 : s / n;
}

function meanOf(img: RGBAImage, R: Rect, sel: Uint8Array, plane: Uint8Array): RGB {
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let y = 0; y < R.h; y++) {
    for (let x = 0; x < R.w; x++) {
      const k = y * R.w + x;
      if (!sel[k] || !plane[k]) continue;
      const j = ((R.y + y) * img.w + R.x + x) * 4;
      sr += img.data[j];
      sg += img.data[j + 1];
      sb += img.data[j + 2];
      n++;
    }
  }
  if (!n) return [0, 0, 0];
  return [sr / n, sg / n, sb / n];
}

/**
 * Grow a rect into surrounding space that has the background colour (or is part of the
 * cleaning mask) — lets longer translations breathe on flat backgrounds.
 */
function growFreeRect(img: RGBAImage, start: Rect, fill: RGB, tol: number, mask: Mask): Rect {
  const W = img.w, H = img.h;
  let r = { ...start };
  const maxGx = Math.round(start.w * 0.35) + 4;
  const maxGy = Math.round(start.h * 0.3) + 4;
  const step = Math.max(2, Math.round(Math.min(start.w, start.h) * 0.04));
  const free = (x: number, y: number) => {
    const mx = x - mask.x, my = y - mask.y;
    if (mx >= 0 && my >= 0 && mx < mask.w && my < mask.h && mask.data[my * mask.w + mx]) return true;
    const j = (y * W + x) * 4;
    return colorDist(img.data[j], img.data[j + 1], img.data[j + 2], fill[0], fill[1], fill[2]) <= tol;
  };
  const stripOk = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < 0 || y0 < 0 || x1 > W || y1 > H) return false;
    let ok = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      n++;
      if (free(x, y)) ok++;
    }
    return n > 0 && ok / n >= 0.985;
  };
  let grown = true, gx = 0, gy = 0;
  while (grown) {
    grown = false;
    if (gx < maxGx) {
      if (stripOk(r.x - step, r.y, r.x, r.y + r.h) && stripOk(r.x + r.w, r.y, r.x + r.w + step, r.y + r.h)) {
        r = { x: r.x - step, y: r.y, w: r.w + 2 * step, h: r.h };
        gx += step;
        grown = true;
      }
    }
    if (gy < maxGy) {
      if (stripOk(r.x, r.y - step, r.x + r.w, r.y) && stripOk(r.x, r.y + r.h, r.x + r.w, r.y + r.h + step)) {
        r = { x: r.x, y: r.y - step, w: r.w, h: r.h + 2 * step };
        gy += step;
        grown = true;
      }
    }
  }
  return r;
}

interface ChainOpts {
  /** page position of the plane's top-left pixel */
  ox: number;
  oy: number;
  /** glyph size of the seed text */
  g: number;
  /** largest gap between neighbouring letters (columns, characters) */
  maxGap: number;
  /** the page's other text blocks: their letters are theirs to clean */
  avoid: Rect[];
  /** components that can never be letters here (cut by the window) */
  banned?: (c: Component) => boolean;
  /** components touching these pixels can never be letters here (a bubble's outline and tail) */
  bannedPx?: Uint8Array;
  /** further test for a candidate (on the text's line, on the text's background) */
  accept?: (c: Component) => boolean;
  /** give up when the chain grows past this many times the seed's pixels (not text after all) */
  maxGrowth?: number;
}

/**
 * Letters next to a text block that its box missed: the model's boxes are often a column or a
 * few characters short (a second column of the same speech, the last characters of a sign).
 * Components of `plane` no bigger than a glyph that continue the seed text across small gaps are
 * chained to it; tiny marks inside the found letters' cells (dakuten, dots, commas) come along.
 * Glyph-sized seed components are taken whole (a box edge must not cut a letter in half).
 * Returns the pixels to add, or null.
 */
function chainGlyphs(plane: Uint8Array, w: number, h: number, seed: Uint8Array, o: ChainOpts): Uint8Array | null {
  if (!(o.g > 2)) return null;
  const { labels, comps } = labelComponents(plane, w, h, true);
  if (!comps.length) return null;
  const n = comps.length;
  const seeded = new Uint8Array(n + 1);
  let seedPx = 0;
  for (let i = 0; i < plane.length; i++)
    if (seed[i]) {
      seedPx++;
      if (labels[i]) seeded[labels[i]] = 1;
    }
  const off = new Uint8Array(n + 1);
  if (o.bannedPx) for (let i = 0; i < plane.length; i++) if (labels[i] && o.bannedPx[i]) off[labels[i]] = 1;
  const banned = (c: Component) => !!off[c.id] || !!o.banned?.(c);
  const big = o.g * 1.7, small = o.g * 0.35;
  const dims = (c: Component) => [c.x1 - c.x0 + 1, c.y1 - c.y0 + 1];
  const glyphLike = (c: Component) => {
    const [cw, ch] = dims(c);
    return cw <= big && ch <= big;
  };
  const inAvoid = (c: Component) => {
    const x0 = c.x0 + o.ox, y0 = c.y0 + o.oy, x1 = c.x1 + o.ox, y1 = c.y1 + o.oy;
    return o.avoid.some((a) => x0 < a.x + a.w && x1 >= a.x && y0 < a.y + a.h && y1 >= a.y);
  };
  const take = new Uint8Array(n + 1);
  // the chain grows from letters only (a seed may also hold a stroke of the art, or the outline)
  const chain: Component[] = [];
  for (const c of comps) {
    if (!seeded[c.id] || !glyphLike(c) || banned(c)) continue;
    chain.push(c);
    take[c.id] = 1;
  }
  if (!chain.length) return null;
  // letters, chained across small gaps
  const cand = comps.filter((c) => !seeded[c.id] && glyphLike(c) && Math.max(...dims(c)) >= small && !banned(c) && !inAvoid(c) && (!o.accept || o.accept(c)));
  if (cand.length > 400) return null;
  let added = 0;
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of cand) {
      if (take[c.id]) continue;
      for (const s of chain) {
        const gx = Math.max(0, Math.max(s.x0, c.x0) - Math.min(s.x1, c.x1) - 1);
        const gy = Math.max(0, Math.max(s.y0, c.y0) - Math.min(s.y1, c.y1) - 1);
        if (Math.hypot(gx, gy) > o.maxGap) continue;
        take[c.id] = 1;
        chain.push(c);
        added += c.area;
        grew = true;
        break;
      }
    }
  }
  if (o.maxGrowth && added > seedPx * o.maxGrowth) return null;
  // marks inside the letters' cells (the dot of "?", dakuten, a comma beside its character): a
  // cell is at least a glyph square around the letter, plus a little room
  for (const c of comps) {
    if (take[c.id] || seeded[c.id] || Math.max(...dims(c)) >= small || banned(c) || inAvoid(c)) continue;
    for (const s of chain) {
      if (!take[s.id]) continue;
      const [sw, sh] = dims(s);
      const px = Math.max(0, (o.g - sw) / 2) + o.g * 0.3, py = Math.max(0, (o.g - sh) / 2) + o.g * 0.3;
      if (c.x0 >= s.x0 - px && c.x1 <= s.x1 + px && c.y0 >= s.y0 - py && c.y1 <= s.y1 + py) {
        take[c.id] = 1;
        break;
      }
    }
  }
  // nothing beyond the seed (no new letters, no letter cut by the box edge)
  const out = new Uint8Array(w * h);
  let fresh = 0;
  for (let i = 0; i < plane.length; i++)
    if (labels[i] && take[labels[i]]) {
      out[i] = 1;
      if (!seed[i]) fresh++;
    }
  return fresh ? out : null;
}

/** Estimate the original glyph size from the projection profile of the text mask. */
export function estimateGlyphSize(m: Mask, vertical: boolean): number {
  const b = maskBounds(m);
  if (!b) return 0;
  const along = vertical ? b.w : b.h;
  const prof = new Uint32Array(along);
  for (let y = b.y - m.y; y < b.y - m.y + b.h; y++) {
    for (let x = b.x - m.x; x < b.x - m.x + b.w; x++) {
      if (m.data[y * m.w + x]) prof[vertical ? x - (b.x - m.x) : y - (b.y - m.y)]++;
    }
  }
  // count runs separated by gaps (columns for vertical text, lines for horizontal)
  const maxv = prof.reduce((a, v) => Math.max(a, v), 0);
  const thr = Math.max(1, maxv * 0.04);
  let runs = 0, inRun = false, runLens: number[] = [], cur = 0;
  for (let i = 0; i < along; i++) {
    if (prof[i] > thr) {
      if (!inRun) {
        runs++;
        inRun = true;
        cur = 0;
      }
      cur++;
    } else if (inRun) {
      inRun = false;
      runLens.push(cur);
    }
  }
  if (inRun) runLens.push(cur);
  if (!runs) return Math.min(b.w, b.h);
  // furigana columns are thin: use the larger runs
  runLens.sort((a, b2) => b2 - a);
  const main = runLens.filter((v) => v >= runLens[0] * 0.55);
  return main.reduce((a, v) => a + v, 0) / main.length;
}

/** Row-span profile of a mask; picks the run nearest the mask centroid on each row. */
export function profileFromMask(m: Mask, step = 2): { rect: Rect; profile: ShapeProfile } | null {
  const b = maskBounds(m);
  if (!b) return null;
  let sx = 0, n = 0;
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.data[y * m.w + x]) {
    sx += x;
    n++;
  }
  const cx = sx / Math.max(1, n) + m.x;
  const left: number[] = [], right: number[] = [];
  for (let yy = b.y; yy < b.y + b.h; yy += step) {
    const my = yy - m.y;
    let bestL = -1, bestR = -1, bestScore = Infinity;
    let x = b.x - m.x;
    const xEnd = b.x - m.x + b.w;
    while (x < xEnd) {
      while (x < xEnd && !m.data[my * m.w + x]) x++;
      if (x >= xEnd) break;
      const s = x;
      while (x < xEnd && m.data[my * m.w + x]) x++;
      const e = x - 1;
      const L = s + m.x, R = e + m.x;
      const score = cx < L ? L - cx : cx > R ? cx - R : -(R - L);
      if (score < bestScore) {
        bestScore = score;
        bestL = L;
        bestR = R;
      }
    }
    left.push(bestL < 0 ? -1 : bestL - b.x);
    right.push(bestR < 0 ? -1 : bestR - b.x + 1);
  }
  return { rect: b, profile: { left, right, step } };
}

/** Split a shared interior between several text boxes (joined bubbles). */
export function partitionInterior(interior: Mask, boxes: Rect[]): Mask[] {
  const outs = boxes.map(() => newMask(interior));
  for (let y = 0; y < interior.h; y++) {
    for (let x = 0; x < interior.w; x++) {
      const k = y * interior.w + x;
      if (!interior.data[k]) continue;
      const px = interior.x + x, py = interior.y + y;
      let best = 0, bd = Infinity;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        const dx = Math.max(b.x - px, 0, px - (b.x + b.w));
        const dy = Math.max(b.y - py, 0, py - (b.y + b.h));
        // slight bias toward the box centre to break ties inside overlapping boxes
        const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
        const d = Math.hypot(dx, dy) * 4 + Math.hypot(px - cx, py - cy) * 0.05;
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      outs[best].data[k] = 1;
    }
  }
  return outs;
}

/** Overlap fraction between two interiors relative to the smaller one. */
export function interiorOverlap(a: Mask, b: Mask): number {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  let both = 0, ca = 0, cb = 0;
  for (let i = 0; i < a.data.length; i++) if (a.data[i]) ca++;
  for (let i = 0; i < b.data.length; i++) if (b.data[i]) cb++;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (a.data[(y - a.y) * a.w + (x - a.x)] && b.data[(y - b.y) * b.w + (x - b.x)]) both++;
  }
  return both / Math.max(1, Math.min(ca, cb));
}
