/**
 * Multi-scale PatchMatch image completion (Wexler et al. 2007 / Barnes et al. 2009).
 * Fills `hole` pixels of an RGBA crop with texture copied from the known surroundings —
 * good at continuing screentones, speed lines and backgrounds behind text.
 */
import type { RGBAImage } from './img';
import { pushPullFill } from './fill';

interface Level {
  w: number;
  h: number;
  ch: number;
  img: Float32Array; // w*h*ch
  hole: Uint8Array; // 1 = unknown
}

class Rng {
  private s: number;
  constructor(seed = 0x9e3779b9) {
    this.s = seed >>> 0 || 1;
  }
  next() {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 4294967296;
  }
  int(n: number) {
    return Math.floor(this.next() * n);
  }
}

function buildLevel0(img: RGBAImage, hole: Uint8Array, gray: boolean): Level {
  const ch = gray ? 1 : 3;
  const out = new Float32Array(img.w * img.h * ch);
  for (let i = 0, j = 0; i < img.w * img.h; i++, j += 4) {
    if (gray) out[i] = (img.data[j] * 77 + img.data[j + 1] * 150 + img.data[j + 2] * 29) / 256;
    else {
      out[i * 3] = img.data[j];
      out[i * 3 + 1] = img.data[j + 1];
      out[i * 3 + 2] = img.data[j + 2];
    }
  }
  return { w: img.w, h: img.h, ch, img: out, hole: hole.slice() };
}

function downsample(l: Level): Level {
  const w = Math.max(1, l.w >> 1), h = Math.max(1, l.h >> 1), ch = l.ch;
  const img = new Float32Array(w * h * ch);
  const hole = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0, anyHole = 0;
      const acc = [0, 0, 0];
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const sx = x * 2 + dx, sy = y * 2 + dy;
          if (sx >= l.w || sy >= l.h) continue;
          const k = sy * l.w + sx;
          if (l.hole[k]) {
            anyHole = 1;
            continue;
          }
          for (let c = 0; c < ch; c++) acc[c] += l.img[k * ch + c];
          n++;
        }
      }
      const k = y * w + x;
      hole[k] = anyHole;
      if (n) for (let c = 0; c < ch; c++) img[k * ch + c] = acc[c] / n;
    }
  }
  return { w, h, ch, img, hole };
}

/** initialise hole pixels of a level with a smooth push-pull guess */
function smoothInit(l: Level) {
  const rgba: RGBAImage = { w: l.w, h: l.h, data: new Uint8ClampedArray(l.w * l.h * 4) };
  const known = new Uint8Array(l.w * l.h);
  for (let i = 0; i < l.w * l.h; i++) {
    known[i] = l.hole[i] ? 0 : 1;
    if (l.ch === 1) {
      const v = l.img[i];
      rgba.data[i * 4] = rgba.data[i * 4 + 1] = rgba.data[i * 4 + 2] = v;
    } else {
      rgba.data[i * 4] = l.img[i * 3];
      rgba.data[i * 4 + 1] = l.img[i * 3 + 1];
      rgba.data[i * 4 + 2] = l.img[i * 3 + 2];
    }
    rgba.data[i * 4 + 3] = 255;
  }
  pushPullFill(rgba, known);
  for (let i = 0; i < l.w * l.h; i++) {
    if (!l.hole[i]) continue;
    if (l.ch === 1) l.img[i] = rgba.data[i * 4];
    else {
      l.img[i * 3] = rgba.data[i * 4];
      l.img[i * 3 + 1] = rgba.data[i * 4 + 1];
      l.img[i * 3 + 2] = rgba.data[i * 4 + 2];
    }
  }
}

export interface PatchMatchOptions {
  patchRadius?: number;
  gray?: boolean;
  /** EM iterations at the coarsest level; finer levels use fewer */
  emIters?: number;
  pmIters?: number;
  seed?: number;
  /** time budget in ms; quality degrades gracefully when exceeded */
  budgetMs?: number;
}

