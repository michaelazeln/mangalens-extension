/**
 * Merging image-model output back into the page without disturbing untouched art:
 * align (shift + slight zoom), tone-match, sanity-check, and keep only the pixels that belong
 * to the lettering being replaced.
 *
 * Image models sometimes return a blank picture, re-frame the crop, or "clean up" artwork that
 * had nothing to do with the text. Each of those is detected here so the caller can fall back
 * to local inpainting instead of erasing part of the page.
 */
import { featherMask, pushPullFill } from './fill';
import { dilate, closeMask, labelComponents, type RGBAImage } from './img';

const lum = (d: Uint8ClampedArray, j: number) => (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;

/** Best integer shift of `b` relative to `a` (|dx|,|dy| <= range), scored where `ignore` is 0. */
export function findShift(a: RGBAImage, b: RGBAImage, ignore: Uint8Array | null, range = 4): { dx: number; dy: number; err: number } {
  const w = a.w, h = a.h;
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 40000)));
  let best = { dx: 0, dy: 0, err: Infinity };
  for (let dy = -range; dy <= range; dy++) {
    for (let dx = -range; dx <= range; dx++) {
      let err = 0, n = 0;
      for (let y = range; y < h - range; y += step) {
        for (let x = range; x < w - range; x += step) {
          const k = y * w + x;
          if (ignore && ignore[k]) continue;
          const ja = k * 4;
          const jb = ((y + dy) * w + (x + dx)) * 4;
          err += Math.abs(lum(a.data, ja) - lum(b.data, jb));
          n++;
        }
      }
      if (n < 50) continue;
      err /= n;
      if (err < best.err) best = { dx, dy, err };
    }
  }
  if (!isFinite(best.err)) best = { dx: 0, dy: 0, err: 0 };
  return best;
}

export function shiftImage(img: RGBAImage, dx: number, dy: number): RGBAImage {
  if (!dx && !dy) return img;
  const out = new Uint8ClampedArray(img.data.length);
  for (let y = 0; y < img.h; y++) {
    const sy = Math.min(img.h - 1, Math.max(0, y + dy));
    for (let x = 0; x < img.w; x++) {
      const sx = Math.min(img.w - 1, Math.max(0, x + dx));
      const d = (y * img.w + x) * 4, s = (sy * img.w + sx) * 4;
      out[d] = img.data[s];
      out[d + 1] = img.data[s + 1];
      out[d + 2] = img.data[s + 2];
      out[d + 3] = img.data[s + 3];
    }
  }
  return { w: img.w, h: img.h, data: out };
}

// ------------------------------------------------------------------ alignment with zoom
interface Small {
  w: number;
  h: number;
  l: Float32Array;
  ign: Uint8Array | null;
  f: number;
}

function downLuma(img: RGBAImage, ignore: Uint8Array | null, maxSide: number): Small {
  const f = Math.max(1, Math.ceil(Math.max(img.w, img.h) / maxSide));
  const w = Math.max(1, Math.floor(img.w / f)), h = Math.max(1, Math.floor(img.h / f));
  const l = new Float32Array(w * h);
  const ign = ignore ? new Uint8Array(w * h) : null;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0, ig = 0;
      for (let yy = y * f; yy < (y + 1) * f && yy < img.h; yy++)
        for (let xx = x * f; xx < (x + 1) * f && xx < img.w; xx++) {
          const k = yy * img.w + xx;
          s += lum(img.data, k * 4);
          n++;
          if (ignore && ignore[k]) ig++;
        }
      l[y * w + x] = s / Math.max(1, n);
      if (ign) ign[y * w + x] = ig * 2 > n ? 1 : 0;
    }
  return { w, h, l, ign, f };
}

