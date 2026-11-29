/**
 * One page image on the site and everything we know about it: the original pixels, the
 * analysed regions, cleaning patches, typeset text, and the rendered output shown in place.
 */
import { normalizeRegion } from '../../core/gemini';
import { clampRect, expandRect, lumaPlane, rectCoverage, rectIoU, rectUnion, type Mask } from '../../engine/img';
import type { PatchOut, RefineOut } from '../../engine/pageEngine';
import { interiorOverlap, partitionInterior, profileFromMask } from '../../engine/refine';
import { planChunks, type Chunk } from '../../engine/slicer';
import { makeTextObj, nominalSize, pageBaseSize, type RegionGeometry } from '../../engine/styles';
import { computeLayout, drawTextObj, type LayoutContext } from '../../engine/textRender';
import { langByCode } from '../../shared/languages';
import { analysisFingerprint, type Settings } from '../../shared/settings';
import type { AnalyzeResult, PageDoc, PageStatus, PatchMeta, RawRegion, Rect, Region, TextObj } from '../../shared/types';
import { AbortError, hashBytes, hashString, isAbort, Semaphore, uid } from '../../shared/util';
import type { EngineClient } from '../engineClient';
import type { FontManager } from '../fonts';
import type { Platform } from '../platform/types';
import { acquire, canvasSig, reacquire, sourceSig, sourceUrl } from './acquire';
import { b64ToCanvas, canvasToB64, canvasToBlob, ctx2d, displayFormat, hasPixels, imageDataOf, isIOS, lowMemoryDevice, makeCanvas, rgbaToCanvas } from './canvasUtil';
import type { Display, Target } from './display';
import type { StoryMemory } from './memory';

export interface Svc {
  platform: Platform;
  engine: EngineClient;
  fonts: FontManager;
  display: Display;
  memory: StoryMemory;
  settings(): Settings;
  textSem: Semaphore;
  imageSem: Semaphore;
  priority(job: PageJob): number;
  onJobUpdate(job: PageJob): void;
  onJobDone(job: PageJob): void;
  /** language locked for this site in detect mode ('' while unknown or when detection is off) */
  sourceLang(): string;
  /** a page finished: its reported language counts towards detection */
  onLang(job: PageJob): void;
  toast(kind: 'info' | 'success' | 'warn' | 'error', text: string): void;
  reportError(job: PageJob, e: unknown): void;
}

interface CacheRecord {
  v: 1;
  doc: PageDoc;
  patches: Record<string, { b64: string; mime: string }>;
}

const EMPHASIS_FACTOR = { normal: 1, shout: 1.18, whisper: 0.85 } as const;
const KIND_FACTOR: Record<string, number> = { dialogue: 1, thought: 1, narration: 0.95, aside: 0.78, sign: 0.9, title: 1.4, sfx: 1 };

let jobSeq = 0;

export class PageJob {
  readonly id = `pg${++jobSeq}`;
  index = 0;
  url: string;
  name: string;
  status: PageStatus = 'idle';
  stage = '';
  progress = 0;
  error = '';
  doc: PageDoc | null = null;
  natural = { w: 0, h: 0 };
  layoutNatural = { w: 0, h: 0 };
  bitmap: ImageBitmap | null = null;
  originalBlob: Blob | null = null;
  patchCanvases = new Map<string, HTMLCanvasElement>();
  interiors = new Map<string, Mask>();
  refineCache = new Map<string, RefineOut>();
  outputUrl: string | null = null;
  outputBlob: Blob | null = null;
  outputScale = 1;
  /** what the site asked the element to show when this job was created */
  sig: string;
  /** content signature of a canvas source (to notice page flips drawn into the same canvas) */
  canvasSig = '';
  /** the element now shows something else; never put our output on it again */
  detached = false;
  /**
   * Set while translating ahead of a JS lazy-loader: `el` is an off-page image and `anchor` the
   * placeholder on the page that will receive the picture (used for position / priority).
   */
  anchor: Element | null = null;
  showingOriginal = false;
  hideText = false;
  abort: AbortController | null = null;
  engineReady = false;
  lastUsed = Date.now();
  history: string[] = [];
  future: string[] = [];
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private rendering: Promise<void> | null = null;
  private renderAgain = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  redrawPending = 0;
  /** milliseconds since the run started for each stage (for tuning and the debug dump) */
  timing: Record<string, number> = {};
  private t0 = 0;

  mark(stage: string) {
    if (!(stage in this.timing)) this.timing[stage] = Math.round(performance.now() - this.t0);
  }

  constructor(public el: Target, private svc: Svc) {
    this.url = sourceUrl(el);
    this.sig = sourceSig(el);
    this.name = fileName(this.url) || (el instanceof HTMLCanvasElement ? 'canvas' : 'image');
  }

  get isBusy() {
    return ['queued', 'loading', 'analyzing', 'cleaning', 'redrawing'].includes(this.status);
  }

  setStatus(status: PageStatus, stage = '', progress = this.progress) {
    this.status = status;
    this.stage = stage;
    this.progress = progress;
    this.svc.onJobUpdate(this);
  }

  // ------------------------------------------------------------------ original pixels
  async ensureBitmap(): Promise<ImageBitmap> {
    this.lastUsed = Date.now();
    if (this.bitmap) return this.bitmap;
    if (this.originalBlob) {
      this.bitmap = await createImageBitmap(this.originalBlob);
      return this.bitmap;
    }
    const r = await reacquire(this.url, this.svc.platform);
    this.bitmap = r.bitmap;
    this.originalBlob = r.blob;
    return this.bitmap;
  }

  private async keepOriginal(bmp: ImageBitmap) {
    try {
      const c = makeCanvas(bmp.width, bmp.height);
      ctx2d(c).drawImage(bmp, 0, 0);
      const blob = await canvasToBlob(c, 'image/png');
      c.width = c.height = 0;
      if (this.bitmap === bmp) this.originalBlob = blob;
    } catch {
      /* keep the bitmap in memory instead */
    }
  }

  releaseBitmap() {
    if (!this.originalBlob && (!this.url || /^(blob|data):/i.test(this.url))) return; // cannot get it back
    this.bitmap?.close?.();
    this.bitmap = null;
  }

  private enginePromise: Promise<void> | null = null;

  private ensureEngine(): Promise<void> {
    if (this.engineReady) return Promise.resolve();
    if (!this.enginePromise) {
      this.enginePromise = this.initEngine().finally(() => {
        this.enginePromise = null;
      });
    }
    return this.enginePromise;
  }

  private async initEngine(): Promise<void> {
    const bmp = await this.ensureBitmap();
    const id = imageDataOf(bmp, this.natural.w, this.natural.h);
    await this.svc.engine.request({ op: 'init', page: this.id, w: id.width, h: id.height, buffer: id.data.buffer as ArrayBuffer }, [id.data.buffer as ArrayBuffer]);
    this.engineReady = true;
    // re-apply existing patches so later cleanups compose correctly
    if (this.doc) {
      for (const p of this.doc.patches) {
        if (p.off || p.blend === 'color') continue;
        const c = this.patchCanvases.get(p.id);
        if (!c) continue;
        const d = ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
        await this.svc.engine.request({ op: 'apply', page: this.id, patch: { x: p.x, y: p.y, w: c.width, h: c.height, data: d.data } });
      }
    }
  }

