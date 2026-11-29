/**
 * Webtoon stitching: many readers slice a long strip into stacked images at arbitrary heights,
 * cutting speech bubbles in half. When two stacked images both have text cut at their shared
 * edge, the band around the seam is analysed as one picture and the bubble is cleaned and
 * lettered across both images (the two halves of the text line up exactly).
 */
import { normalizeRegion } from '../../core/gemini';
import { clampRect, newMask, type Mask } from '../../engine/img';
import { profileFromMask } from '../../engine/refine';
import type { AnalyzeResult, RawRegion, Rect, Region, TextObj, TextStyle } from '../../shared/types';
import { uid } from '../../shared/util';
import { canvasToB64, ctx2d, makeCanvas } from './canvasUtil';
import type { PageJob, Svc } from './pageJob';

const PX_KEYS: (keyof TextStyle)[] = ['size', 'strokeWidth', 'outerStrokeWidth', 'boxPadding', 'shadowBlur', 'shadowX', 'shadowY', 'glowSize'];

export class Stitcher {
  private done = new Set<string>();
  private running = new Set<string>();

  constructor(private order: () => PageJob[], private svc: Svc) {}

  check(job: PageJob) {
    if (!this.svc.settings().stitchWebtoons) return;
    const below = this.neighbour(job, 'below');
    if (below) void this.tryPair(job, below);
    const above = this.neighbour(job, 'above');
    if (above) void this.tryPair(above, job);
  }

  private neighbour(job: PageJob, dir: 'below' | 'above'): PageJob | null {
    if (!(job.el instanceof HTMLImageElement) || !job.el.isConnected) return null;
    const r = job.el.getBoundingClientRect();
    for (const o of this.order()) {
      if (o === job || !(o.el instanceof HTMLImageElement) || !o.el.isConnected) continue;
      const q = o.el.getBoundingClientRect();
      if (Math.abs(q.left - r.left) > 3 || Math.abs(q.width - r.width) > 3) continue;
      const gap = dir === 'below' ? q.top - r.bottom : r.top - q.bottom;
      if (gap >= -3 && gap <= 8) return o;
    }
    return null;
  }

  private cut(job: PageJob, side: 'top' | 'bottom'): Region[] {
    const H = job.natural.h;
    const tol = Math.max(4, H * 0.006);
    return (job.doc?.regions || []).filter((r) => {
      if (r.ignored || r.link) return false;
      if (side === 'bottom') return r.edge === 'bottom' || r.edge === 'both' || r.rawBox.y + r.rawBox.h >= H - tol;
      return r.edge === 'top' || r.edge === 'both' || r.rawBox.y <= tol;
    });
  }

  private async tryPair(A: PageJob, B: PageJob) {
    const key = `${A.id}|${B.id}`;
    if (this.done.has(key) || this.running.has(key)) return;
    const ready = (j: PageJob) => !!j.doc && (j.status === 'done' || j.status === 'redrawing');
    if (!ready(A) || !ready(B)) return; // the other image will trigger us when it finishes
    const cutsA = this.cut(A, 'bottom');
    const cutsB = this.cut(B, 'top');
    if (!cutsA.length && !cutsB.length) {
      this.done.add(key);
      return;
    }
    this.running.add(key);
    const prev = [A.status, B.status] as const;
    const prevStage = [A.stage, B.stage] as const;
    A.setStatus('cleaning', 'Joining split bubble', A.progress);
    B.setStatus('cleaning', 'Joining split bubble', B.progress);
    try {
      await this.stitch(A, B, cutsA, cutsB);
      this.done.add(key);
    } catch (e) {
      console.warn('[MangaLens] webtoon stitch failed', e);
    } finally {
      this.running.delete(key);
      if (A.status === 'cleaning') A.setStatus(prev[0] === 'redrawing' ? 'done' : prev[0], prevStage[0], 1);
      if (B.status === 'cleaning') B.setStatus(prev[1] === 'redrawing' ? 'done' : prev[1], prevStage[1], 1);
      // a neighbouring pair may have been skipped while these two were busy
      this.check(A);
      this.check(B);
    }
  }

