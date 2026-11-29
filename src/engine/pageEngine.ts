/**
 * Per-page CPU work: refine detected text blocks and produce cleaning patches.
 * Runs inside a Web Worker when possible (see worker.ts) or on the main thread as a fallback.
 */
import type { BgKind, LetterLook, Rect, RegionKind, RGB } from '../shared/types';
import { addGrain, featherMask, flatFill, pushPullFill } from './fill';
import {
  clampRect,
  cropImage,
  dilate,
  expandRect,
  isGrayscale,
  lumaPlane,
  maskBounds,
  type Mask,
  type RGBAImage,
} from './img';
import { inpaintPatchMatch } from './patchmatch';
import { refineRegion, type RefineContext } from './refine';

export interface RefineRequest {
  id: string;
  box: Rect;
  kind: RegionKind;
  vertical: boolean;
  /** boxes of the page's other text blocks */
  avoid?: Rect[];
}

export interface RefineOut {
  id: string;
  textBox: Rect;
  closed: boolean;
  bubble: Rect | null;
  bg: BgKind;
  fill: RGB;
  ink: RGB;
  glyphSize: number;
  area: Rect;
  interior: Mask | null;
  mask: Mask;
  look: LetterLook | null;
}

export interface CleanItem {
  id: string;
  mask: Mask;
  bg: BgKind;
  fill: RGB;
  closed: boolean;
  /** force a method; default picks from bg */
  method?: 'fill' | 'pushpull' | 'patchmatch';
}

export interface PatchOut {
  regionIds: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  /** RGBA, alpha carries the (feathered) mask */
  data: Uint8ClampedArray;
  method: string;
}

export class PageEngine {
  readonly img: RGBAImage;
  /** cumulative cleaned copy, so overlapping cleanups compose */
  readonly work: RGBAImage;
  readonly luma: Uint8Array;
  readonly gray: boolean;
  private ctx: RefineContext;

  constructor(img: RGBAImage) {
    this.img = img;
    this.work = { w: img.w, h: img.h, data: new Uint8ClampedArray(img.data) };
    this.luma = lumaPlane(img);
    this.gray = isGrayscale(img);
    this.ctx = { img, luma: this.luma, known: [], gray: this.gray };
  }

  refine(reqs: RefineRequest[]): RefineOut[] {
    const out: RefineOut[] = [];
    // closed bubbles first so open regions can be protected against them
    const order = reqs.slice().sort((a, b) => (a.kind === 'sfx' ? 1 : 0) - (b.kind === 'sfx' ? 1 : 0));
    for (const r of order) {
      const res = refineRegion(this.ctx, r.box, r.kind, r.vertical, r.avoid);
      out.push({
        id: r.id,
        textBox: res.textBox,
        closed: res.closed,
        bubble: res.bubble,
        bg: res.bg,
        fill: res.fill,
        ink: res.ink,
        glyphSize: res.glyphSize,
        area: res.area,
        interior: res.interior,
        mask: res.mask,
        look: res.look,
      });
    }
    return out;
  }

  /** Union of known bubble interiors grown over their outlines; open-region masks must not touch these. */
  private protectionAt(r: Rect): Uint8Array | null {
    const known = this.ctx.known || [];
    let any = false;
    const prot = new Uint8Array(r.w * r.h);
    for (const k of known) {
      const m = k.interior;
      if (m.x > r.x + r.w || m.y > r.y + r.h || m.x + m.w < r.x || m.y + m.h < r.y) continue;
      any = true;
      for (let y = 0; y < m.h; y++) {
        const py = m.y + y - r.y;
        if (py < 0 || py >= r.h) continue;
        for (let x = 0; x < m.w; x++) {
          const px = m.x + x - r.x;
          if (px < 0 || px >= r.w) continue;
          if (m.data[y * m.w + x]) prot[py * r.w + px] = 1;
        }
      }
    }
    if (!any) return null;
    const grow = Math.max(3, Math.round(Math.min(this.img.w, this.img.h) * 0.006));
    return dilate(prot, r.w, r.h, grow);
  }