  async releaseEngine() {
    if (!this.engineReady) return;
    this.engineReady = false;
    await this.svc.engine.request({ op: 'release', page: this.id }).catch(() => {});
  }

  // ------------------------------------------------------------------ main pipeline
  async run(mode: 'translate' | 'clean' = 'translate', force = false): Promise<void> {
    this.abort?.abort();
    const ac = new AbortController();
    this.abort = ac;
    const signal = ac.signal;
    const s = this.svc.settings();
    this.error = '';
    this.hideText = mode === 'clean';
    this.t0 = performance.now();
    this.timing = {};
    try {
      this.setStatus('loading', 'Loading image', 0.03);
      if (!this.bitmap || force) {
        const a = await acquire(this.el, this.svc.platform, signal);
        this.bitmap?.close?.();
        this.bitmap = a.bitmap;
        this.originalBlob = a.blob;
        if (a.url) this.url = a.url;
        if (a.via === 'canvas') this.canvasSig = canvasSig(this.el as HTMLCanvasElement);
        this.engineReady = false;
        if (!a.blob && /^(blob|data):/i.test(a.url)) {
          // short-lived sources (revoked blob: URLs) cannot be fetched again later: keep a copy
          void this.keepOriginal(a.bitmap);
        }
      }
      throwIf(signal);
      this.mark('acquired');
      this.natural = { w: this.bitmap.width, h: this.bitmap.height };
      if (this.anchor) {
        // translating ahead of a lazy-loader: skip things that turn out not to be pages
        const m = s.minImageSize;
        const { w, h } = this.natural;
        if (Math.max(w, h) < m * 1.5 || Math.min(w, h) < m * 0.55 || w / h > 4.5) {
          this.setStatus('idle', 'Not a page', 0);
          return;
        }
      }
      this.captureLayoutNatural();
      const key = this.cacheKey(s);
      if (!force && s.cacheResults) {
        const rec = (await this.svc.platform.bridge.call<CacheRecord | null>('cache.get', { key }).catch(() => null)) as CacheRecord | null;
        if (rec && rec.doc && rec.doc.width === this.natural.w) {
          await this.restore(rec);
          await this.svc.fonts.ensureStyles(this.doc!.texts.map((t) => t.style));
          await this.render(true);
          this.setStatus('done', 'Loaded from cache', 1);
          this.svc.onJobDone(this);
          // saved before the texture under some text was refined: finish that now
          void this.upgradePlaceholders(this.doc!);
          return;
        }
      }
      await this.analyze(signal, key);
    } catch (e) {
      if (isAbort(e) || signal.aborted) {
        this.setStatus(this.doc?.texts.length ? 'done' : 'cancelled', 'Cancelled', this.progress);
        return;
      }
      this.error = (e as Error)?.message || String(e);
      this.setStatus('error', this.error, this.progress);
      this.svc.reportError(this, e);
    }
  }

  /** Hand a job that translated a page ahead of time to the element that now shows it. */
  adopt(el: Target) {
    const ghost = this.el;
    this.el = el;
    this.anchor = null;
    this.sig = sourceSig(el);
    this.svc.display.forget(ghost);
    if (this.natural.w) this.captureLayoutNatural();
    if (this.outputUrl && !this.showingOriginal) this.reapply();
    this.svc.onJobUpdate(this);
  }

  captureLayoutNatural() {
    const el = this.el;
    if (el instanceof HTMLImageElement && el.naturalWidth) {
      if (el.getAttribute('data-ml-state') !== 'translated') this.layoutNatural = { w: el.naturalWidth, h: el.naturalHeight };
      else if (!this.layoutNatural.w) this.layoutNatural = { w: el.naturalWidth, h: el.naturalHeight };
    } else if (!this.layoutNatural.w) this.layoutNatural = { ...this.natural };
  }