function sampleBilinear(l: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return -1;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = l[y0 * w + x0], b = l[y0 * w + x1], c = l[y1 * w + x0], d = l[y1 * w + x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

export interface Alignment {
  /** ai pixel = (cx + (x - cx) * s + dx, cy + (y - cy) * s + dy) */
  s: number;
  dx: number;
  dy: number;
  err: number;
}

/**
 * Find how the model output is offset and zoomed relative to the original (image models often
 * re-frame by a few percent). Scored on luma where `ignore` (the edited area) is 0.
 */
export function findAlignment(orig: RGBAImage, ai: RGBAImage, ignore: Uint8Array | null): Alignment {
  // coarse search on a small copy, then refine on a larger one
  const coarse = searchAlignment(downLuma(orig, ignore, 150), downLuma(ai, null, 150), null);
  if (!coarse) return { s: 1, dx: 0, dy: 0, err: 0 };
  const fine = searchAlignment(downLuma(orig, ignore, 280), downLuma(ai, null, 280), coarse);
  return fine || coarse;
}

function searchAlignment(A: Small, B: Small, start: Alignment | null): Alignment | null {
  const w = A.w, h = A.h, cx = (w - 1) / 2, cy = (h - 1) / 2;
  const pts: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / (start ? 2500 : 900))));
  for (let y = 2; y < h - 2; y += step) for (let x = 2; x < w - 2; x += step) if (!A.ign || !A.ign[y * w + x]) pts.push(y * w + x);
  if (pts.length < 40) return null;
  const score = (s: number, dx: number, dy: number) => {
    let e = 0, n = 0;
    for (const k of pts) {
      const x = k % w, y = (k / w) | 0;
      const v = sampleBilinear(B.l, B.w, B.h, cx + (x - cx) * s + dx, cy + (y - cy) * s + dy);
      if (v < 0) continue;
      e += Math.abs(A.l[k] - v);
      n++;
    }
    return n > pts.length * 0.6 ? e / n : Infinity;
  };
  let best: Alignment = { s: 1, dx: 0, dy: 0, err: Infinity };
  // image models mostly answer in place: on smooth or sparse art (a starfield) many transforms
  // score about the same, so a move has to be clearly better than staying put
  const k0 = start && A.f ? 1 / A.f : 1;
  const prior: Alignment = start ? { s: start.s, dx: start.dx * k0, dy: start.dy * k0, err: 0 } : { s: 1, dx: 0, dy: 0, err: 0 };
  prior.err = score(prior.s, prior.dx, prior.dy);
  if (!start) {
    const range = Math.max(3, Math.round(Math.min(w, h) * 0.07));
    for (let s = 0.94; s <= 1.0601; s += 0.02)
      for (let dy = -range; dy <= range; dy++)
        for (let dx = -range; dx <= range; dx++) {
          const e = score(s, dx, dy);
          if (e < best.err) best = { s, dx, dy, err: e };
        }
  } else {
    // continue from the coarse answer, now in this level's pixels
    const k = A.f ? 1 / A.f : 1;
    const bx = start.dx * k, by = start.dy * k;
    for (let s = start.s - 0.02; s <= start.s + 0.0201; s += 0.01)
      for (let dy = -4; dy <= 4; dy++)
        for (let dx = -4; dx <= 4; dx++) {
          const e = score(s, bx + dx, by + dy);
          if (e < best.err) best = { s, dx: bx + dx, dy: by + dy, err: e };
        }
  }
  if (!isFinite(best.err)) return null;
  if (isFinite(prior.err) && best.err > prior.err * 0.97) best = prior;
  // sub-pixel touch-up
  for (const ds of [-0.005, 0, 0.005])
    for (const ddy of [-0.5, 0, 0.5])
      for (const ddx of [-0.5, 0, 0.5]) {
        const e = score(best.s + ds, best.dx + ddx, best.dy + ddy);
        if (e < best.err) best = { s: best.s + ds, dx: best.dx + ddx, dy: best.dy + ddy, err: e };
      }
  // full-resolution pixels
  return { s: best.s, dx: best.dx * A.f, dy: best.dy * A.f, err: best.err };
}

