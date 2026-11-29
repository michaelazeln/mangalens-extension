import type { RGB } from '../shared/types';
import type { RGBAImage } from './img';

/**
 * Smoothly interpolate unknown pixels (known[i] == 0) from known neighbours using a
 * push-pull pyramid. Works great for flat or gradient backgrounds (speech bubbles,
 * webtoon gradients) and as an initial guess for patch-based inpainting.
 * Operates in place on `img`.
 */
export function pushPullFill(img: RGBAImage, known: Uint8Array) {
  const levels: { w: number; h: number; c: Float32Array; wt: Float32Array }[] = [];
  let w = img.w, h = img.h;
  const c0 = new Float32Array(w * h * 3);
  const wt0 = new Float32Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    if (known[i]) {
      wt0[i] = 1;
      c0[i * 3] = img.data[j];
      c0[i * 3 + 1] = img.data[j + 1];
      c0[i * 3 + 2] = img.data[j + 2];
    }
  }
  levels.push({ w, h, c: c0, wt: wt0 });
  // push (downsample)
  while (w > 1 || h > 1) {
    const prev = levels[levels.length - 1];
    const nw = Math.max(1, (w + 1) >> 1), nh = Math.max(1, (h + 1) >> 1);
    const c = new Float32Array(nw * nh * 3);
    const wt = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let sw = 0, sr = 0, sg = 0, sb = 0;
        for (let dy = 0; dy < 2; dy++) {
          const py = y * 2 + dy;
          if (py >= h) continue;
          for (let dx = 0; dx < 2; dx++) {
            const px = x * 2 + dx;
            if (px >= w) continue;
            const k = py * w + px;
            const ww = prev.wt[k];
            if (ww <= 0) continue;
            sw += ww;
            sr += prev.c[k * 3] * ww;
            sg += prev.c[k * 3 + 1] * ww;
            sb += prev.c[k * 3 + 2] * ww;
          }
        }
        const k = y * nw + x;
        if (sw > 0) {
          c[k * 3] = sr / sw;
          c[k * 3 + 1] = sg / sw;
          c[k * 3 + 2] = sb / sw;
          wt[k] = Math.min(1, sw);
        }
      }
    }
    levels.push({ w: nw, h: nh, c, wt });
    w = nw;
    h = nh;
    if (levels.length > 24) break;
  }
  // pull (upsample + blend)
  for (let li = levels.length - 2; li >= 0; li--) {
    const fine = levels[li];
    const coarse = levels[li + 1];
    for (let y = 0; y < fine.h; y++) {
      for (let x = 0; x < fine.w; x++) {
        const k = y * fine.w + x;
        const fw = fine.wt[k];
        if (fw >= 1) continue;
        // bilinear sample of coarse at (x/2, y/2)
        const cx = Math.min(coarse.w - 1, Math.max(0, (x - 0.5) / 2));
        const cy = Math.min(coarse.h - 1, Math.max(0, (y - 0.5) / 2));
        const x0 = Math.floor(cx), y0 = Math.floor(cy);
        const x1 = Math.min(coarse.w - 1, x0 + 1), y1 = Math.min(coarse.h - 1, y0 + 1);
        const fx = cx - x0, fy = cy - y0;
        for (let ch = 0; ch < 3; ch++) {
          const a = coarse.c[(y0 * coarse.w + x0) * 3 + ch];
          const b = coarse.c[(y0 * coarse.w + x1) * 3 + ch];
          const cc = coarse.c[(y1 * coarse.w + x0) * 3 + ch];
          const d = coarse.c[(y1 * coarse.w + x1) * 3 + ch];
          const up = (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + d * fx) * fy;
          fine.c[k * 3 + ch] = fine.c[k * 3 + ch] * fw + up * (1 - fw);
        }
        fine.wt[k] = 1;
      }
    }
  }
  const top = levels[0];
  for (let i = 0, j = 0; i < img.w * img.h; i++, j += 4) {
    if (known[i]) continue;
    img.data[j] = top.c[i * 3];
    img.data[j + 1] = top.c[i * 3 + 1];
    img.data[j + 2] = top.c[i * 3 + 2];
    img.data[j + 3] = 255;
  }
}

/** Paint every masked pixel with a flat colour. */
export function flatFill(img: RGBAImage, hole: Uint8Array, color: RGB) {
  for (let i = 0, j = 0; i < img.w * img.h; i++, j += 4) {
    if (!hole[i]) continue;
    img.data[j] = color[0];
    img.data[j + 1] = color[1];
    img.data[j + 2] = color[2];
    img.data[j + 3] = 255;
  }
}

/**
 * Build a soft alpha (0..255) from a binary mask: full inside, linear falloff over `feather` px outside.
 */
export function featherMask(bin: Uint8Array, w: number, h: number, feather: number): Uint8Array {
  const out = new Uint8Array(w * h);
  if (feather <= 0) {
    for (let i = 0; i < out.length; i++) out[i] = bin[i] ? 255 : 0;
    return out;
  }
  // two-pass chamfer distance to the mask
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = bin[i] ? 0 : INF;
  const a = 1, b = Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      let v = d[k];
      if (x > 0) v = Math.min(v, d[k - 1] + a);
      if (y > 0) {
        v = Math.min(v, d[k - w] + a);
        if (x > 0) v = Math.min(v, d[k - w - 1] + b);
        if (x < w - 1) v = Math.min(v, d[k - w + 1] + b);
      }
      d[k] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const k = y * w + x;
      let v = d[k];
      if (x < w - 1) v = Math.min(v, d[k + 1] + a);
      if (y < h - 1) {
        v = Math.min(v, d[k + w] + a);
        if (x < w - 1) v = Math.min(v, d[k + w + 1] + b);
        if (x > 0) v = Math.min(v, d[k + w - 1] + b);
      }
      d[k] = v;
    }
  }
  for (let i = 0; i < out.length; i++) {
    const v = d[i];
    out[i] = v <= 0 ? 255 : v >= feather + 1 ? 0 : Math.round(255 * (1 - v / (feather + 1)));
  }
  return out;
}