  cacheKey(s: Settings): string {
    const bmp = this.bitmap;
    let content = '';
    if (bmp) {
      const c = makeCanvas(48, 48);
      const ctx = ctx2d(c, { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, 48, 48);
      content = hashBytes(ctx.getImageData(0, 0, 48, 48).data, 1);
    }
    let urlKey = '';
    try {
      const u = new URL(this.url);
      if (u.protocol.startsWith('http')) urlKey = hashString(u.origin + u.pathname);
    } catch {
      /* blob/data */
    }
    return `p1:${this.natural.w}x${this.natural.h}:${content}:${urlKey}:${hashString(analysisFingerprint(s))}`;
  }

  private newDoc(s: Settings): PageDoc {
    return {
      v: 1,
      key: '',
      url: this.url,
      width: this.natural.w,
      height: this.natural.h,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      regions: [],
      texts: [],
      images: [],
      patches: [],
      targetLang: s.targetLang,
    };
  }

  private async analyze(signal: AbortSignal, key: string) {
    const s = this.svc.settings();
    const { w, h } = this.natural;
    // drop previous result
    const doc = (this.doc = this.newDoc(s));
    doc.key = key;
    this.patchCanvases.clear();
    this.interiors.clear();
    this.refineCache.clear();
    await this.releaseEngine();
    throwIf(signal);
    const bmp = await this.ensureBitmap();
    // plan chunks on a downscaled luma copy (cheap) for tall strips
    let chunks: Chunk[] = [{ y: 0, h, overlapTop: 0 }];
    if (h > w * 2.1) {
      const sc = Math.min(1, 600 / w);
      const lw = Math.max(1, Math.round(w * sc)), lh = Math.max(1, Math.round(h * sc));
      const small = makeCanvas(lw, lh);
      ctx2d(small).drawImage(bmp, 0, 0, lw, lh);
      const sd = ctx2d(small, { willReadFrequently: true }).getImageData(0, 0, lw, lh);
      const luma = lumaPlane({ w: lw, h: lh, data: sd.data });
      chunks = planChunks(lw, lh, luma).map((c) => ({ y: Math.round(c.y / sc), h: Math.round(c.h / sc), overlapTop: Math.round(c.overlapTop / sc) }));
      chunks[chunks.length - 1].h = h - chunks[chunks.length - 1].y;
    }
    this.setStatus('analyzing', chunks.length > 1 ? `Reading text (${chunks.length} parts)` : 'Reading text', 0.08);
    // the request goes out first; the cleaning engine and the fonts get ready while the model reads
    const prep = Promise.all([
      this.ensureEngine(),
      this.svc.fonts.ensureStyles([
        { font: s.font, bold: false, italic: false },
        { font: s.font, bold: true, italic: false },
        { font: s.sfxFont, bold: false, italic: false },
      ]),
    ]);
    prep.then(() => this.mark('prepDone')).catch(() => {});
    let done = 0;
    const deferred: Region[] = [];
    const pending: Region[] = [];
    let flushing: Promise<void> = Promise.resolve();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      const batch = pending.splice(0);
      if (!batch.length) return flushing;
      flushing = flushing
        .then(() => prep)
        .then(() => this.processRegions(batch, signal, false, true).then(() => this.mark('firstProcessed')))
        .catch((e) => {
          if (!isAbort(e)) console.warn('[MangaLens] region processing failed', e);
        });
      return flushing;
    };
    const onRaw = (raw: RawRegion, chunk: Chunk) => {
      this.mark('firstRegion');
      if (this.doc !== doc) return;
      const r = this.toRegion(raw, chunk);
      if (!r || !this.acceptRegion(r)) return;
      doc.regions.push(r);
      const sfxDeferred = r.kind === 'sfx' || r.edge !== 'none';
      if (sfxDeferred) deferred.push(r);
      else {
        pending.push(r);
        // the first bubble goes up right away, later ones are batched
        if (!flushTimer) flushTimer = setTimeout(flush, this.outputUrl || doc.texts.length ? 60 : 0);
      }
    };
    const direction = s.readingDirection !== 'auto' ? s.readingDirection : h > w * 2.1 ? 'webtoon' : 'auto';
    const sourceLang = this.svc.sourceLang();
    const regionsDone: Promise<void>[] = [];
    const streams: Promise<void>[] = [];
    chunks.forEach((chunk, ci) => {
      let markDone!: () => void;
      let failDone!: (e: unknown) => void;
      const doneP = new Promise<void>((res, rej) => {
        markDone = res;
        failDone = rej;
      });
      doneP.catch(() => {});
      regionsDone.push(doneP);
      const stream = (async () => {
        const release = await this.svc.textSem.acquire(this.svc.priority(this) + ci * 0.01, signal);
        try {
          throwIf(signal);
          const enc = await this.encodeChunk(bmp, chunk, s);
          this.mark('request');
          const ctx = this.svc.memory.context(
            s,
            chunks.length > 1 ? `slice ${ci + 1} of ${chunks.length} of a long vertical strip` : undefined,
            direction as 'rtl' | 'ltr' | 'webtoon' | 'auto',
          );
          if (sourceLang) ctx.sourceLang = sourceLang;
          const res = await this.svc.platform.bridge.stream<AnalyzeResult>(
            'gemini.analyze',
            { b64: enc.b64, mime: enc.mime, width: enc.w, height: enc.h, context: ctx },
            (ev) => {
              if (ev?.type === 'region') {
                const raw = normalizeRegion({ box_2d: ev.region.box, ...ev.region }) || ev.region;
                onRaw(raw as RawRegion, chunk);
              } else if (ev?.type === 'lang') {
                if (!doc.lang && typeof ev.lang === 'string') doc.lang = ev.lang;
              } else if (ev?.type === 'regionsDone') {
                markDone();
                // only names and the summary are still to come: the next page can start now
                release();
              }
            },
            signal,
          );
          markDone();
          // names and the page summary come last; they only help the next pages
          this.svc.memory.learn(res);
          if (res.summary) doc.summary = res.summary;
          if (res.model) doc.model = res.model;
          if (res.lang && !doc.lang) doc.lang = res.lang;
        } catch (e) {
          failDone(e);
          throw e;
        } finally {
          release();
          done++;
          this.progress = Math.max(this.progress, 0.1 + 0.6 * (done / chunks.length));
          this.svc.onJobUpdate(this);
        }
      })();
      stream.catch(() => {});
      streams.push(stream);
    });
    // every text block is in: finish the page without waiting for the rest of the answer
    await Promise.all(regionsDone);
    this.mark('streamEnd');
    await flush();
    await flushing;
    throwIf(signal);
    this.mark('pendingProcessed');
    if (deferred.length) {
      this.setStatus('cleaning', 'Cleaning sound effects', 0.75);
      await prep;
      await this.processRegions(deferred, signal, true, true);
    }
    this.mark('deferredProcessed');
    const th = performance.now();
    this.harmonize();
    this.engineStats.harmonize += Math.round(performance.now() - th);
    this.setStatus('cleaning', 'Lettering', 0.9);
    // show the finished page with a fast encode now; the lossless render follows a moment later
    await this.render(false);
    this.queueFinalRender(700);
    this.mark('finalRender');
    doc.updatedAt = Date.now();
    this.scheduleSave(200);
    void this.svc.platform.bridge.call('usage.page').catch(() => {});
    this.mark('done');
    this.setStatus('done', doc.regions.length ? `${doc.texts.length} text blocks` : 'No text found', 1);
    this.svc.onLang(this);
    this.svc.onJobDone(this);
    // texture under text over artwork was filled with a quick placeholder: refine it now
    void this.upgradePlaceholders(doc);
  }

  /** Replace quick placeholder fills under text over artwork with full patch synthesis. */
  private async upgradePlaceholders(doc: PageDoc) {
    const ids = doc.regions.filter((r) => r.upgrade && r.redraw !== 'pending' && r.redraw !== 'running').map((r) => r.id);
    if (!ids.length || this.doc !== doc) return;
    try {
      await this.upgradeLocal(ids, doc);
      for (const r of doc.regions) if (ids.includes(r.id)) r.upgrade = false;
      if (this.doc === doc) this.scheduleSave(400);
    } catch (e) {
      if (!isAbort(e)) console.warn('[MangaLens] texture refinement failed', e);
    }
  }