/** Resample `ai` so it lines up with the original (bilinear). */
export function warpImage(ai: RGBAImage, al: Alignment): RGBAImage {
  if (Math.abs(al.s - 1) < 1e-3 && !al.dx && !al.dy) return ai;
  const w = ai.w, h = ai.h, cx = (w - 1) / 2, cy = (h - 1) / 2;
  const out = new Uint8ClampedArray(ai.data.length);
  const d = ai.data;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sx = cx + (x - cx) * al.s + al.dx, sy = cy + (y - cy) * al.s + al.dy;
      // outside the model's frame: nothing to take from there (alpha 0 marks it)
      const outside = sx < -0.5 || sy < -0.5 || sx > w - 0.5 || sy > h - 0.5;
      sx = Math.min(w - 1, Math.max(0, sx));
      sy = Math.min(h - 1, Math.max(0, sy));
      const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = d[(y0 * w + x0) * 4 + c], b = d[(y0 * w + x1) * 4 + c], e = d[(y1 * w + x0) * 4 + c], f = d[(y1 * w + x1) * 4 + c];
        out[o + c] = a + (b - a) * fx + (e - a) * fy + (a - b - e + f) * fx * fy;
      }
      out[o + 3] = outside ? 0 : 255;
    }
  return { w, h, data: out };
}

/** Per-channel gain/offset so that `src` matches `ref` where `ignore` is 0. */
export function toneMatch(ref: RGBAImage, src: RGBAImage, ignore: Uint8Array | null): RGBAImage {
  const n0 = ref.w * ref.h;
  const step = Math.max(1, Math.floor(n0 / 60000));
  const out = new Uint8ClampedArray(src.data);
  for (let c = 0; c < 3; c++) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (let k = 0; k < n0; k += step) {
      if ((ignore && ignore[k]) || !src.data[k * 4 + 3]) continue;
      const x = src.data[k * 4 + c], y = ref.data[k * 4 + c];
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      n++;
    }
    if (n < 100) continue;
    const den = n * sxx - sx * sx;
    let gain = den > 1e-6 ? (n * sxy - sx * sy) / den : 1;
    gain = Math.max(0.75, Math.min(1.33, gain));
    const off = (sy - gain * sx) / n;
    for (let k = 0; k < n0; k++) out[k * 4 + c] = src.data[k * 4 + c] * gain + off;
  }
  return { w: src.w, h: src.h, data: out };
}

/** Black-and-white pages stay black-and-white (also removes tints left by highlight overlays). */
export function isGrayImage(img: RGBAImage): boolean {
  const n = img.w * img.h;
  const step = Math.max(1, Math.floor(n / 20000));
  let sat = 0, cnt = 0;
  for (let k = 0; k < n; k += step) {
    const j = k * 4;
    sat += Math.abs(img.data[j] - img.data[j + 1]) + Math.abs(img.data[j + 1] - img.data[j + 2]);
    cnt++;
  }
  return sat / Math.max(1, cnt) < 6;
}

export function toGray(img: RGBAImage): RGBAImage {
  const out = new Uint8ClampedArray(img.data);
  for (let j = 0; j < out.length; j += 4) {
    const v = lum(img.data, j);
    out[j] = out[j + 1] = out[j + 2] = v;
  }
  return { w: img.w, h: img.h, data: out };
}

export interface AiCompositeResult {
  patch: RGBAImage;
  changed: number;
  shift: { dx: number; dy: number; err: number };
  /** zoom of the model output relative to the original (1 = same framing) */
  scale: number;
  /** structural agreement with the original outside the edited area (-1..1) */
  ncc: number;
  /** null when the result looks right, otherwise why it should not be used */
  problem: string | null;
}

/**
 * Normalised cross-correlation of luma where `ignore` is 0 (sampled). A model output that is
 * flat where the original has detail is a mismatch (a blank answer must not pass as "close").
 */
export function nccOutside(a: RGBAImage, b: RGBAImage, ignore: Uint8Array | null): number {
  const n0 = a.w * a.h;
  const step = Math.max(1, Math.floor(n0 / 50000));
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
  for (let k = 0; k < n0; k += step) {
    if ((ignore && ignore[k]) || !b.data[k * 4 + 3]) continue;
    const x = lum(a.data, k * 4), y = lum(b.data, k * 4);
    sa += x;
    sb += y;
    saa += x * x;
    sbb += y * y;
    sab += x * y;
    n++;
  }
  if (n < 200) return 1; // nothing to compare against
  const va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
  const meanDiff = Math.abs(sa / n - sb / n);
  if (va < 4) return vb < 25 && meanDiff < 25 ? 1 : 0.3; // flat original: the output must be flat too
  if (vb < 4) return 0; // model output is blank where the page has detail
  return (sab / n - (sa / n) * (sb / n)) / Math.sqrt(va * vb);
}