  private async stitch(A: PageJob, B: PageJob, cutsA: Region[], cutsB: Region[]) {
    const bmpA = await A.ensureBitmap();
    const bmpB = await B.ensureBitmap();
    const W = A.natural.w;
    const hA0 = A.natural.h;
    const kB = W / B.natural.w; // B pixels -> A pixels
    const m = Math.round(W * 0.06);
    const topA = cutsA.length ? Math.min(...cutsA.map((r) => r.rawBox.y)) : hA0 - Math.round(W * 0.25);
    const botB = cutsB.length ? Math.max(...cutsB.map((r) => (r.rawBox.y + r.rawBox.h) * kB)) : Math.round(W * 0.25);
    let bandTop = Math.max(0, topA - m);
    let bandBotB = Math.min(B.natural.h * kB, botB + m);
    // keep the band reasonably shaped
    const maxH = W * 1.6;
    if (hA0 - bandTop + bandBotB > maxH) {
      const excess = hA0 - bandTop + bandBotB - maxH;
      bandTop = Math.min(hA0 - 1, bandTop + excess / 2);
      bandBotB = Math.max(1, bandBotB - excess / 2);
    }
    const hA = Math.round(hA0 - bandTop);
    const hB = Math.round(bandBotB);
    const band = makeCanvas(W, hA + hB);
    const ctx = ctx2d(band);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmpA, 0, bandTop, W, hA, 0, 0, W, hA);
    ctx.drawImage(bmpB, 0, 0, B.natural.w, hB / kB, 0, hA, W, hB);
    const sc = Math.min(1, 1600 / Math.max(W, hA + hB));
    let send = band;
    if (sc < 1) {
      send = makeCanvas(W * sc, (hA + hB) * sc);
      ctx2d(send).drawImage(band, 0, 0, send.width, send.height);
    }
    const enc = await canvasToB64(send, 'image/jpeg', 0.92);
    const raws: RawRegion[] = [];
    const release = await this.svc.textSem.acquire(this.svc.priority(A));
    let res: AnalyzeResult;
    try {
      res = await this.svc.platform.bridge.stream<AnalyzeResult>(
        'gemini.analyze',
        {
          b64: enc.b64,
          mime: enc.mime,
          width: send.width,
          height: send.height,
          context: { ...this.svc.memory.context(this.svc.settings(), 'a band around the seam between two slices of a long vertical strip', 'webtoon') },
        },
        (ev) => {
          if (ev?.type === 'region') {
            const raw = normalizeRegion({ box_2d: ev.region.box, ...ev.region });
            if (raw) raws.push(raw);
          }
        },
      );
    } finally {
      release();
    }
    const list = raws.length ? raws : res.regions;
    const BH = hA + hB;
    const crossing = list
      .map((raw) => {
        const [y0, x0, y1, x1] = raw.box;
        return { raw, box: { x: (x0 / 1000) * W, y: (y0 / 1000) * BH, w: ((x1 - x0) / 1000) * W, h: ((y1 - y0) / 1000) * BH } };
      })
      .filter(({ box }) => box.y < hA - 2 && box.y + box.h > hA + 0.5);
    if (!crossing.length) {
      await this.cleanContinuations(A, B, kB);
      return;
    }
    for (const { raw, box } of crossing) {
      const boxA: Rect = { x: box.x, y: box.y + bandTop, w: box.w, h: box.h };
      const boxB: Rect = { x: box.x / kB, y: (box.y - hA) / kB, w: box.w / kB, h: box.h / kB };
      retire(A, clampRect(boxA, A.natural.w, A.natural.h));
      retire(B, clampRect(boxB, B.natural.w, B.natural.h));
      const link = uid('lk');
      const regA = makeRegion(raw, clampRect(boxA, A.natural.w, A.natural.h), link);
      const regB = makeRegion(raw, clampRect(boxB, B.natural.w, B.natural.h), link);
      if (regA.rawBox.h < 3 || regB.rawBox.h < 1) continue;
      if (regB.rawBox.h < 6) regB.rawBox = { ...regB.rawBox, h: Math.min(B.natural.h, 6) };
      A.doc!.regions.push(regA);
      B.doc!.regions.push(regB);
      await A.processRegions([regA], null, true);
      await B.processRegions([regB], null, true);
      unify(A, B, regA, regB, kB);
    }
    await this.cleanContinuations(A, B, kB);
    await Promise.all([A.render(true), B.render(true)]);
    A.scheduleSave(300);
    B.scheduleSave(300);
  }

  /**
   * Bubbles of the upper image that run into the seam continue at the top of the lower image;
   * glyph slivers there are too thin for any model to report, so clean them locally.
   */
  private async cleanContinuations(A: PageJob, B: PageJob, kB: number) {
    const H = A.natural.h;
    const seamBubbles = A.doc!.regions.filter((r) => r.closed && !r.ignored && r.bubble && r.bubble.y + r.bubble.h >= H - 2);
    const regs: Region[] = [];
    for (const r of seamBubbles) {
      const b = r.bubble!;
      const x = b.x / kB, w = b.w / kB;
      // skip when the lower image already handles this bubble
      if (B.doc!.regions.some((o) => !o.ignored && o.rawBox.y < 8 && o.rawBox.x < x + w && o.rawBox.x + o.rawBox.w > x)) continue;
      const box = clampRect({ x: x + w * 0.15, y: 0, w: w * 0.7, h: Math.max(6, Math.min(B.natural.h * 0.3, (b.h / kB) * 0.25)) }, B.natural.w, B.natural.h);
      if (box.w < 4 || box.h < 2) continue;
      const reg = makeRegion({ box: [0, 0, 0, 0], kind: 'dialogue', src: '', tr: '' }, box, r.link || uid('lk'));
      reg.cleanOnly = true;
      regs.push(reg);
    }
    if (!regs.length) return;
    B.doc!.regions.push(...regs);
    await B.processRegions(regs, null, true);
    // only keep the cleanup where a real bubble continuation was found
    for (const reg of regs) if (!reg.closed) {
      reg.ignored = true;
      for (const p of B.doc!.patches) if (p.regionIds?.includes(reg.id)) p.off = true;
    }
    B.scheduleRender(60);
  }
}