  /**
   * The image the model reads. Gemini resizes images to a fixed token budget, so pixels beyond
   * what that budget keeps only slow the upload (noticeable on phones).
   */
  private async encodeChunk(bmp: ImageBitmap, chunk: Chunk, s: Settings) {
    const w = this.natural.w;
    const maxSide = s.detectQuality === 'ultra' ? 2048 : s.detectQuality === 'standard' || s.speed === 'fast' ? 1280 : 1600;
    const sc = Math.min(1, maxSide / Math.max(w, chunk.h));
    const cw = Math.max(1, Math.round(w * sc)), ch = Math.max(1, Math.round(chunk.h * sc));
    const c = makeCanvas(cw, ch);
    const ctx = ctx2d(c);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, chunk.y, w, chunk.h, 0, 0, cw, ch);
    // (text stays as readable to the model at this quality, in two thirds of the upload)
    const enc = await canvasToB64(c, 'image/jpeg', 0.85);
    c.width = c.height = 0;
    return { ...enc, w: cw, h: ch };
  }

  private toRegion(raw: RawRegion, chunk: Chunk): Region | null {
    const { w, h } = this.natural;
    const [y0, x0, y1, x1] = raw.box;
    const rect = clampRect({ x: (x0 / 1000) * w, y: chunk.y + (y0 / 1000) * chunk.h, w: ((x1 - x0) / 1000) * w, h: ((y1 - y0) / 1000) * chunk.h }, w, h);
    if (rect.w < 4 || rect.h < 4) return null;
    let edge = raw.edge || 'none';
    // an edge cut at a chunk boundary (not the image edge) is handled by chunk overlap
    if (edge === 'top' && chunk.y > 0) edge = 'none';
    if (edge === 'bottom' && chunk.y + chunk.h < h) edge = 'none';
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
      ...(raw.font ? { font: raw.font } : {}),
      edge,
      closed: false,
      bubble: null,
      bg: 'flat',
      fill: [255, 255, 255],
      ink: [0, 0, 0],
      cleanMethod: 'fill',
    };
  }

  /** De-duplicate regions found twice in overlapping chunks. */
  private acceptRegion(r: Region): boolean {
    const doc = this.doc!;
    for (const o of doc.regions) {
      const iou = rectIoU(o.rawBox, r.rawBox);
      const cov = Math.max(rectCoverage(o.rawBox, r.rawBox), rectCoverage(r.rawBox, o.rawBox));
      const same = norm(o.src) && norm(o.src) === norm(r.src);
      if (iou > 0.45 || (cov > 0.8 && (same || o.kind === r.kind))) {
        // keep the larger / uncut one
        if (rectUnion(o.rawBox, r.rawBox) && r.rawBox.w * r.rawBox.h > o.rawBox.w * o.rawBox.h * 1.25 && !o.closed) {
          o.rawBox = r.rawBox;
          o.src = r.src;
          o.tr = r.tr;
        }
        return false;
      }
    }
    return true;
  }

  /** Refine + clean + typeset a batch of regions. */
  /**
   * @param fast  fill text over artwork with a quick placeholder first (the page shows sooner);
   *              `upgradePlaceholders` replaces it with full patch synthesis afterwards
   */
  async processRegions(regions: Region[], signal: AbortSignal | null, final: boolean, fast = false) {
    if (!regions.length || !this.doc) return;
    const s = this.svc.settings();
    await this.ensureEngine();
    const reqs = regions.map((r) => ({ id: r.id, box: r.rawBox, kind: r.kind, vertical: r.vertical, avoid: this.otherBoxes(r) }));
    const tr0 = performance.now();
    const results = await this.svc.engine.request<RefineOut[]>({ op: 'refine', page: this.id, reqs });
    this.engineStats.refine += Math.round(performance.now() - tr0);
    if (signal?.aborted) throw new AbortError();
    const byId = new Map(results.map((r) => [r.id, r]));
    const items: { id: string; mask: Mask; bg: Region['bg']; fill: Region['fill']; closed: boolean; method?: 'fill' | 'pushpull' | 'patchmatch' }[] = [];
    for (const reg of regions) {
      const res = byId.get(reg.id);
      if (!res) continue;
      this.refineCache.set(reg.id, res);
      reg.box = res.textBox;
      reg.closed = res.closed;
      reg.bubble = res.bubble;
      reg.bg = res.bg;
      reg.fill = res.fill;
      reg.ink = res.ink;
      reg.look = res.look;
      if (res.interior) this.interiors.set(reg.id, res.interior);
      const keepSfx = reg.kind === 'sfx' && s.sfxMode === 'keep';
      if (keepSfx) {
        reg.cleanMethod = 'none';
        continue;
      }
      reg.cleanMethod = res.bg === 'flat' ? 'fill' : res.bg === 'gradient' ? 'fill' : 'inpaint';
      const aiLater = this.wantsAi(reg, s);
      if (aiLater) reg.redraw = 'pending';
      // the image model will repaint big areas shortly: use a fast smooth placeholder instead of
      // spending seconds on patch synthesis (upgraded to PatchMatch if the redraw fails)
      const big = res.mask.w * res.mask.h > 9000;
      const overArt = res.bg === 'art' || res.bg === 'texture';
      let method: 'pushpull' | undefined = aiLater && big && overArt ? 'pushpull' : undefined;
      if (!method && fast && overArt && !aiLater) {
        method = 'pushpull';
        reg.upgrade = true;
      }
      items.push({ id: reg.id, mask: res.mask, bg: res.bg, fill: res.fill, closed: res.closed, method });
    }
    if (items.length) {
      const tc0 = performance.now();
      const patches = await this.svc.engine.request<PatchOut[]>({ op: 'clean', page: this.id, items, budgetMs: final ? 5000 : 2500 });
      this.engineStats.clean += Math.round(performance.now() - tc0);
      for (const p of patches) this.addPatch(p, p.method === 'patchmatch' ? 'inpaint' : 'clean');
    }
    for (const reg of regions) {
      if (!byId.has(reg.id) || reg.cleanOnly) continue;
      this.upsertTexts(reg, s);
    }
    this.scheduleRender();
  }

  /** Bubble / text masks for regions restored from the cache (they are not stored). */
  async ensureRefined(ids: string[]) {
    const doc = this.doc;
    if (!doc) return;
    const missing = doc.regions.filter((r) => ids.includes(r.id) && !this.refineCache.has(r.id));
    if (!missing.length) return;
    await this.ensureEngine();
    const results = await this.svc.engine.request<RefineOut[]>({ op: 'refine', page: this.id, reqs: missing.map((r) => ({ id: r.id, box: r.rawBox, kind: r.kind, vertical: r.vertical, avoid: this.otherBoxes(r) })) });
    if (this.doc !== doc) return;
    for (const res of results) {
      this.refineCache.set(res.id, res);
      if (res.interior && !this.interiors.has(res.id)) this.interiors.set(res.id, res.interior);
    }
  }

  /** Re-clean regions over artwork with full patch synthesis (placeholders, failed AI redraws). */
  async upgradeLocal(regionIds: string[], forDoc: PageDoc | null = this.doc) {
    if (!this.doc || this.doc !== forDoc) return;
    await this.ensureRefined(regionIds);
    if (this.doc !== forDoc) return;
    const items: { id: string; mask: Mask; bg: Region['bg']; fill: Region['fill']; closed: boolean; method: 'patchmatch' }[] = [];
    for (const id of regionIds) {
      const ref = this.refineCache.get(id);
      const reg = this.doc.regions.find((r) => r.id === id);
      if (!ref || !reg) continue;
      // smooth backgrounds were cleaned for good already (patch synthesis would only add blotches)
      if (reg.bg !== 'art' && reg.bg !== 'texture') continue;
      items.push({ id, mask: ref.mask, bg: reg.bg, fill: reg.fill, closed: reg.closed, method: 'patchmatch' });
    }
    if (!items.length) {
      this.scheduleRender(50);
      return;
    }
    await this.ensureEngine();
    const patches = await this.svc.engine.request<PatchOut[]>({ op: 'clean', page: this.id, items, budgetMs: 5000 });
    if (this.doc !== forDoc) return;
    for (const p of this.doc.patches) if (p.kind === 'clean' && p.regionIds?.some((id) => regionIds.includes(id))) p.off = true;
    for (const p of patches) this.addPatch(p, 'inpaint');
    this.scheduleRender(50);
  }

  /**
   * Custom lettering drawn over art (styled titles, glowing captions, coloured signs): the image
   * model can re-letter it in English in the original style.
   */
  customLettering(reg: Region, s: Settings): boolean {
    if (!s.matchStyle || reg.closed || reg.kind === 'sfx' || reg.ignored || reg.cleanOnly) return false;
    const lk = reg.look;
    if (!lk) return false;
    const sat = Math.max(...lk.fill) - Math.min(...lk.fill);
    if (!(lk.glow || lk.shadow || lk.outline || reg.font || sat > 60)) return false;
    // big enough to be worth an image request
    return reg.rawBox.w * reg.rawBox.h >= this.natural.w * this.natural.h * 0.004 || lk.lineH >= nominalSize(this.natural.w, this.natural.h) * 1.8;
  }

  wantsAi(reg: Region, s: Settings): boolean {
    if (s.sfxMode === 'local' || s.sfxMode === 'keep') return false;
    if (reg.closed) return false;
    if (this.customLettering(reg, s)) return true;
    if (reg.bg !== 'art' && reg.bg !== 'texture') return false;
    if (s.sfxMode === 'ai') return true;
    // hybrid: SFX of any size, other text over art only when it is big
    const area = reg.rawBox.w * reg.rawBox.h;
    return reg.kind === 'sfx' ? area > this.natural.w * this.natural.h * 0.002 : area > this.natural.w * this.natural.h * 0.02;
  }

  /** Boxes of the page's other text blocks near `r` (their letters are not its surroundings). */
  private otherBoxes(r: Region): Rect[] {
    const near = expandRect(r.rawBox, Math.max(r.rawBox.w, r.rawBox.h) * 0.8 + 60);
    return (this.doc?.regions || []).filter((o) => o !== r && !o.ignored && rectCoverage(o.rawBox, near) > 0).map((o) => o.rawBox);
  }

  addPatch(p: PatchOut, kind: PatchMeta['kind'], blend: PatchMeta['blend'] = 'source-over'): PatchMeta {
    const meta: PatchMeta = { id: uid('p'), kind, regionIds: p.regionIds, x: p.x, y: p.y, w: p.w, h: p.h, blend };
    this.patchCanvases.set(meta.id, rgbaToCanvas(p));
    this.doc!.patches.push(meta);
    return meta;
  }

  /**
   * The bubble of another block that holds this one: a block whose box crossed the bubble's
   * outline is not seen as in a bubble itself, but its lettering must share the bubble.
   */
  private hostBubble(reg: Region): string | null {
    if (reg.closed || reg.kind === 'sfx' || reg.ignored || reg.cleanOnly) return null;
    for (const o of this.doc!.regions) {
      if (o === reg || !o.closed || o.ignored || o.cleanOnly) continue;
      const m = this.interiors.get(o.id);
      if (m && centreInside(reg.rawBox, m)) return o.id;
    }
    return null;
  }

  /** Geometry for a region's text (bubble partitions for joined bubbles). */
  private geometryFor(reg: Region): RegionGeometry {
    const res = this.refineCache.get(reg.id);
    const glyph = res?.glyphSize || 0;
    const host = reg.closed && this.interiors.has(reg.id) ? reg.id : this.hostBubble(reg);
    if (host) {
      const interior = this.interiors.get(host)!;
      // regions the user removed (or that a re-read replaced) no longer claim part of the bubble;
      // blocks inside it that were not seen as in a bubble take their share (or the lettering of
      // both would be laid out over each other)
      const group = this.doc!.regions.filter(
        (o) =>
          o.id === reg.id ||
          (!o.ignored &&
            !o.cleanOnly &&
            ((o.closed && this.interiors.has(o.id) && interiorOverlap(this.interiors.get(o.id)!, interior) > 0.6) ||
              (!o.closed && o.kind !== 'sfx' && centreInside(o.rawBox, interior)))),
      );
      group.forEach((g) => (g.group = group[0].id));
      let mask: Mask = interior;
      if (group.length > 1) {
        const parts = partitionInterior(interior, group.map((g) => g.box));
        mask = parts[group.findIndex((g) => g.id === reg.id)];
      }
      const prof = profileFromMask(mask, 2);
      if (prof) return { rect: prof.rect, shape: prof.profile, glyphSize: glyph };
    }
    const { w, h } = this.natural;
    if (reg.kind === 'sfx') {
      // the model's box is the best estimate of where the lettering sits (mask bounds can include art)
      let r = clampRect(expandRect(reg.rawBox, reg.rawBox.w * 0.04, reg.rawBox.h * 0.04), w, h);
      // keep big lettering out of neighbouring speech bubbles / captions
      const obstacles = this.doc!.regions.filter((o) => o.closed && o.bubble).map((o) => o.bubble!);
      r = avoidRects(r, obstacles);
      // and off a smaller sound effect next to it, tilted as it is drawn, by lettering it a little
      // smaller (one drawn inside it is layered instead: the smaller on top)
      const near = this.doc!.regions
        .filter((o) => o !== reg && o.kind === 'sfx' && !o.ignored && !o.cleanOnly && o.rawBox.w * o.rawBox.h < reg.rawBox.w * reg.rawBox.h && !deepInside(o.rawBox, reg.rawBox))
        .map((o) => o.rawBox);
      for (let k = 0; k < 6 && near.some((b) => tiltedOverlap(r, reg.angle || 0, b)); k++) {
        r = { x: r.x + r.w * 0.03, y: r.y + r.h * 0.03, w: r.w * 0.94, h: r.h * 0.94 };
      }
      return { rect: r, shape: null, glyphSize: glyph };
    }
    let rect = res?.area || reg.rawBox;
    if (reg.bg === 'art' || reg.bg === 'texture') rect = clampRect(expandRect(rect, rect.w * 0.12, rect.h * 0.1), w, h);
    // the space around a caption may be where a neighbouring block's lettering goes
    const others = this.doc!.regions
      .filter((o) => o !== reg && !o.ignored && !o.cleanOnly && o.kind !== 'sfx')
      .map((o) => (o.closed && o.bubble ? o.bubble : o.box))
      .filter((b) => !rectsOverlap(b, reg.box));
    rect = avoidRects(rect, others);
    return { rect, shape: null, glyphSize: glyph };
  }

  private upsertTexts(reg: Region, s: Settings) {
    const doc = this.doc!;
    const geo = this.geometryFor(reg);
    // joined bubbles: re-partition siblings too
    const siblings = reg.group ? doc.regions.filter((o) => o.group === reg.group && o.id !== reg.id) : [];
    const apply = (r: Region, g: RegionGeometry) => {
      const existing = doc.texts.find((t) => t.regionId === r.id);
      if (existing) {
        if (existing.userEdited) return;
        existing.x = g.rect.x;
        existing.y = g.rect.y;
        existing.w = g.rect.w;
        existing.h = g.rect.h;
        existing.shape = g.shape;
        return;
      }
      let t: TextObj;
      if (r.kind === 'sfx' && s.sfxMode === 'keep') t = this.sfxNote(r, s);
      else t = makeTextObj(r, g, s, this.natural.w, this.natural.h);
      // sound effects sit under the dialogue lettering, smaller ones over bigger ones
      if (t.kind === 'sfx') {
        let i = 0;
        while (i < doc.texts.length && doc.texts[i].kind === 'sfx' && doc.texts[i].w * doc.texts[i].h >= t.w * t.h) i++;
        doc.texts.splice(i, 0, t);
      } else doc.texts.push(t);
    };
    apply(reg, geo);
    for (const sib of siblings) apply(sib, this.geometryFor(sib));
  }

  /** Re-derive the lettering of untouched texts from their regions (lettering settings changed). */
  restyleTexts(s: Settings) {
    const doc = this.doc;
    if (!doc) return;
    for (const t of doc.texts) {
      if (t.userEdited || !t.regionId) continue;
      const reg = doc.regions.find((r) => r.id === t.regionId);
      if (!reg) continue;
      if (reg.kind === 'sfx' && s.sfxMode === 'keep') {
        t.style.font = s.font;
        continue;
      }
      const fresh = makeTextObj(reg, { rect: { x: t.x, y: t.y, w: t.w, h: t.h }, shape: t.shape || null, glyphSize: 0 }, s, this.natural.w, this.natural.h);
      t.style = fresh.style;
    }
    this.harmonize();
  }

  private sfxNote(r: Region, s: Settings): TextObj {
    const n = nominalSize(this.natural.w, this.natural.h) * 0.72;
    const t = makeTextObj(r, { rect: r.rawBox, shape: null, glyphSize: 0 }, s, this.natural.w, this.natural.h);
    t.kind = 'aside';
    t.style.font = s.font;
    t.style.size = n;
    t.style.rotation = 0;
    t.style.color = '#000000';
    t.style.strokeWidth = 0;
    t.style.boxMode = 'fill';
    t.style.boxColor = '#ffffff';
    t.style.boxRadius = 40;
    t.style.boxPadding = n * 0.2;
    t.w = Math.max(n * 5, Math.min(r.rawBox.w, n * 9));
    t.h = n * 2.6;
    t.x = Math.max(0, Math.min(this.natural.w - t.w, r.rawBox.x + r.rawBox.w / 2 - t.w / 2));
    t.y = Math.max(0, Math.min(this.natural.h - t.h, r.rawBox.y + r.rawBox.h));
    return t;
  }

  private lc(): LayoutContext {
    const s = this.svc.settings();
    const lang = langByCode(s.targetLang);
    return { custom: s.customFonts, lang: s.targetLang, breakAnywhere: lang.script === 'cjk' || lang.code === 'th', hyphenate: lang.script === 'latin' };
  }

  /** One consistent dialogue size per page, like a professional letterer. */
  harmonize() {
    const doc = this.doc;
    if (!doc) return;
    const lc = this.lc();
    const nominal = nominalSize(this.natural.w, this.natural.h);
    const fits: number[] = [];
    const candidates = doc.texts.filter((t) => !t.userEdited && t.kind !== 'sfx' && t.shape);
    for (const t of candidates) {
      const reg = doc.regions.find((r) => r.id === t.regionId);
      const f = (KIND_FACTOR[t.kind] || 1) * EMPHASIS_FACTOR[reg?.emphasis || 'normal'];
      const probe: TextObj = { ...t, autoFit: true, style: { ...t.style, size: nominal * 1.8 } };
      const lay = computeLayout(probe, lc);
      if (lay.kind === 'flow' && !lay.res.overflow) fits.push(lay.res.size / f);
    }
    const glyphs = doc.regions
      .filter((r) => r.closed && r.kind !== 'sfx' && !r.ignored)
      .map((r) => this.refineCache.get(r.id)?.glyphSize || 0)
      .filter((g) => g > 4)
      .sort((a, b) => a - b);
    const glyphHint = glyphs.length ? glyphs[glyphs.length >> 1] : 0;
    const base = pageBaseSize(fits, this.natural.w, this.natural.h, glyphHint);
    // originals lettered larger than the page norm (shouts, titles) stay proportionally larger
    const rel = (reg: Region | undefined) => {
      const g = reg ? this.refineCache.get(reg.id)?.glyphSize || 0 : 0;
      if (!g || !glyphHint) return 1;
      const r = g / glyphHint;
      return r > 1.25 ? Math.min(2, r * 0.9) : 1;
    };
    // short exclamations ("MOVE!!") read as shouts even when the model did not flag them
    const exclaim = (t: TextObj, reg: Region) => reg.emphasis !== 'whisper' && t.kind === 'dialogue' && /[!！]\s*$/.test(t.text) && t.text.replace(/\s+/g, '').length <= 14;
    const s = this.svc.settings();
    for (const t of doc.texts) {
      if (t.userEdited || t.kind === 'sfx' || !t.autoFit) continue;
      const reg = doc.regions.find((r) => r.id === t.regionId);
      // styled titles and captions keep the size of the original lettering
      if (reg && s.matchStyle && reg.look && !reg.closed) continue;
      if (reg?.closed) {
        const boost = exclaim(t, reg) ? (reg.emphasis === 'shout' ? 1.1 : 1.22) : 1;
        // the layout still shrinks it when the bubble is too small
        t.style.size = base * (KIND_FACTOR[t.kind] || 1) * EMPHASIS_FACTOR[reg.emphasis] * rel(reg) * boost;
        continue;
      }
      if (reg && !reg.closed && (reg.bg === 'art' || reg.bg === 'texture') && t.style.strokeWidth) {
        t.style.size = base * (KIND_FACTOR[t.kind] || 1) * EMPHASIS_FACTOR[reg.emphasis];
        t.style.strokeWidth = Math.max(1.5, t.style.size * 0.16);
        continue;
      }
      if (t.kind === 'aside' && t.style.boxMode === 'fill') continue;
      t.style.size = base * (KIND_FACTOR[t.kind] || 1) * EMPHASIS_FACTOR[reg?.emphasis || 'normal'];
    }
  }

  // ------------------------------------------------------------------ rendering
  scheduleRender(delay?: number) {
    // nothing on screen yet: show it as soon as possible
    const d = delay ?? (this.outputUrl ? 300 : 16);
    if (!this.renderTimer) {
      this.renderTimer = setTimeout(() => {
        this.renderTimer = null;
        void this.render(false);
      }, d);
    }
    // quick renders are JPEG; once things settle, one full-quality render
    this.queueFinalRender(1200);
  }
  private finalTimer: ReturnType<typeof setTimeout> | null = null;

  /** Full-quality render after things have settled. */
  queueFinalRender(ms = 1200) {
    if (this.finalTimer) clearTimeout(this.finalTimer);
    this.finalTimer = setTimeout(() => {
      this.finalTimer = null;
      void this.render(true);
    }, ms);
  }

  render(final = false): Promise<void> {
    if (final && this.finalTimer) {
      clearTimeout(this.finalTimer);
      this.finalTimer = null;
    }
    if (this.rendering) {
      this.renderAgain = true;
      this.renderAgainFinal ||= final;
      return this.rendering.then(() => (this.rendering ? this.rendering : undefined));
    }
    this.rendering = (async () => {
      let f = final;
      try {
        do {
          this.renderAgain = false;
          await this.renderOnce(f);
          f = this.renderAgainFinal;
          this.renderAgainFinal = false;
        } while (this.renderAgain);
      } finally {
        this.rendering = null;
      }
    })();
    return this.rendering;
  }
  private renderAgainFinal = false;

  chooseScale(): number {
    const s = this.svc.settings();
    const { w, h } = this.natural;
    let scale = s.renderScale === '2' ? 2 : s.renderScale === '1' ? 1 : w < 1200 ? 2 : 1;
    const maxPx = isIOS() ? 16e6 : 40e6;
    if (w * h * scale * scale > maxPx) scale = Math.sqrt(maxPx / (w * h));
    return Math.max(0.25, scale);
  }

  /** Where a text's lines are drawn (page pixels, rotation ignored): to check nothing overlaps. */
  lineBoxes(t: TextObj): Rect[] {
    const lay = computeLayout(t, this.lc());
    if (lay.kind !== 'flow') return [{ x: t.x, y: t.y, w: t.w, h: t.h }];
    const sz = lay.res.size;
    return lay.res.lines.map((l) => ({ x: t.x + l.x, y: t.y + l.y - sz * 0.75, w: l.width, h: sz * 0.85 }));
  }

  /** Compose original + patches (+ text) at a scale. */
  async compose(scale: number, withText: boolean, opts: { hideIds?: Set<string> } = {}): Promise<HTMLCanvasElement> {
    const bmp = await this.ensureBitmap();
    const { w, h } = this.natural;
    const c = makeCanvas(w * scale, h * scale);
    const ctx = ctx2d(c);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    this.drawPatches(ctx, scale);
    if (withText && this.doc) {
      await this.svc.fonts.ensureStyles(this.doc.texts.map((t) => t.style));
      const lc = this.lc();
      for (const t of this.doc.texts) {
        if (t.hidden || opts.hideIds?.has(t.id)) continue;
        drawTextObj(ctx, t, { scale, lc });
      }
    }
    return c;
  }

  drawPatches(ctx: CanvasRenderingContext2D, scale: number) {
    if (!this.doc) return;
    // pixel patches first, colour layers last so later clean-ups never show up grey
    for (const pass of [false, true]) {
      for (const p of this.doc.patches) {
        if (p.off || (p.blend === 'color') !== pass) continue;
        const pc = this.patchCanvases.get(p.id);
        if (!pc) continue;
        ctx.save();
        ctx.globalCompositeOperation = pass ? 'color' : 'source-over';
        ctx.drawImage(pc, p.x * scale, p.y * scale, p.w * scale, p.h * scale);
        ctx.restore();
      }
    }
    for (const im of this.doc.images) {
      const pc = this.patchCanvases.get(im.blobId);
      if (!pc) continue;
      ctx.save();
      ctx.globalAlpha = im.opacity;
      ctx.translate((im.x + im.w / 2) * scale, (im.y + im.h / 2) * scale);
      ctx.rotate((im.rotation * Math.PI) / 180);
      ctx.drawImage(pc, (-im.w / 2) * scale, (-im.h / 2) * scale, im.w * scale, im.h * scale);
      ctx.restore();
    }
  }

  renderStats = { n: 0, compose: 0, encode: 0 };
  engineStats = { refine: 0, clean: 0, harmonize: 0 };

  private async renderOnce(final: boolean) {
    if (!this.doc) return;
    const s = this.svc.settings();
    let scale = this.chooseScale();
    // while a page is still being worked on it is redrawn several times: draw those at the size
    // it is shown at (sharp on screen, a fraction of the pixels); the finished page gets full detail
    if (!final && scale > 1) {
      const shown = this.el.isConnected ? this.el.getBoundingClientRect().width * (window.devicePixelRatio || 1) : 0;
      const need = shown > 0 ? shown / Math.max(1, this.natural.w) : 1;
      scale = Math.max(1, Math.min(scale, Math.ceil(need * 4) / 4));
    }
    const tc = performance.now();
    let canvas = await this.compose(scale, !this.hideText);
    // (a read-back stalls the page while the canvas is drawn, so only for the finished picture,
    // and on phones for big pages, where running out of canvas memory happens)
    const check = final || (lowMemoryDevice() && canvas.width * canvas.height > 8e6);
    let ok = !check || hasPixels(canvas);
    if (!ok && scale > 1) {
      // out of canvas memory: try once at the page's own size
      canvas.width = canvas.height = 0;
      scale = 1;
      canvas = await this.compose(scale, !this.hideText);
      ok = !check || hasPixels(canvas);
    }
    if (!ok) {
      // never replace the page with an empty picture: keep what is on screen
      canvas.width = canvas.height = 0;
      console.warn('[MangaLens] the page render came out empty (low memory?); keeping the current picture');
      return;
    }
    const te = performance.now();
    const fmt = await displayFormat(final, s.outputFormat);
    // quick JPEGs on this thread; the slower final encode in a worker
    const blob = final && fmt.type !== 'image/jpeg' ? await this.svc.engine.encode(canvas, fmt.type, fmt.q) : await canvasToBlob(canvas, fmt.type, fmt.q);
    this.renderStats.n++;
    this.renderStats.compose += Math.round(te - tc);
    this.renderStats.encode += Math.round(performance.now() - te);
    const url = URL.createObjectURL(blob);
    const outW = canvas.width;
    canvas.width = canvas.height = 0;
    const old = this.outputUrl;
    this.outputUrl = url;
    this.outputBlob = blob;
    this.outputScale = scale;
    if (!this.showingOriginal && !this.detached) {
      this.svc.display.apply(this.el, url, outW, this.layoutNatural.w || this.natural.w, this.natural, blob);
      if (this.doc.texts.some((t) => !t.hidden)) this.mark('firstPaint');
    }
    if (old) setTimeout(() => URL.revokeObjectURL(old), 4000);
    void final;
  }

  reapply() {
    if (!this.outputUrl || this.showingOriginal || this.detached) return;
    this.svc.display.apply(this.el, this.outputUrl, Math.round(this.natural.w * this.outputScale), this.layoutNatural.w || this.natural.w, this.natural, this.outputBlob || undefined);
  }

  /** The element was given another page by the site: stop showing our output on it. */
  detach() {
    this.detached = true;
    this.abort?.abort();
    this.svc.display.forget(this.el);
  }

  setShowOriginal(on: boolean) {
    if (this.detached) return;
    this.showingOriginal = on;
    if (on) this.svc.display.restore(this.el);
    else this.reapply();
    this.svc.onJobUpdate(this);
  }

  // ------------------------------------------------------------------ persistence
  scheduleSave(ms = 1200) {
    if (!this.svc.settings().cacheResults) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, ms);
  }

  async save() {
    if (!this.doc || !this.doc.key) return;
    const patches: CacheRecord['patches'] = {};
    for (const p of this.doc.patches) {
      const c = this.patchCanvases.get(p.id);
      if (c) patches[p.id] = p.kind === 'colorize' ? await canvasToB64(c, 'image/jpeg', 0.85) : await canvasToB64(c, 'image/png');
    }
    for (const im of this.doc.images) {
      const c = this.patchCanvases.get(im.blobId);
      if (c) patches[im.blobId] = await canvasToB64(c, 'image/png');
    }
    const rec: CacheRecord = { v: 1, doc: this.doc, patches };
    await this.svc.platform.bridge.call('cache.put', { key: this.doc.key, value: rec }).catch((e) => console.warn('[MangaLens] cache save failed', e));
  }

  private async restore(rec: CacheRecord) {
    this.doc = rec.doc;
    // a redraw that was running when the page was saved never finished
    for (const r of this.doc.regions) if (r.redraw === 'running') r.redraw = 'pending';
    this.patchCanvases.clear();
    for (const [id, p] of Object.entries(rec.patches || {})) {
      try {
        this.patchCanvases.set(id, await b64ToCanvas(p.b64, p.mime));
      } catch {
        /* skip broken patch */
      }
    }
    this.engineReady = false;
  }

  async forgetCache() {
    if (this.doc?.key) await this.svc.platform.bridge.call('cache.delete', { key: this.doc.key }).catch(() => {});
  }

  // ------------------------------------------------------------------ undo / redo (editor)
  snapshot(): string {
    const d = this.doc;
    if (!d) return '';
    return JSON.stringify({ texts: d.texts, images: d.images, patches: d.patches, regions: d.regions.map((r) => ({ id: r.id, ignored: !!r.ignored })), hideText: this.hideText });
  }

  pushHistory() {
    const snap = this.snapshot();
    if (!snap) return;
    if (this.history[this.history.length - 1] === snap) return;
    this.history.push(snap);
    if (this.history.length > 80) this.history.shift();
    this.future = [];
  }

  private restoreSnapshot(snap: string) {
    if (!this.doc) return;
    const o = JSON.parse(snap);
    this.doc.texts = o.texts;
    this.doc.images = o.images;
    this.doc.patches = o.patches;
    for (const r of o.regions) {
      const reg = this.doc.regions.find((x) => x.id === r.id);
      if (reg) reg.ignored = r.ignored;
    }
    this.hideText = o.hideText;
  }

  undo(): boolean {
    if (!this.history.length) return false;
    const cur = this.snapshot();
    const prev = this.history.pop()!;
    this.future.push(cur);
    this.restoreSnapshot(prev);
    return true;
  }

  redo(): boolean {
    if (!this.future.length) return false;
    const cur = this.snapshot();
    const next = this.future.pop()!;
    this.history.push(cur);
    this.restoreSnapshot(next);
    return true;
  }

  dispose() {
    this.abort?.abort();
    void this.releaseEngine();
    this.bitmap?.close?.();
    this.bitmap = null;
    if (this.outputUrl) URL.revokeObjectURL(this.outputUrl);
    this.outputUrl = null;
    this.outputBlob = null;
    if (!this.detached) this.svc.display.forget(this.el);
  }
}