/** Mean and 90th percentile of the brightness difference where `ignore` is 0. */
function diffOutside(a: RGBAImage, b: RGBAImage, ignore: Uint8Array | null): { mean: number; p90: number } {
  const n0 = a.w * a.h;
  const step = Math.max(1, Math.floor(n0 / 40000));
  const hist = new Uint32Array(256);
  let s = 0, n = 0;
  for (let k = 0; k < n0; k += step) {
    if ((ignore && ignore[k]) || !b.data[k * 4 + 3]) continue;
    const d = Math.min(255, Math.round(Math.abs(lum(a.data, k * 4) - lum(b.data, k * 4))));
    hist[d]++;
    s += d;
    n++;
  }
  if (n < 200) return { mean: 0, p90: 0 };
  let acc = 0, p90 = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= n * 0.9) {
      p90 = v;
      break;
    }
  }
  return { mean: s / n, p90 };
}

/** Mean gradient magnitude of luma inside `mask` (texture / line-art density). */
function detail(img: RGBAImage, mask: Uint8Array): { d: number; n: number } {
  const w = img.w, h = img.h;
  let s = 0, n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const k = y * w + x;
      if (!mask[k]) continue;
      const j = k * 4;
      s += Math.abs(lum(img.data, j + 4) - lum(img.data, j - 4)) + Math.abs(lum(img.data, j + w * 4) - lum(img.data, j - w * 4));
      n++;
    }
  return { d: n ? s / n : 0, n };
}

export interface CompositeOptions {
  /**
   * 'remove': the model only erases lettering (our font lettering goes on top) — accept changes
   * near the old lettering only. 'letter': the model also draws new lettering — accept changes in
   * the whole allowed area.
   */
  mode?: 'remove' | 'letter';
  /**
   * Where the model was expected to change things (lettering and its surroundings): left out
   * when lining the answer up with the page, matching its tones and checking the rest of the
   * picture is unchanged. Defaults to the allowed area.
   */
  ignore?: Uint8Array;
}

/**
 * @param orig   original crop
 * @param ai     model output, already resized to the crop size
 * @param allowed  where changes may be accepted (dilated SFX boxes / masks)
 * @param must     pixels that must be replaced regardless (local text mask)
 */