function overlapFrac(a: Rect, b: Rect) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  return ((x1 - x0) * (y1 - y0)) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
}

/** Hide regions that the stitched result replaces. */
function retire(job: PageJob, box: Rect) {
  const doc = job.doc!;
  for (const r of doc.regions) {
    if (r.ignored || r.link) continue;
    if (overlapFrac(r.rawBox, box) < 0.3) continue;
    r.ignored = true;
    for (const t of doc.texts) if (t.regionId === r.id) t.hidden = true;
    for (const p of doc.patches) if (p.regionIds?.includes(r.id)) p.off = true;
  }
}

function makeRegion(raw: RawRegion, rect: Rect, link: string): Region {
  return {
    id: uid('r'),
    kind: raw.kind,
    src: raw.src,
    tr: raw.tr,
    rawBox: rect,
    box: rect,
    vertical: !!raw.vertical,
    angle: raw.angle || 0,
    emphasis: raw.style || 'normal',
    edge: 'none',
    closed: false,
    bubble: null,
    bg: 'flat',
    fill: [255, 255, 255],
    ink: [0, 0, 0],
    cleanMethod: 'fill',
    link,
  };
}

/** Lay the text out over the whole bubble (both halves) and mirror it onto the lower image. */
function unify(A: PageJob, B: PageJob, regA: Region, regB: Region, kB: number) {
  const tA = A.doc!.texts.find((t) => t.regionId === regA.id);
  const tB = B.doc!.texts.find((t) => t.regionId === regB.id);
  if (!tA || !tB) return;
  const hA = A.natural.h;
  const iA = A.interiors.get(regA.id);
  const iB = B.interiors.get(regB.id);
  let rect: Rect;
  let shape: TextObj['shape'] = null;
  if (iA && iB) {
    const x0 = Math.min(iA.x, iB.x * kB), x1 = Math.max(iA.x + iA.w, (iB.x + iB.w) * kB);
    const y0 = iA.y, y1 = hA + (iB.y + iB.h) * kB;
    const mask: Mask = newMask({ x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0) });
    const put = (src: Mask, ox: number, oy: number, k: number) => {
      const w = Math.round(src.w * k), h = Math.round(src.h * k);
      for (let y = 0; y < h; y++) {
        const sy = Math.min(src.h - 1, Math.floor(y / k));
        const my = Math.round(src.y * k + oy) + y - mask.y;
        if (my < 0 || my >= mask.h) continue;
        for (let x = 0; x < w; x++) {
          const sx = Math.min(src.w - 1, Math.floor(x / k));
          if (!src.data[sy * src.w + sx]) continue;
          const mx = Math.round(src.x * k + ox) + x - mask.x;
          if (mx >= 0 && mx < mask.w) mask.data[my * mask.w + mx] = 1;
        }
      }
    };
    put(iA, 0, 0, 1);
    put(iB, 0, hA, kB);
    const prof = profileFromMask(mask, 2);
    rect = prof ? prof.rect : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    shape = prof ? prof.profile : null;
  } else {
    const bx = Math.min(tA.x, tB.x * kB), by = tA.y;
    const ex = Math.max(tA.x + tA.w, (tB.x + tB.w) * kB), ey = hA + (tB.y + tB.h) * kB;
    rect = { x: bx, y: by, w: ex - bx, h: ey - by };
  }
  tA.x = rect.x;
  tA.y = rect.y;
  tA.w = rect.w;
  tA.h = rect.h;
  tA.shape = shape;
  // use the dialogue size already chosen for the upper page
  const peer = A.doc!.texts.find((t) => t !== tA && t.kind === tA.kind && !t.userEdited && !t.hidden && t.shape);
  if (peer) tA.style.size = peer.style.size;
  tA.link = { page: B.id, text: tB.id, ox: 0, oy: hA, k: 1 / kB };
  tB.link = { page: A.id, text: tA.id, ox: 0, oy: -hA / kB, k: kB };
  mirrorText(tA, tB);
}

/** Copy content, style and geometry of `src` onto its twin (coordinates mapped through src.link). */
export function mirrorText(src: TextObj, twin: TextObj) {
  const l = src.link;
  if (!l) return;
  const k = l.k;
  twin.text = src.text;
  twin.kind = src.kind;
  twin.hidden = src.hidden;
  twin.autoFit = src.autoFit;
  twin.userEdited = src.userEdited;
  twin.x = (src.x - l.ox) * k;
  twin.y = (src.y - l.oy) * k;
  twin.w = src.w * k;
  twin.h = src.h * k;
  twin.shape = src.shape
    ? { step: src.shape.step * k, left: src.shape.left.map((v) => (v < 0 ? v : v * k)), right: src.shape.right.map((v) => (v < 0 ? v : v * k)) }
    : null;
  const st: TextStyle = { ...src.style };
  for (const key of PX_KEYS) (st as any)[key] = (src.style as any)[key] * k;
  twin.style = st;
}