/** Shrink `r` so it does not overlap any obstacle, cutting the side that loses the least area. */
export function avoidRects(r: Rect, obstacles: Rect[]): Rect {
  let cur = { ...r };
  const area0 = r.w * r.h;
  for (const o of obstacles) {
    const ix = Math.max(cur.x, o.x), iy = Math.max(cur.y, o.y);
    const ix2 = Math.min(cur.x + cur.w, o.x + o.w), iy2 = Math.min(cur.y + cur.h, o.y + o.h);
    if (ix2 <= ix || iy2 <= iy) continue;
    const cands: Rect[] = [
      { x: cur.x, y: cur.y, w: o.x - cur.x, h: cur.h }, // keep the left part
      { x: o.x + o.w, y: cur.y, w: cur.x + cur.w - (o.x + o.w), h: cur.h }, // keep the right part
      { x: cur.x, y: cur.y, w: cur.w, h: o.y - cur.y }, // keep the top part
      { x: cur.x, y: o.y + o.h, w: cur.w, h: cur.y + cur.h - (o.y + o.h) }, // keep the bottom part
    ].filter((c) => c.w > 8 && c.h > 8);
    if (!cands.length) continue;
    const best = cands.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
    if (best.w * best.h >= area0 * 0.45) cur = best;
  }
  return cur;
}