export function compositeAi(orig: RGBAImage, ai: RGBAImage, allowed: Uint8Array, must: Uint8Array | null, opts: CompositeOptions = {}): AiCompositeResult {
  const w = orig.w, h = orig.h, N = w * h;
  const mode = opts.mode || 'remove';
  const ign = opts.ignore || allowed;
  const al = findAlignment(orig, ai, ign);
  let a2 = warpImage(ai, al);
  a2 = toneMatch(orig, a2, ign);
  if (isGrayImage(orig)) a2 = toGray(a2);
  const ncc = nccOutside(orig, a2, ign);
  const shift = { dx: Math.round(al.dx), dy: Math.round(al.dy), err: al.err };

  // where the old lettering was, and a band around it (outlines, "!!", halos)
  const minDim = Math.min(w, h);
  const r1 = Math.max(3, Math.round(minDim * 0.012));
  const mustM = must || new Uint8Array(N);
  let mustCount = 0;
  for (let k = 0; k < N; k++) if (mustM[k]) mustCount++;
  const band = mustCount ? dilate(mustM, w, h, r1) : allowed;
  const near = mustCount ? dilate(mustM, w, h, Math.max(r1 * 3, Math.round(minDim * 0.03))) : allowed;

  // ---- sanity checks: blank answers and wiped artwork
  let problem: string | null = null;
  if (ncc < 0.55) {
    // smooth or sparse pictures (a night sky with a few stars) give a shaky correlation: what
    // matters is that the picture outside the lettering came back (nearly) the same
    const md = diffOutside(orig, a2, ign);
    if (!(md.mean < 10 && md.p90 < 26)) problem = ncc < 0.25 ? 'the image model returned an unusable picture' : 'the image model changed the picture around the text too much';
  }
  if (!problem && mustCount) {
    // texture right around the lettering in the original vs. what the model put where the text was
    // (the ring may reach outside the edited area: it only describes the original surroundings)
    const ring = new Uint8Array(N);
    const used = new Uint8Array(N);
    for (let k = 0; k < N; k++) {
      ring[k] = near[k] && !band[k] ? 1 : 0;
      used[k] = band[k] && allowed[k] ? 1 : 0;
    }
    const around = detail(orig, ring);
    const filled = detail(a2, used);
    if (around.n > 200 && around.d > 7 && filled.d < around.d * 0.28) problem = 'the image model left a blank patch instead of repainting the art';
  }
  if (!problem) {
    // artwork in the edited area that is not lettering should survive
    const art = new Uint8Array(N);
    let artN = 0;
    for (let k = 0; k < N; k++)
      if (allowed[k] && !near[k]) {
        art[k] = 1;
        artN++;
      }
    if (artN > 400) {
      const o = detail(orig, art), m = detail(a2, art);
      if (o.d > 8 && m.d < o.d * 0.35) problem = 'the image model erased artwork around the text';
    }
  }

  // ---- which pixels to take from the model
  const diff = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    if (!allowed[k] || !a2.data[k * 4 + 3]) continue;
    const j = k * 4;
    const d = Math.abs(lum(orig.data, j) - lum(a2.data, j));
    const dc = Math.abs(orig.data[j] - a2.data[j]) + Math.abs(orig.data[j + 1] - a2.data[j + 1]) + Math.abs(orig.data[j + 2] - a2.data[j + 2]);
    if (d > 30 || dc > 110) diff[k] = 1;
  }
  // drop speckle, close gaps, grow a little so glyph edges are included
  const { labels, comps } = labelComponents(diff, w, h, true);
  const minArea = Math.max(6, Math.round(N * 0.00002));
  const keep = new Uint8Array(comps.length + 1);
  for (const c of comps) {
    if (c.area < minArea) continue;
    // removing lettering only changes pixels at the lettering; a change elsewhere is the model
    // redrawing art it was not asked to touch
    keep[c.id] = mode === 'letter' || !mustCount ? 1 : 2;
  }
  for (let k = 0; k < N; k++) {
    const kk = keep[labels[k]];
    diff[k] = kk === 1 || (kk === 2 && near[k]) ? 1 : 0;
  }
  let m = closeMask(diff, w, h, 2);
  m = dilate(m, w, h, 2);
  if (mustCount) for (let k = 0; k < N; k++) if (band[k]) m[k] = 1;
  for (let k = 0; k < N; k++) if (!allowed[k] || !a2.data[k * 4 + 3] || (mode === 'remove' && mustCount && !near[k])) m[k] = 0;
  const alpha = featherMask(m, w, h, 2);
  // never extend feathering outside the allowed area
  const allowSoft = featherMask(allowed, w, h, 0);
  const fix = seamCorrection(orig, a2, m, w, h);
  const out = new Uint8ClampedArray(N * 4);
  let changed = 0;
  for (let k = 0; k < N; k++) {
    const a = Math.min(alpha[k], allowSoft[k]);
    if (!a) continue;
    changed++;
    const j = k * 4;
    out[j] = a2.data[j] + (fix ? fix[k * 3] : 0);
    out[j + 1] = a2.data[j + 1] + (fix ? fix[k * 3 + 1] : 0);
    out[j + 2] = a2.data[j + 2] + (fix ? fix[k * 3 + 2] : 0);
    out[j + 3] = a;
  }
  return { patch: { w, h, data: out }, changed, shift, scale: al.s, ncc, problem };
}

/**
 * Seamless blending: the model's answer is often a few shades off, or a pixel or two out of
 * place on a smooth gradient, which shows as a lighter or darker box around the patch. Measure
 * the (smoothed) difference just outside the patch and spread it smoothly across the patch, so
 * its edges meet the page exactly while the content inside stays the model's.
 */