  clean(items: CleanItem[], budgetMs = 4000): PatchOut[] {
    const patches: PatchOut[] = [];
    for (const it of items) {
      const m = it.mask;
      const mb = maskBounds(m);
      if (!mb) continue;
      const method = it.method || (it.bg === 'flat' ? 'fill' : it.bg === 'gradient' ? 'pushpull' : 'patchmatch');
      const extent = Math.max(mb.w, mb.h);
      // a smooth fill that is final (not a quick placeholder) over open art also brings back the
      // surroundings' grain (stars, dust)
      const grain = method === 'pushpull' && !it.method && !it.closed;
      const margin = method === 'patchmatch' ? Math.min(220, Math.max(36, Math.round(extent * 0.6))) : grain ? Math.min(120, Math.max(24, Math.round(extent * 0.25))) : 4;
      const R = clampRect(expandRect(mb, margin), this.img.w, this.img.h);
      const hole = new Uint8Array(R.w * R.h);
      let holeCount = 0;
      for (let y = 0; y < R.h; y++) {
        const my = R.y + y - m.y;
        if (my < 0 || my >= m.h) continue;
        for (let x = 0; x < R.w; x++) {
          const mx = R.x + x - m.x;
          if (mx < 0 || mx >= m.w) continue;
          if (m.data[my * m.w + mx]) {
            hole[y * R.w + x] = 1;
            holeCount++;
          }
        }
      }
      if (!it.closed) {
        const prot = this.protectionAt(R);
        if (prot) for (let i = 0; i < hole.length; i++) if (prot[i] && hole[i]) {
          hole[i] = 0;
          holeCount--;
        }
      }
      if (holeCount <= 0) continue;
      const crop = cropImage(this.work, R);
      if (method === 'fill') flatFill(crop, hole, it.fill);
      else if (method === 'pushpull') {
        const known = new Uint8Array(hole.length);
        for (let i = 0; i < known.length; i++) known[i] = hole[i] ? 0 : 1;
        const before = grain ? crop.data.slice() : null;
        pushPullFill(crop, known);
        if (before) addGrain(crop, hole, before);
      } else {
        const res = inpaintPatchMatch(crop, hole, { gray: this.gray, budgetMs });
        crop.data.set(res.data);
      }
      const alpha = method === 'fill' ? featherMask(hole, R.w, R.h, 0) : featherMask(hole, R.w, R.h, 1);
      // write into the working copy and build the patch (alpha = mask)
      const data = new Uint8ClampedArray(R.w * R.h * 4);
      for (let y = 0; y < R.h; y++) {
        for (let x = 0; x < R.w; x++) {
          const k = y * R.w + x;
          const a = alpha[k];
          if (!a) continue;
          const s = k * 4;
          const d = ((R.y + y) * this.img.w + R.x + x) * 4;
          data[s] = crop.data[s];
          data[s + 1] = crop.data[s + 1];
          data[s + 2] = crop.data[s + 2];
          data[s + 3] = a;
          const t = a / 255;
          this.work.data[d] = this.work.data[d] * (1 - t) + crop.data[s] * t;
          this.work.data[d + 1] = this.work.data[d + 1] * (1 - t) + crop.data[s + 1] * t;
          this.work.data[d + 2] = this.work.data[d + 2] * (1 - t) + crop.data[s + 2] * t;
        }
      }
      patches.push({ regionIds: [it.id], x: R.x, y: R.y, w: R.w, h: R.h, data, method });
    }
    return patches;
  }

  /** Apply an externally produced patch (e.g. AI redraw) to the working copy. */
  applyPatch(p: { x: number; y: number; w: number; h: number; data: Uint8ClampedArray }) {
    for (let y = 0; y < p.h; y++) {
      const dy = p.y + y;
      if (dy < 0 || dy >= this.img.h) continue;
      for (let x = 0; x < p.w; x++) {
        const dx = p.x + x;
        if (dx < 0 || dx >= this.img.w) continue;
        const s = (y * p.w + x) * 4;
        const a = p.data[s + 3] / 255;
        if (!a) continue;
        const d = (dy * this.img.w + dx) * 4;
        this.work.data[d] = this.work.data[d] * (1 - a) + p.data[s] * a;
        this.work.data[d + 1] = this.work.data[d + 1] * (1 - a) + p.data[s + 1] * a;
        this.work.data[d + 2] = this.work.data[d + 2] * (1 - a) + p.data[s + 2] * a;
      }
    }
  }
}

/** Stateless inpaint of an arbitrary crop (editor brush). */
export function inpaintCrop(img: RGBAImage, hole: Uint8Array, method: 'patchmatch' | 'pushpull' | 'fill', fill?: RGB): RGBAImage {
  const out: RGBAImage = { w: img.w, h: img.h, data: new Uint8ClampedArray(img.data) };
  if (method === 'fill' && fill) flatFill(out, hole, fill);
  else if (method === 'pushpull') {
    const known = new Uint8Array(hole.length);
    for (let i = 0; i < known.length; i++) known[i] = hole[i] ? 0 : 1;
    pushPullFill(out, known);
  } else {
    const res = inpaintPatchMatch(out, hole, { gray: isGrayscale(img), budgetMs: 6000 });
    out.data.set(res.data);
  }
  return out;
}

export { cropImage };