/** Is the centre of `r` well inside `b` (not just over its edge)? */
function deepInside(r: Rect, b: Rect): boolean {
  const x = r.x + r.w / 2, y = r.y + r.h / 2;
  return x >= b.x + b.w * 0.15 && x < b.x + b.w * 0.85 && y >= b.y + b.h * 0.15 && y < b.y + b.h * 0.85;
}

/** Does rect `r`, turned by `deg` around its centre, overlap the upright rect `b`? */
function tiltedOverlap(r: Rect, deg: number, b: Rect): boolean {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const turned = [
    [-r.w / 2, -r.h / 2],
    [r.w / 2, -r.h / 2],
    [r.w / 2, r.h / 2],
    [-r.w / 2, r.h / 2],
  ].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
  const box = [
    [b.x, b.y],
    [b.x + b.w, b.y],
    [b.x + b.w, b.y + b.h],
    [b.x, b.y + b.h],
  ];
  // separating axes: the upright box's two and the turned rect's two
  const axes = [
    [1, 0],
    [0, 1],
    [c, s],
    [-s, c],
  ];
  for (const [ax, ay] of axes) {
    const p1 = turned.map(([x, y]) => x * ax + y * ay), p2 = box.map(([x, y]) => x * ax + y * ay);
    if (Math.max(...p1) <= Math.min(...p2) || Math.max(...p2) <= Math.min(...p1)) return false;
  }
  return true;
}

/** Is the centre of `r` inside the mask? */
function centreInside(r: Rect, m: Mask): boolean {
  const x = Math.round(r.x + r.w / 2) - m.x, y = Math.round(r.y + r.h / 2) - m.y;
  return x >= 0 && y >= 0 && x < m.w && y < m.h && !!m.data[y * m.w + x];
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function throwIf(signal: AbortSignal) {
  if (signal.aborted) throw new AbortError();
}

function norm(s: string) {
  return (s || '').replace(/[\s　…。、！？!?.,~〜ー-]/g, '');
}

function fileName(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'blob:' || u.protocol === 'data:') return '';
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    return last.slice(0, 60);
  } catch {
    return '';
  }
}

export type { Rect };