function seamCorrection(orig: RGBAImage, ai: RGBAImage, m: Uint8Array, w: number, h: number): Float32Array | null {
  const N = w * h;
  let any = false;
  for (let k = 0; k < N; k++) if (m[k]) {
    any = true;
    break;
  }
  if (!any) return null;
  const ring = dilate(m, w, h, 6);
  // offsets on the ring (median-ish: clamp outliers like stars that moved a pixel)
  const off: RGBAImage = { w, h, data: new Uint8ClampedArray(N * 4) };
  const known = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    if (!ring[k] || m[k] || !ai.data[k * 4 + 3]) continue;
    known[k] = 1;
    const j = k * 4;
    for (let c = 0; c < 3; c++) off.data[j + c] = 128 + Math.max(-40, Math.min(40, orig.data[j + c] - ai.data[j + c]));
    off.data[j + 3] = 255;
  }
  // smooth the measured offsets along the ring before spreading them inward
  const sm = smoothKnown(off, known, w, h, 3);
  pushPullFill(sm, known);
  const fix = new Float32Array(N * 3);
  for (let k = 0; k < N; k++) {
    if (!m[k]) continue;
    for (let c = 0; c < 3; c++) fix[k * 3 + c] = sm.data[k * 4 + c] - 128;
  }
  return fix;
}

/** Box-average known pixels with their known neighbours (unknown ones are left as they are). */
function smoothKnown(img: RGBAImage, known: Uint8Array, w: number, h: number, r: number): RGBAImage {
  const out: RGBAImage = { w, h, data: new Uint8ClampedArray(img.data) };
  // integral images of values and counts
  const W1 = w + 1;
  const S = new Float64Array((w + 1) * (h + 1) * 3), C = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rc = 0, r0 = 0, r1 = 0, r2 = 0;
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (known[k]) {
        rc++;
        r0 += img.data[k * 4];
        r1 += img.data[k * 4 + 1];
        r2 += img.data[k * 4 + 2];
      }
      const i = (y + 1) * W1 + x + 1, up = y * W1 + x + 1;
      C[i] = C[up] + rc;
      S[i * 3] = S[up * 3] + r0;
      S[i * 3 + 1] = S[up * 3 + 1] + r1;
      S[i * 3 + 2] = S[up * 3 + 2] + r2;
    }
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (!known[k]) continue;
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      const a = y0 * W1 + x0, b = y0 * W1 + x1, c = y1 * W1 + x0, d = y1 * W1 + x1;
      const n = C[d] - C[b] - C[c] + C[a];
      if (!n) continue;
      for (let ch = 0; ch < 3; ch++) out.data[k * 4 + ch] = (S[d * 3 + ch] - S[b * 3 + ch] - S[c * 3 + ch] + S[a * 3 + ch]) / n;
    }
  return out;
}

/**
 * Did the model actually draw new lettering in the boxes (AI-lettered sound effects)? Compares
 * the line density inside the boxes with the original lettering's.
 */
export function hasNewLettering(orig: RGBAImage, ai: RGBAImage, boxes: { x: number; y: number; w: number; h: number }[]): boolean {
  const N = orig.w * orig.h;
  const m = new Uint8Array(N);
  for (const b of boxes) {
    const x0 = Math.max(0, Math.round(b.x + b.w * 0.1)), x1 = Math.min(orig.w, Math.round(b.x + b.w * 0.9));
    const y0 = Math.max(0, Math.round(b.y + b.h * 0.1)), y1 = Math.min(orig.h, Math.round(b.y + b.h * 0.9));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * orig.w + x] = 1;
  }
  const o = detail(orig, m), a = detail(ai, m);
  if (o.n < 50) return true;
  return a.d >= o.d * 0.45;
}

/** Choose the supported aspect ratio closest to w/h. */
export function nearestAspect(w: number, h: number, allowed: string[]): { label: string; ratio: number } {
  const r = w / h;
  let best = { label: '1:1', ratio: 1 };
  let bestErr = Infinity;
  for (const a of allowed) {
    const [x, y] = a.split(':').map(Number);
    const ar = x / y;
    const err = Math.abs(Math.log(ar / r));
    if (err < bestErr) {
      bestErr = err;
      best = { label: a, ratio: ar };
    }
  }
  return best;
}

export const ASPECTS_STANDARD = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
export const ASPECTS_EXTENDED = [...ASPECTS_STANDARD, '1:4', '4:1', '1:8', '8:1'];