export function inpaintPatchMatch(src: RGBAImage, holeMask: Uint8Array, opts: PatchMatchOptions = {}): RGBAImage {
  const r = opts.patchRadius ?? 3;
  const gray = opts.gray ?? false;
  const rng = new Rng(opts.seed ?? 1234567);
  const t0 = Date.now();
  const budget = opts.budgetMs ?? 4000;

  // hole extent decides the pyramid depth
  let hx0 = src.w, hy0 = src.h, hx1 = -1, hy1 = -1, holeCount = 0;
  for (let y = 0; y < src.h; y++)
    for (let x = 0; x < src.w; x++)
      if (holeMask[y * src.w + x]) {
        holeCount++;
        if (x < hx0) hx0 = x;
        if (x > hx1) hx1 = x;
        if (y < hy0) hy0 = y;
        if (y > hy1) hy1 = y;
      }
  const out: RGBAImage = { w: src.w, h: src.h, data: new Uint8ClampedArray(src.data) };
  if (!holeCount) return out;
  const holeExtent = Math.max(hx1 - hx0 + 1, hy1 - hy0 + 1);

  const levels: Level[] = [buildLevel0(src, holeMask, gray)];
  while (true) {
    const last = levels[levels.length - 1];
    const ext = holeExtent / (1 << (levels.length - 1));
    if (ext <= r * 2 + 2 || last.w < r * 6 || last.h < r * 6 || levels.length >= 7) break;
    levels.push(downsample(last));
  }
  const coarsest = levels[levels.length - 1];
  smoothInit(coarsest);

  let nnfX: Int32Array | null = null;
  let nnfY: Int32Array | null = null;
  let prevW = 0, prevH = 0;

  for (let li = levels.length - 1; li >= 0; li--) {
    const L = levels[li];
    const { w, h, ch } = L;
    const N = w * h;
    // upsample previous solution into this level's hole pixels
    if (li < levels.length - 1) {
      const P = levels[li + 1];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const k = y * w + x;
          if (!L.hole[k]) continue;
          const px = Math.min(P.w - 1, x >> 1), py = Math.min(P.h - 1, y >> 1);
          const pk = py * P.w + px;
          for (let c = 0; c < ch; c++) L.img[k * ch + c] = P.img[pk * ch + c];
        }
      }
    }

    // valid source centres: whole patch inside image and free of holes
    const holeDil = dilateSquare(L.hole, w, h, r);
    const valid = new Uint8Array(N);
    const validList: number[] = [];
    for (let y = r; y < h - r; y++)
      for (let x = r; x < w - r; x++) {
        const k = y * w + x;
        if (!holeDil[k]) {
          valid[k] = 1;
          validList.push(k);
        }
      }
    if (!validList.length) {
      // nothing to copy from: fall back to the smooth fill
      smoothInit(L);
      continue;
    }
    // targets: patch centres overlapping the hole
    let nT = 0;
    for (let k = 0; k < N; k++) if (holeDil[k]) nT++;
    const targets = new Int32Array(nT);
    nT = 0;
    for (let k = 0; k < N; k++) if (holeDil[k]) targets[nT++] = k;

    const nnX = new Int32Array(N);
    const nnY = new Int32Array(N);
    const nnD = new Float32Array(N);
    const rand = () => validList[rng.int(validList.length)];

    const I = L.img;
    const dist = (tx: number, ty: number, sx: number, sy: number, best: number) => {
      let d = 0;
      // source patches are always whole; the target patch is too unless it touches the border
      if (tx >= r && ty >= r && tx < w - r && ty < h - r) {
        if (ch === 1) {
          for (let dy = -r; dy <= r; dy++) {
            let tk = (ty + dy) * w + tx - r, sk = (sy + dy) * w + sx - r;
            const end = tk + 2 * r + 1;
            for (; tk < end; tk++, sk++) {
              const e = I[tk] - I[sk];
              d += e * e;
            }
            if (d >= best) return d;
          }
          return d;
        }
        for (let dy = -r; dy <= r; dy++) {
          let tk = ((ty + dy) * w + tx - r) * 3, sk = ((sy + dy) * w + sx - r) * 3;
          const end = tk + (2 * r + 1) * 3;
          for (; tk < end; tk += 3, sk += 3) {
            const e0 = I[tk] - I[sk], e1 = I[tk + 1] - I[sk + 1], e2 = I[tk + 2] - I[sk + 2];
            d += e0 * e0 + e1 * e1 + e2 * e2;
          }
          if (d >= best) return d;
        }
        return d;
      }
      for (let dy = -r; dy <= r; dy++) {
        const ty2 = ty + dy;
        if (ty2 < 0 || ty2 >= h) continue;
        const sy2 = sy + dy;
        for (let dx = -r; dx <= r; dx++) {
          const tx2 = tx + dx;
          if (tx2 < 0 || tx2 >= w) continue;
          const tk = (ty2 * w + tx2) * ch;
          const sk = (sy2 * w + sx + dx) * ch;
          for (let c = 0; c < ch; c++) {
            const e = I[tk + c] - I[sk + c];
            d += e * e;
          }
        }
        if (d >= best) return d;
      }
      return d;
    };

    // init NNF (upsampled or random)
    for (const k of targets) {
      const x = k % w, y = (k / w) | 0;
      let sx = -1, sy = -1;
      if (nnfX && nnfY) {
        const px = Math.min(prevW - 1, x >> 1), py = Math.min(prevH - 1, y >> 1);
        const pk = py * prevW + px;
        const cx = nnfX[pk] * 2 + (x & 1), cy = nnfY[pk] * 2 + (y & 1);
        if (cx >= 0 && cy >= 0 && cx < w && cy < h && valid[cy * w + cx]) {
          sx = cx;
          sy = cy;
        }
      }
      if (sx < 0) {
        const q = rand();
        sx = q % w;
        sy = (q / w) | 0;
      }
      nnX[k] = sx;
      nnY[k] = sy;
      nnD[k] = dist(x, y, sx, sy, Infinity);
    }

    const levelFactor = li / Math.max(1, levels.length - 1); // 1 at coarsest, 0 at finest
    // the coarse levels decide what goes where (cheap: few pixels); the fine levels start from
    // that answer scaled up, so they only refine it: fewer rounds and a search close to home
    const fromCoarse = levels.length - 1 - li;
    const inherited = !!nnfX;
    const em = !inherited ? Math.max(1, opts.emIters ?? 4) : li <= 1 ? 1 : Math.max(1, Math.round((opts.emIters ?? 4) * (0.5 + 0.5 * levelFactor)));
    const pmIters = inherited && li <= 1 ? 2 : (opts.pmIters ?? 4);
    const maxR = inherited ? Math.max(4, Math.max(w, h) >> Math.min(5, 1 + fromCoarse)) : Math.max(w, h);

    for (let it = 0; it < em; it++) {
      // --- PatchMatch search ---
      for (let pm = 0; pm < pmIters; pm++) {
        const forward = pm % 2 === 0;
        const n = targets.length;
        for (let ti = 0; ti < n; ti++) {
          const k = targets[forward ? ti : n - 1 - ti];
          const x = k % w, y = (k / w) | 0;
          let bx = nnX[k], by = nnY[k], bd = nnD[k];
          const step = forward ? -1 : 1;
          // propagation from left/right neighbour
          const nx = x + step;
          if (nx >= 0 && nx < w) {
            const nk = y * w + nx;
            if (holeDil[nk]) {
              const cx = nnX[nk] - step, cy = nnY[nk];
              if (cx >= 0 && cx < w && valid[cy * w + cx] && (cx !== bx || cy !== by)) {
                const d = dist(x, y, cx, cy, bd);
                if (d < bd) {
                  bd = d;
                  bx = cx;
                  by = cy;
                }
              }
            }
          }
          // propagation from up/down neighbour
          const ny = y + step;
          if (ny >= 0 && ny < h) {
            const nk = ny * w + x;
            if (holeDil[nk]) {
              const cx = nnX[nk], cy = nnY[nk] - step;
              if (cy >= 0 && cy < h && valid[cy * w + cx] && (cx !== bx || cy !== by)) {
                const d = dist(x, y, cx, cy, bd);
                if (d < bd) {
                  bd = d;
                  bx = cx;
                  by = cy;
                }
              }
            }
          }
          // random search
          for (let R = maxR; R >= 1; R >>= 1) {
            const cx = Math.round(bx + (rng.next() * 2 - 1) * R);
            const cy = Math.round(by + (rng.next() * 2 - 1) * R);
            if (cx < 0 || cy < 0 || cx >= w || cy >= h || !valid[cy * w + cx]) continue;
            const d = dist(x, y, cx, cy, bd);
            if (d < bd) {
              bd = d;
              bx = cx;
              by = cy;
            }
          }
          nnX[k] = bx;
          nnY[k] = by;
          nnD[k] = bd;
        }
        if (Date.now() - t0 > budget && li > 0) break;
      }

      // --- voting ---
      // sigma from the distribution of patch distances
      const ds: number[] = [];
      for (let i = 0; i < targets.length; i += Math.max(1, (targets.length / 400) | 0)) ds.push(nnD[targets[i]]);
      ds.sort((a, b) => a - b);
      const sigma2 = Math.max(1, ds[Math.floor(ds.length * (li === 0 ? 0.5 : 0.75))] || 1);
      const acc = new Float32Array(N * ch);
      const wsum = new Float32Array(N);
      for (const k of targets) {
        const x = k % w, y = (k / w) | 0;
        const sx = nnX[k], sy = nnY[k];
        const wgt = Math.exp(-nnD[k] / (2 * sigma2)) + 1e-6;
        for (let dy = -r; dy <= r; dy++) {
          const ty = y + dy;
          if (ty < 0 || ty >= h) continue;
          for (let dx = -r; dx <= r; dx++) {
            const tx = x + dx;
            if (tx < 0 || tx >= w) continue;
            const tk = ty * w + tx;
            if (!L.hole[tk]) continue;
            const sk = ((sy + dy) * w + sx + dx) * ch;
            for (let c = 0; c < ch; c++) acc[tk * ch + c] += L.img[sk + c] * wgt;
            wsum[tk] += wgt;
          }
        }
      }
      for (let k = 0; k < N; k++) {
        if (!L.hole[k] || wsum[k] <= 0) continue;
        for (let c = 0; c < ch; c++) L.img[k * ch + c] = acc[k * ch + c] / wsum[k];
      }
      // refresh distances with the updated image
      for (const k of targets) nnD[k] = dist(k % w, (k / w) | 0, nnX[k], nnY[k], Infinity);
      if (Date.now() - t0 > budget * 1.5) break;
    }
    if (li === 0) {
      // final "best patch" assignment keeps line art and screentones crisp instead of averaged grey
      const bestD = new Float32Array(N).fill(Infinity);
      const res = new Float32Array(L.img);
      for (const k of targets) {
        const x = k % w, y = (k / w) | 0;
        const d = nnD[k];
        const sx = nnX[k], sy = nnY[k];
        for (let dy = -r; dy <= r; dy++) {
          const ty = y + dy;
          if (ty < 0 || ty >= h) continue;
          for (let dx = -r; dx <= r; dx++) {
            const tx = x + dx;
            if (tx < 0 || tx >= w) continue;
            const tk = ty * w + tx;
            if (!L.hole[tk]) continue;
            // prefer patches centred close to the pixel: penalise off-centre contributions slightly
            const dd = d * (1 + 0.04 * (Math.abs(dx) + Math.abs(dy)));
            if (dd >= bestD[tk]) continue;
            bestD[tk] = dd;
            const sk = ((sy + dy) * w + sx + dx) * ch;
            for (let c = 0; c < ch; c++) res[tk * ch + c] = L.img[sk + c];
          }
        }
      }
      L.img.set(res);
    }
    nnfX = nnX;
    nnfY = nnY;
    prevW = w;
    prevH = h;
  }

  // write back
  const L0 = levels[0];
  for (let i = 0; i < src.w * src.h; i++) {
    if (!holeMask[i]) continue;
    if (L0.ch === 1) {
      const v = L0.img[i];
      out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = v;
    } else {
      out.data[i * 4] = L0.img[i * 3];
      out.data[i * 4 + 1] = L0.img[i * 3 + 1];
      out.data[i * 4 + 2] = L0.img[i * 3 + 2];
    }
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

function dilateSquare(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let last = -1e9;
    for (let x = 0; x < w; x++) {
      // nearest hole to the left within r
      if (src[y * w + x]) last = x;
      if (x - last <= r) tmp[y * w + x] = 1;
    }
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) {
      if (src[y * w + x]) last = x;
      if (last - x <= r) tmp[y * w + x] = 1;
    }
  }
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) {
      if (tmp[y * w + x]) last = y;
      if (y - last <= r) out[y * w + x] = 1;
    }
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) {
      if (tmp[y * w + x]) last = y;
      if (last - y <= r) out[y * w + x] = 1;
    }
  }
  return out;
}