/**
 * Bring fine texture (stars, dust, film grain) back into a smooth push-pull fill: the
 * surroundings' high-frequency detail is copied block by block into the hole. Blocks holding
 * lines or edges are skipped, so only sparse specks travel. `orig` is the crop before filling.
 */
export function addGrain(img: RGBAImage, hole: Uint8Array, orig: Uint8ClampedArray) {
  const { w, h } = img;
  const N = w * h;
  const BS = 12;
  // sources: at least 4 px away from the hole (no halo left-overs)
  const far = new Uint8Array(N);
  for (let i = 0; i < N; i++) far[i] = hole[i] ? 0 : 1;
  const src = erodeSq(far, w, h, 4);
  // low-pass of the known pixels (normalised box blur), high-pass = orig - low
  const r = 3;
  const sum = new Float32Array(N * 3), cnt = new Float32Array(N);
  const tmpS = new Float32Array(N * 3), tmpC = new Float32Array(N);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let c = 0, s0 = 0, s1 = 0, s2 = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) {
        const i = y * w + k;
        if (!far[i]) continue;
        c++;
        s0 += orig[i * 4];
        s1 += orig[i * 4 + 1];
        s2 += orig[i * 4 + 2];
      }
      const o = y * w + x;
      tmpC[o] = c;
      tmpS[o * 3] = s0;
      tmpS[o * 3 + 1] = s1;
      tmpS[o * 3 + 2] = s2;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let c = 0, s0 = 0, s1 = 0, s2 = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) {
        const i = k * w + x;
        c += tmpC[i];
        s0 += tmpS[i * 3];
        s1 += tmpS[i * 3 + 1];
        s2 += tmpS[i * 3 + 2];
      }
      const o = y * w + x;
      cnt[o] = c;
      sum[o * 3] = s0;
      sum[o * 3 + 1] = s1;
      sum[o * 3 + 2] = s2;
    }
  const hp = (i: number, ch: number) => (cnt[i] ? orig[i * 4 + ch] - sum[i * 3 + ch] / cnt[i] : 0);
  // usable source blocks: entirely known, sparse detail only
  const blocks: number[] = [];
  let detailed = 0;
  for (let by = 0; by + BS <= h; by += BS / 2)
    for (let bx = 0; bx + BS <= w; bx += BS / 2) {
      // only whole, compact specks travel: anything visible in the block must sit in one small
      // cluster away from the block's edge (a cut speck or a long edge would arrive as an arc)
      let ok = true, strong = 0;
      let x0 = BS, y0 = BS, x1 = -1, y1 = -1;
      for (let y = by; y < by + BS && ok; y++)
        for (let x = bx; x < bx + BS; x++) {
          const i = y * w + x;
          if (!src[i]) {
            ok = false;
            break;
          }
          const l = Math.abs(hp(i, 0) * 0.3 + hp(i, 1) * 0.59 + hp(i, 2) * 0.11);
          if (l <= 8) continue;
          if (l > 25) strong++;
          const lx = x - bx, ly = y - by;
          if (lx === 0 || ly === 0 || lx === BS - 1 || ly === BS - 1) ok = false;
          x0 = Math.min(x0, lx);
          y0 = Math.min(y0, ly);
          x1 = Math.max(x1, lx);
          y1 = Math.max(y1, ly);
        }
      if (!ok) continue;
      if (x1 >= 0 && (x1 - x0 > 6 || y1 - y0 > 6)) continue;
      blocks.push(by * w + bx);
      if (strong) detailed++;
    }
  // nothing to carry over (plain gradients stay smooth)
  if (blocks.length < 4 || !detailed) return;
  let seed = (w * 73856093) ^ (h * 19349663);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let by = 0; by < h; by += BS)
    for (let bx = 0; bx < w; bx += BS) {
      let any = false;
      for (let y = by; y < Math.min(h, by + BS) && !any; y++) for (let x = bx; x < Math.min(w, bx + BS); x++) if (hole[y * w + x]) {
        any = true;
        break;
      }
      if (!any) continue;
      const s = blocks[Math.floor(rnd() * blocks.length)];
      const sy = Math.floor(s / w), sx = s - sy * w;
      for (let y = 0; y < BS && by + y < h; y++)
        for (let x = 0; x < BS && bx + x < w; x++) {
          const d = (by + y) * w + bx + x;
          if (!hole[d]) continue;
          const si = (sy + y) * w + sx + x;
          for (let ch = 0; ch < 3; ch++) img.data[d * 4 + ch] = Math.max(0, Math.min(255, img.data[d * 4 + ch] + hp(si, ch)));
        }
    }
}

/** Square erosion (pixels outside the array count as unset). */
function erodeSq(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    const left = new Int32Array(w);
    for (let x = 0; x < w; x++) left[x] = run = src[y * w + x] ? run + 1 : 0;
    run = 0;
    for (let x = w - 1; x >= 0; x--) {
      run = src[y * w + x] ? run + 1 : 0;
      tmp[y * w + x] = left[x] > r && run > r ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    const up = new Int32Array(h);
    for (let y = 0; y < h; y++) up[y] = run = tmp[y * w + x] ? run + 1 : 0;
    run = 0;
    for (let y = h - 1; y >= 0; y--) {
      run = tmp[y * w + x] ? run + 1 : 0;
      out[y * w + x] = up[y] > r && run > r ? 1 : 0;
    }
  }
  return out;
}
