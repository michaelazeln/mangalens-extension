/**
 * Orchestrates live translation on a page: discovers images, schedules them by distance to the
 * viewport, runs pipelines with bounded concurrency, and exposes actions to the UI.
 */
import type { UsageStats } from '../../core/services';
import { baseLang, sameLanguage, sourceLangName } from '../../shared/languages';
import { analysisFingerprint, normalizeSettings, SETTINGS_KEY, type Settings } from '../../shared/settings';
import type { ModelInfo } from '../../shared/types';
import { errorMessage, hostOf, Semaphore, throttle } from '../../shared/util';
import { EngineClient } from '../engineClient';
import { FontManager } from '../fonts';
import type { Platform } from '../platform/types';
import type { FrameStat, PageSummary, Store, Toast, UiState } from '../store';
import { buildZip } from '../zip';
import { canvasSig, sourceSig, sourceUrl } from './acquire';
import { canvasToBlob, outputType } from './canvasUtil';

/** per-site detected source languages: { [host]: { lang, at } } */
export const DETECTED_KEY = 'ml.detected';
import { Display, injectGlobalStyle, type Target } from './display';
import { StoryMemory } from './memory';
import { PageJob, type Svc } from './pageJob';
import { colorizePage, redrawPage } from './redraw';
import { composedCompare, Scanner, viewportDistance, visibleArea } from './scanner';
import { mirrorText, Stitcher } from './stitch';

let toastSeq = 0;

export class LiveController {
  readonly jobs = new Map<Target, PageJob>();
  order: PageJob[] = [];
  readonly scanner: Scanner;
  readonly display: Display;
  readonly engine: EngineClient;
  readonly fonts: FontManager;
  readonly memory = new StoryMemory();
  readonly textSem: Semaphore;
  readonly imageSem: Semaphore;
  readonly jobSem: Semaphore;
  private svc: Svc;
  private stitcher: Stitcher;
  private lastErrorToast = 0;
  private boosted = new Set<PageJob>();
  private canvasTimer: ReturnType<typeof setInterval> | null = null;
  /** this page has shown comic pages at some point (for "live on every manga site") */
  private readerSeen = false;
  /** source-language detection for this site */
  private lang = { locked: '', votes: new Map<string, number>(), other: '', otherBlocks: 0, otherPages: 0, anyway: false };
  /** comics already in the reading language: one page of each chapter is still read (see probeNative) */
  private probe = { loc: '', tries: 0, settled: false, job: null as PageJob | null };
  /** pages being translated ahead of a JS lazy-loader, by the URL it will load */
  private prefetch = new Map<string, { job: PageJob; at: number }>();

  constructor(public platform: Platform, public store: Store<UiState>, readonly host = hostOf(location.href)) {
    const s = store.get().settings;
    this.textSem = new Semaphore(s.concurrency);
    this.imageSem = new Semaphore(s.imageConcurrency);
    this.jobSem = new Semaphore(s.concurrency + 1);
    injectGlobalStyle();
    this.display = new Display({
      onExternalChange: (el, kind) => {
        const job = this.jobs.get(el);
        if (!job) return;
        if (kind === 'reverted') job.reapply();
        else this.replaceJob(el);
      },
      onBlobBlocked: () => {
        // the page's CSP blocks our blob: images; re-show everything as canvas overlays
        for (const j of this.order) if (j.outputUrl && !j.showingOriginal) j.reapply();
      },
    });
    // the engine starts when a comic page needs it (see prewarm), not on every site
    this.engine = new EngineClient(platform, (mode) => this.store.set({ engineMode: mode }));
    this.fonts = new FontManager(platform, () => this.settings().customFonts);
    this.scanner = new Scanner(
      {
        onCandidate: (el) => this.onCandidate(el),
        onGone: (el) => this.onGone(el),
        onScroll: () => this.onScroll(),
        onSourceChange: (el) => this.onSourceChange(el),
      },
      () => this.settings().minImageSize,
    );
    this.svc = {
      platform,
      engine: this.engine,
      fonts: this.fonts,
      display: this.display,
      memory: this.memory,
      settings: () => this.settings(),
      textSem: this.textSem,
      imageSem: this.imageSem,
      priority: (job) => this.priorityOf(job),
      onJobUpdate: (job) => this.onJobUpdate(job),
      onJobDone: (job) => this.onJobDone(job),
      sourceLang: () => (this.settings().detectLanguage ? this.lang.locked : ''),
      onLang: (job) => this.onLang(job),
      toast: (kind, text) => this.toast(kind, text),
      reportError: (job, e) => this.reportError(job, e),
    };
    this.stitcher = new Stitcher(() => this.order, this.svc);
  }

  /** Mirror edits of stitched (linked) texts onto their twins on the neighbouring slice. */
  syncLinks(job: PageJob) {
    if (!job.doc) return;
    const touched = new Set<PageJob>();
    for (const t of job.doc.texts) {
      if (!t.link) continue;
      const other = this.jobById(t.link.page);
      const twin = other?.doc?.texts.find((x) => x.id === t.link!.text);
      if (!other || !twin) continue;
      const before = JSON.stringify([twin.text, twin.style, twin.x, twin.y, twin.w, twin.h, twin.hidden]);
      mirrorText(t, twin);
      if (JSON.stringify([twin.text, twin.style, twin.x, twin.y, twin.w, twin.h, twin.hidden]) !== before) touched.add(other);
    }
    for (const o of touched) {
      o.scheduleRender(80);
      o.scheduleSave();
    }
  }

  settings(): Settings {
    return this.store.get().settings;
  }

  get live() {
    return this.store.get().live;
  }

  start() {
    // the site's known language decides the very first requests (and whether to skip the comic)
    void this.loadDetected().finally(() => this.scanner.start());
    // canvas readers flip pages by redrawing the same canvas: notice it
    this.canvasTimer = setInterval(() => this.pollCanvases(), 1200);
    if (this.platform.subframe) {
      addEventListener('pagehide', () => this.platform.relay('top', 'frame-status', { total: 0, done: 0, busy: 0, failed: 0 }));
    }
  }

  // ------------------------------------------------------------------ source language (detect mode)
  private async loadDetected() {
    const all = (await this.platform.storage.get<Record<string, { lang: string; at: number }>>(DETECTED_KEY).catch(() => undefined)) || {};
    this.onDetectedChanged(all);
  }

  /** Detected languages changed (this tab or another one). */
  onDetectedChanged(all: unknown) {
    const rec = (all && typeof all === 'object' ? (all as Record<string, { lang?: string }>)[this.host] : undefined) || null;
    const lang = rec?.lang || '';
    if (lang === this.lang.locked) return;
    this.lang.locked = lang;
    this.lang.votes.clear();
    this.lang.other = '';
    this.lang.otherBlocks = this.lang.otherPages = 0;
    this.store.set({ detectedLang: lang });
  }

  /** The page's text is already in the reading language: nothing to do in live mode. */
  private nativeComic(): boolean {
    const s = this.settings();
    return s.detectLanguage && !!this.lang.locked && sameLanguage(this.lang.locked, s.targetLang) && !this.lang.anyway;
  }

  /**
   * Every finished page reports the main language of its text. The first page with a couple of
   * text blocks decides; after that the language stays put unless the following pages clearly
   * disagree (a different series on the same site): at least two pages in a row with six or
   * more text blocks between them.
   */
  private onLang(job: PageJob) {
    const s = this.settings();
    const doc = job.doc;
    if (!s.detectLanguage || !doc || job.anchor) return;
    const code = baseLang(doc.lang || '');
    const n = doc.regions.filter((r) => !r.ignored).length;
    if (!code || code === 'none' || code === 'und' || !n) return;
    const L = this.lang;
    if (job === this.probe.job) {
      this.probe.job = null;
      if (n >= 2) {
        this.probe.settled = true;
        // the site moved on to a series in another language: translate it right away
        if (L.locked && code !== baseLang(L.locked)) void this.lockLanguage(code, 'changed');
        return;
      }
    }
    if (!L.locked) {
      const v = (L.votes.get(code) || 0) + (n >= 2 ? 1 : 0.5);
      L.votes.set(code, v);
      if (v >= 1) void this.lockLanguage(code, 'detected');
      return;
    }
    if (n < 2) return; // a lone sign or sound effect in another language doesn't count
    if (code === baseLang(L.locked)) {
      L.other = '';
      L.otherBlocks = L.otherPages = 0;
      return;
    }
    if (L.other !== code) {
      L.other = code;
      L.otherBlocks = L.otherPages = 0;
    }
    L.otherBlocks += n;
    L.otherPages++;
    if (L.otherPages >= 2 && L.otherBlocks >= 6) void this.lockLanguage(code, 'changed');
  }

  private async lockLanguage(code: string, why: 'detected' | 'changed') {
    const all = (await this.platform.storage.get<Record<string, { lang: string; at: number }>>(DETECTED_KEY).catch(() => undefined)) || {};
    all[this.host] = { lang: code, at: Date.now() };
    const hosts = Object.keys(all);
    if (hosts.length > 300) for (const h of hosts.sort((a, b) => all[a].at - all[b].at).slice(0, hosts.length - 300)) delete all[h];
    this.onDetectedChanged(all);
    await this.platform.storage.set(DETECTED_KEY, all);
    const name = sourceLangName(code);
    if (sameLanguage(code, this.settings().targetLang)) {
      this.probe = { loc: location.pathname + location.search, tries: 1, settled: true, job: null };
      this.toast('info', `This comic is already in ${name}, so live translation skips its pages.`, { label: 'Translate anyway', run: () => this.translateAnyway() });
    } else {
      this.toast('info', why === 'changed' ? `The comic's language changed to ${name}.` : `Detected ${name} — translating from ${name} on ${this.host}.`);
      // pages skipped while the comic counted as already translated
      if (this.live) this.onScroll();
    }
  }

  /**
   * Live translation skips comics already in the reading language, but the same site may show
   * another series next, in another language. Read one page of every new chapter to check
   * (a second or third one when the first had hardly any text).
   */
  private probeNative(best: PageJob | null) {
    const loc = location.pathname + location.search;
    if (this.probe.loc !== loc) this.probe = { loc, tries: 0, settled: false, job: null };
    const P = this.probe;
    if (P.job?.isBusy) return;
    P.job = null;
    if (P.settled || P.tries >= 3) return;
    const pick = best && best.status === 'idle' && !best.anchor ? best : this.order.find((j) => j.status === 'idle' && !j.anchor && viewportDistance(j.el) === 0);
    if (!pick) return;
    P.tries++;
    P.job = pick;
    this.enqueue(pick);
  }

  private translateAnyway() {
    this.lang.anyway = true;
    this.onScroll();
  }

  /** Language to name in requests ('' when unknown or when detection is off). */
  currentSourceLang(): string {
    return this.settings().detectLanguage ? this.lang.locked : '';
  }

  /** Forget the detected language for this site; the next translated page decides again. */
  async redetectLanguage() {
    const all = (await this.platform.storage.get<Record<string, { lang: string; at: number }>>(DETECTED_KEY).catch(() => undefined)) || {};
    delete all[this.host];
    this.lang.anyway = false;
    this.onDetectedChanged(all);
    this.lang.locked = '';
    this.store.set({ detectedLang: '' });
    await this.platform.storage.set(DETECTED_KEY, all);
    this.toast('info', 'Language detection reset — the next translated page decides.');
  }

  private pollCanvases() {
    if (document.visibilityState !== 'visible') return;
    for (const j of this.order) {
      if (!(j.el instanceof HTMLCanvasElement) || !j.canvasSig || j.detached) continue;
      if (viewportDistance(j.el) !== 0) continue;
      const sig = canvasSig(j.el);
      if (sig && sig !== j.canvasSig) this.replaceJob(j.el);
    }
  }

  /** The site may have put another page into a known element (single-image readers). */
  private onSourceChange(el: Target) {
    const job = this.jobs.get(el);
    if (!job || job.detached) return;
    if (sourceSig(el) === job.sig) return;
    this.replaceJob(el);
  }

  /** Throw away what we had for this element; it shows a different page now. */
  private replaceJob(el: Target) {
    const job = this.jobs.get(el);
    if (!job) return;
    const st = this.store.get();
    if (st.editor.open && st.editor.pageId === job.id) {
      this.store.set((s) => ({ editor: { ...s.editor, open: false, pageId: null, selection: [] } }));
      this.toast('info', 'The site switched to another page, so the editor was closed.');
    }
    job.detach();
    job.dispose();
    this.jobs.delete(el);
    this.scanner.forget(el);
    this.reindex();
    setTimeout(() => this.scanner.rescan(), 60);
  }

  // ------------------------------------------------------------------ settings
  async updateSettings(patch: Partial<Settings>) {
    const next = normalizeSettings({ ...this.settings(), ...patch });
    this.applySettings(next);
    await this.platform.storage.set(SETTINGS_KEY, next);
  }

  /** Is live translation on for this page? */
  computeLive(s: Settings = this.settings()): boolean {
    if (s.liveSites.includes(this.host)) return true;
    return s.liveEverywhere && !s.liveOffSites.includes(this.host) && this.readerSeen;
  }

  private noteReader() {
    if (this.readerSeen) return;
    if (!this.scanner.looksLikeReader() && !this.framePages()) return;
    this.readerSeen = true;
    if (!this.live && this.computeLive()) {
      this.store.set({ live: true, tabVisible: true });
      this.prewarm();
      this.onScroll();
    }
  }

  applySettings(next: Settings) {
    const prev = this.settings();
    const wasLive = this.live;
    this.store.set({
      settings: next,
      live: this.computeLive(next),
      keyState: next.apiKey ? (prev.apiKey === next.apiKey ? this.store.get().keyState : 'unknown') : 'missing',
    });
    this.textSem.setLimit(next.concurrency);
    this.imageSem.setLimit(next.imageConcurrency);
    this.jobSem.setLimit(next.concurrency + 1);
    if (prev.showBadges && !next.showBadges) for (const j of this.order) this.display.badge(j.el, null);
    if (prev.renderScale !== next.renderScale || prev.outputFormat !== next.outputFormat) for (const j of this.order) if (j.doc) j.scheduleRender(100);
    if (!wasLive && this.live) {
      this.prewarm();
      this.onScroll();
    }
    // lettering changes apply to pages that are already translated
    if (prev.font !== next.font || prev.sfxFont !== next.sfxFont || prev.uppercase !== next.uppercase || prev.narrationFont !== next.narrationFont || prev.matchStyle !== next.matchStyle) {
      void this.reletterAll(next);
    }
    if (analysisFingerprint(prev) !== analysisFingerprint(next) && this.order.some((j) => j.doc)) {
      this.toast('info', 'Translation settings changed. Pages already translated keep their old text.', {
        label: 'Re-translate all',
        run: () => this.translateTargets('all', true),
      });
    }
  }

  private async reletterAll(s: Settings) {
    await this.fonts.ensureStyles([
      { font: s.font, bold: false, italic: false },
      { font: s.font, bold: true, italic: false },
      { font: s.sfxFont, bold: false, italic: false },
      ...(s.narrationFont ? [{ font: s.narrationFont, bold: false, italic: false }] : []),
    ]);
    for (const j of this.order) {
      if (!j.doc) continue;
      j.restyleTexts(s);
      // typefaces picked to match styled lettering
      await this.fonts.ensureStyles(j.doc.texts.map((t) => t.style));
      j.scheduleRender(60);
      j.scheduleSave();
    }
  }

  async setLive(on: boolean) {
    const s = this.settings();
    const sites = new Set(s.liveSites);
    const off = new Set(s.liveOffSites);
    if (on) {
      sites.add(this.host);
      off.delete(this.host);
    } else {
      sites.delete(this.host);
      if (s.liveEverywhere) off.add(this.host);
    }
    await this.updateSettings({ liveSites: [...sites], liveOffSites: [...off] });
    if (on) {
      if (!s.apiKey) this.needKey();
      this.prewarm();
      this.onScroll();
      this.toast('success', `Live translation on for ${this.host}`);
    } else this.toast('info', `Live translation off for ${this.host}`);
  }

  needKey() {
    if (this.platform.subframe) {
      this.platform.relay('top', 'need-key');
      return;
    }
    this.store.set({ panelOpen: true, tabVisible: true, mode: 'settings', section: 'key', keyState: 'missing' });
    this.toast('warn', 'Add your Gemini API key to start translating.');
  }

  /** Commands for every embedded reader in this tab (top frame only). */
  private toFrames(cmd: string, data: Record<string, unknown> = {}) {
    if (!this.platform.subframe) this.platform.relay('frames', cmd, data);
  }

  private framePages(): number {
    return Object.values(this.store.get().frames).reduce((a, f) => a + f.total, 0);
  }

  /** A frame reported its pages (top frame). */
  setFrameStat(from: string, stat: FrameStat) {
    this.store.set((s) => {
      const frames = { ...s.frames };
      if (stat.total) frames[from] = { total: stat.total | 0, done: stat.done | 0, busy: stat.busy | 0, failed: stat.failed | 0 };
      else delete frames[from];
      return { frames, tabVisible: s.tabVisible || (stat.total > 0 && this.shouldShowTab(true)) };
    });
    if (stat.total) this.noteReader();
  }

  private relayStats = throttle(() => {
    if (!this.platform.subframe) return;
    const busy = ['queued', 'loading', 'analyzing', 'cleaning', 'redrawing'];
    this.platform.relay('top', 'frame-status', {
      total: this.order.length,
      done: this.order.filter((j) => j.status === 'done').length,
      busy: this.order.filter((j) => busy.includes(j.status)).length,
      failed: this.order.filter((j) => j.status === 'error').length,
    });
  }, 500);

  // ------------------------------------------------------------------ discovery
  private warmed = false;

  /**
   * Get the slow one-time things out of the way before the first page needs them: the cleaning
   * engine, lettering fonts, and the HTTPS connection to the API. Only comic pages that are about
   * to be translated get here; other sites never start any of it.
   */
  prewarm() {
    const s = this.settings();
    if (this.warmed || !s.apiKey) return;
    this.warmed = true;
    this.engine.warm();
    void this.fonts
      .ensureStyles([
        { font: s.font, bold: false, italic: false },
        { font: s.font, bold: true, italic: false },
        { font: s.sfxFont, bold: false, italic: false },
      ])
      .catch(() => {});
    void this.platform.bridge.call('gemini.warm', {}).catch(() => {});
  }

  private onCandidate(el: Target) {
    if (this.jobs.has(el)) return;
    if (this.live) this.prewarm();
    const pre = this.prefetch.get(sourceUrl(el));
    if (pre) {
      // we started on this page before the site loaded it: hand the work over
      this.prefetch.delete(sourceUrl(el));
      pre.job.adopt(el);
      this.jobs.set(el, pre.job);
      this.reindex();
      if (!this.store.get().tabVisible && this.shouldShowTab()) this.store.set({ tabVisible: true });
      if (this.live) this.onScroll();
      return;
    }
    const job = new PageJob(el, this.svc);
    this.jobs.set(el, job);
    this.reindex();
    this.noteReader();
    if (!this.store.get().tabVisible && this.shouldShowTab()) this.store.set({ tabVisible: true });
    if (this.live) this.onScroll();
  }

  private onGone(el: Target) {
    const job = this.jobs.get(el);
    if (!job) return;
    if (this.store.get().editor.pageId === job.id) return; // keep while editing
    job.dispose();
    this.jobs.delete(el);
    this.reindex();
  }

  shouldShowTab(frameReader = false): boolean {
    const s = this.settings();
    if (s.hiddenSites.includes(this.host)) return false;
    if (s.showTab === 'always') return true;
    if (s.showTab === 'enabled') return this.live;
    return this.live || frameReader || this.scanner.looksLikeReader();
  }

  private reindex() {
    this.order = [...this.jobs.values()].filter((j) => j.el.isConnected || this.store.get().editor.pageId === j.id);
    this.order.sort((a, b) => composedCompare(a.el, b.el));
    this.order.forEach((j, i) => (j.index = i));
    this.publish();
  }

  private priorityOf(job: PageJob): number {
    if (this.boosted.has(job)) return -10 + job.index * 0.001;
    const el = job.anchor || job.el;
    if (!el.isConnected) return 100;
    const d = viewportDistance(el);
    const vh = Math.max(300, window.innerHeight);
    if (d === 0) return el.getBoundingClientRect().top / vh; // visible: top to bottom
    if (d > 0) return 1 + d / vh + (job.anchor ? 0.5 : 0); // ahead of the reader
    return 4 + -d / vh; // behind
  }

  /**
   * JS lazy-loaders only fetch a page when it is about to scroll into view. Translate those pages
   * ahead of time from the URL the loader will use, so they show up translated right away.
   */
  private prefetchLazy(ahead: number) {
    const now = Date.now();
    for (const [url, p] of this.prefetch) {
      const a = p.job.anchor;
      if (!a || !a.isConnected || now - p.at > 15 * 60_000) {
        p.job.dispose();
        this.prefetch.delete(url);
      }
    }
    let started = 0;
    for (const [el, url] of this.scanner.lazy) {
      if (!el.isConnected) {
        this.scanner.lazy.delete(el);
        continue;
      }
      if (this.prefetch.has(url) || this.jobs.has(el) || this.prefetch.size >= 8) continue;
      const d = viewportDistance(el);
      if (d < 0 || d > ahead) continue;
      if (el.getBoundingClientRect().width < 120) continue;
      if (started++ >= 3) break;
      const ghost = document.createElement('img');
      ghost.decoding = 'async';
      ghost.src = url; // also warms the browser cache for the site's own load
      const job = new PageJob(ghost, this.svc);
      job.anchor = el;
      this.prefetch.set(url, { job, at: now });
      this.enqueue(job);
    }
  }

  private onScroll() {
    const s = this.settings();
    // current page = most visible
    let best: PageJob | null = null;
    let bestA = 0;
    for (const j of this.order) {
      const a = visibleArea(j.el);
      if (a > bestA) {
        bestA = a;
        best = j;
      }
    }
    const curId = best?.id || null;
    if (curId !== this.store.get().currentPageId && !this.store.get().editor.open) this.store.set({ currentPageId: curId });
    if (this.live && s.apiKey) {
      const vh = window.innerHeight;
      // the whole chapter in the background (nearest pages first), or the next screens
      const ahead = s.prefetchAll ? vh * 60 : vh * (s.prefetchScreens + 1);
      this.scanner.wakeLazy(ahead);
      const native = this.nativeComic();
      if (native) this.probeNative(best);
      // on small screens a "screen" is less than a page: always keep a few pages ahead as well
      const below: { j: PageJob; d: number }[] = [];
      for (const j of this.order) {
        if (native) continue;
        const d = viewportDistance(j.el);
        if (d > 0 && s.prefetchScreens > 0) below.push({ j, d });
        if (j.status !== 'idle') continue;
        if (d === 0 || (d > 0 && d < ahead) || (d < 0 && -d < vh * 0.6)) this.enqueue(j);
      }
      below.sort((a, b) => a.d - b.d);
      for (const { j } of below.slice(0, Math.min(3, s.prefetchScreens + 1))) if (j.status === 'idle') this.enqueue(j);
      if (this.scanner.lazy.size && !native) this.prefetchLazy(ahead);
    }
    this.textSem.reprioritise(() => undefined);
    this.memoryHousekeeping();
    this.display.schedule();
  }

  private memoryHousekeeping = throttle(() => {
    const vh = window.innerHeight;
    const editorPage = this.store.get().editor.pageId;
    let kept = 0;
    const sorted = this.order.slice().sort((a, b) => Math.abs(viewportDistance(a.el)) - Math.abs(viewportDistance(b.el)));
    for (const j of sorted) {
      if (!j.bitmap) continue;
      if (j.isBusy || j.id === editorPage) {
        kept++;
        continue;
      }
      if (kept < 6 && Math.abs(viewportDistance(j.el)) < vh * 4) {
        kept++;
        continue;
      }
      if (j.status === 'done' || j.status === 'error' || j.status === 'cancelled') {
        j.releaseBitmap();
        void j.releaseEngine();
      }
    }
  }, 2000);

  // ------------------------------------------------------------------ running jobs
  enqueue(job: PageJob, mode: 'translate' | 'clean' = 'translate', force = false, boost = false) {
    if (job.isBusy) return;
    if (!this.settings().apiKey) {
      this.needKey();
      return;
    }
    if (boost) this.boosted.add(job);
    job.setStatus('queued', 'Queued', 0);
    const ac = new AbortController();
    job.abort = ac;
    void (async () => {
      let release: (() => void) | null = null;
      try {
        release = await this.jobSem.acquire(this.priorityOf(job), ac.signal);
        if (ac.signal.aborted) return;
        await job.run(mode, force);
      } catch (e) {
        if ((e as Error)?.name !== 'AbortError') console.warn('[MangaLens] job failed', e);
        else if (job.status === 'queued') job.setStatus('idle', '', 0);
      } finally {
        release?.();
        this.boosted.delete(job);
      }
    })();
  }

  private usageSoon = throttle(() => {
    const st = this.store.get();
    if (st.panelOpen || st.editor.open) void this.refreshUsage();
  }, 3000);

  private onJobDone(job: PageJob) {
    const s = this.settings();
    this.usageSoon();
    this.stitcher.check(job);
    const pending = job.doc?.regions.some((r) => r.redraw === 'pending');
    if (pending && (s.sfxMode === 'hybrid' || s.sfxMode === 'ai')) {
      void redrawPage(job, this.svc, job.abort?.signal).catch((e) => this.reportError(job, e));
    }
    if (s.autoColorize && !job.doc?.colorized && job.doc) {
      void colorizePage(job, this.svc, job.abort?.signal).catch((e) => this.reportError(job, e));
    }
  }

  private onJobUpdate(job: PageJob) {
    const s = this.settings();
    if (s.showBadges && job.el.isConnected) {
      switch (job.status) {
        case 'queued':
          this.display.badge(job.el, { text: 'Queued', tone: 'idle' });
          break;
        case 'loading':
        case 'analyzing':
        case 'cleaning':
          this.display.badge(job.el, { text: job.stage || 'Translating', tone: 'busy', progress: job.progress });
          break;
        case 'redrawing':
          this.display.badge(job.el, { text: job.stage || 'Redrawing art', tone: 'busy' });
          break;
        case 'done':
          this.display.badge(job.el, { text: job.showingOriginal ? 'Original' : 'Translated', tone: 'ok', onClick: () => job.setShowOriginal(!job.showingOriginal) });
          this.display.fadeBadge(job.el, 2200);
          break;
        case 'error':
          this.display.badge(job.el, { text: 'Failed · tap to retry', tone: 'error', onClick: () => this.enqueue(job, 'translate', true, true) });
          break;
        default:
          this.display.badge(job.el, null);
      }
    }
    this.publish();
  }

  private reportError(job: PageJob, e: unknown) {
    const code = (e as { code?: string })?.code;
    if (job.anchor && code !== 'invalid_key' && code !== 'no_key' && code !== 'quota') return; // ahead-of-time work: stay quiet
    const msg = errorMessage(e);
    if (code === 'invalid_key' || code === 'no_key') {
      this.store.set({ keyState: code === 'no_key' ? 'missing' : 'invalid', panelOpen: true, mode: 'settings', section: 'key', tabVisible: true });
      this.cancelAll(true);
      this.toast('error', msg);
      return;
    }
    if (code === 'quota') {
      this.cancelAll(true);
      this.toast('error', msg);
      return;
    }
    if (Date.now() - this.lastErrorToast > 8000) {
      this.lastErrorToast = Date.now();
      this.toast('warn', `${job.name ? job.name + ': ' : ''}${msg}`);
    }
  }

  publish = throttle(() => {
    const pages: PageSummary[] = this.order.map((j) => ({
      id: j.id,
      index: j.index,
      name: j.name,
      status: j.status,
      progress: j.progress,
      stage: j.stage,
      error: j.error || undefined,
      regions: j.doc?.texts.length || 0,
      width: j.natural.w || (j.el as HTMLImageElement).naturalWidth || 0,
      height: j.natural.h || (j.el as HTMLImageElement).naturalHeight || 0,
      showingOriginal: j.showingOriginal,
      redraws: j.redrawPending,
    }));
    this.store.set({ pages });
    this.relayStats();
  }, 150);

  jobById(id: string | null | undefined): PageJob | undefined {
    if (!id) return undefined;
    return this.order.find((j) => j.id === id) || [...this.jobs.values()].find((j) => j.id === id);
  }

  currentJob(): PageJob | undefined {
    const st = this.store.get();
    return this.jobById(st.editor.open ? st.editor.pageId : st.currentPageId) || this.order[0];
  }

  targets(scope: 'this' | 'all' = this.store.get().target): PageJob[] {
    if (scope === 'this') {
      const j = this.currentJob();
      return j ? [j] : [];
    }
    return this.order.slice();
  }

  // ------------------------------------------------------------------ actions
  translateTargets(scope?: 'this' | 'all', force = false) {
    const sc = scope || this.store.get().target;
    const list = this.targets(sc);
    if (!this.settings().apiKey) return this.needKey();
    if (sc === 'all') this.toFrames('translate-all', { force });
    else if (!list.length) this.toFrames('translate-visible', { force });
    if (!list.length) {
      if (!this.framePages()) this.toast('info', 'No manga images found on this page yet.');
      return;
    }
    let n = 0;
    for (const j of list) {
      if (j.isBusy) continue;
      if (!force && j.status === 'done' && !j.hideText) {
        if (j.showingOriginal) j.setShowOriginal(false);
        continue;
      }
      if (!force && j.status === 'done' && j.hideText) {
        j.hideText = false;
        j.scheduleRender(0);
        continue;
      }
      this.enqueue(j, 'translate', force, sc === 'this');
      n++;
    }
    if (n) this.toast('info', `Translating ${n} image${n > 1 ? 's' : ''}…`);
  }

  inpaintTargets(scope?: 'this' | 'all') {
    const list = this.targets(scope);
    if (!this.settings().apiKey) return this.needKey();
    if ((scope || this.store.get().target) === 'all') this.toFrames('inpaint-all');
    let n = 0;
    for (const j of list) {
      if (j.isBusy) continue;
      if (j.status === 'done' && j.doc) {
        j.hideText = true;
        j.scheduleRender(0);
        continue;
      }
      this.enqueue(j, 'clean', false, scope === 'this');
      n++;
    }
    this.toast('info', n ? `Cleaning ${n} image${n > 1 ? 's' : ''} (text removed, no translation)…` : 'Showing cleaned pages without text.');
  }

  colorizeTargets(scope?: 'this' | 'all') {
    const list = this.targets(scope).filter((j) => j.doc && !j.isBusy);
    if ((scope || this.store.get().target) === 'all') this.toFrames('colorize-all');
    if (!list.length) {
      if (!this.framePages()) this.toast('info', 'Translate (or clean) the page first, then colorize it.');
      return;
    }
    this.toast('info', `Colorizing ${list.length} page${list.length > 1 ? 's' : ''} with the image model…`);
    for (const j of list) void colorizePage(j, this.svc).catch((e) => this.reportError(j, e));
  }

  redrawTargets(scope?: 'this' | 'all') {
    for (const j of this.targets(scope)) {
      if (!j.doc) continue;
      for (const r of j.doc.regions) if (!r.closed && (r.bg === 'art' || r.bg === 'texture' || r.kind === 'sfx') && r.redraw !== 'running') r.redraw = 'pending';
      void redrawPage(j, this.svc).catch((e) => this.reportError(j, e));
    }
  }

  cancelAll(silent = false) {
    if (!silent) this.toFrames('cancel-all');
    for (const p of this.prefetch.values()) p.job.dispose();
    this.prefetch.clear();
    let n = 0;
    for (const j of this.order) {
      if (j.isBusy) {
        j.abort?.abort();
        n++;
        if (j.status === 'queued') j.setStatus('idle', '', 0);
      }
    }
    if (!silent) this.toast('info', n ? `Cancelled ${n} job${n > 1 ? 's' : ''}.` : 'Nothing to cancel.');
    if (!silent && this.live) {
      // keep live mode from immediately restarting what was cancelled
      void this.setLive(false);
    }
  }

  retryFailed() {
    this.toFrames('retry-failed');
    const failed = this.order.filter((j) => j.status === 'error' || j.status === 'cancelled');
    if (!failed.length) {
      if (!this.framePages()) this.toast('info', 'No failed images.');
      return;
    }
    for (const j of failed) this.enqueue(j, 'translate', true);
    this.toast('info', `Retrying ${failed.length} image${failed.length > 1 ? 's' : ''}…`);
  }

  setShowOriginal(on: boolean, scope?: 'this' | 'all') {
    if ((scope || this.store.get().target) === 'all') this.toFrames('show-original', { on });
    for (const j of this.targets(scope)) if (j.outputUrl) j.setShowOriginal(on);
  }

  toggleOriginal(job?: PageJob) {
    if (job) return job.setShowOriginal(!job.showingOriginal);
    const anyTranslated = this.order.some((j) => j.outputUrl && !j.showingOriginal) || (!this.order.some((j) => j.outputUrl) && this.framePages() > 0 && !this.framesShowOriginal);
    if (this.framePages()) this.framesShowOriginal = anyTranslated;
    this.setShowOriginal(anyTranslated, 'all');
  }
  private framesShowOriginal = false;

  async downloadTargets(scope?: 'this' | 'all') {
    const list = this.targets(scope).filter((j) => j.doc);
    if ((scope || this.store.get().target) === 'all') this.toFrames('download-all');
    if (!list.length) {
      if (!this.framePages()) this.toast('info', 'Nothing translated yet to download.');
      return;
    }
    const s = this.settings();
    const fmt = await outputType(s.outputFormat === 'auto' ? 'png' : s.outputFormat);
    const ext = fmt.type === 'image/png' ? 'png' : fmt.type === 'image/webp' ? 'webp' : 'jpg';
    this.toast('info', `Preparing ${list.length} image${list.length > 1 ? 's' : ''}…`);
    const files: { name: string; data: Uint8Array }[] = [];
    for (const j of list) {
      const c = await j.compose(Math.max(1, Math.min(2, j.chooseScale())), !j.hideText);
      const blob = await canvasToBlob(c, fmt.type, fmt.q);
      c.width = c.height = 0;
      const base = (j.name || `page`).replace(/\.[a-z0-9]+$/i, '').replace(/[^\w.-]+/g, '_').slice(0, 40);
      files.push({ name: `${String(j.index + 1).padStart(3, '0')}_${base}.${ext}`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    const date = new Date().toISOString().slice(0, 10);
    if (files.length === 1) {
      await this.platform.download(new Blob([files[0].data as Uint8Array<ArrayBuffer>], { type: fmt.type }), `mangalens-${files[0].name}`);
    } else {
      const zip = buildZip(files);
      await this.platform.download(zip, `mangalens-${this.host}-${date}.zip`);
    }
    this.toast('success', `Downloaded ${files.length} image${files.length > 1 ? 's' : ''}.`);
  }

  // ------------------------------------------------------------------ models & usage
  async loadModels(force = false) {
    if (!this.settings().apiKey) {
      this.store.set({ models: [], modelsState: 'idle', keyState: 'missing' });
      return;
    }
    this.store.set({ modelsState: 'loading', modelsError: '' });
    try {
      const models = await this.platform.bridge.call<ModelInfo[]>('gemini.models', { force });
      const resolved = await this.platform.bridge.call<{ text: string; image: string }>('gemini.resolve', {});
      this.store.set({ models, modelsState: 'ok', resolved, keyState: 'ok' });
    } catch (e) {
      const code = (e as { code?: string })?.code;
      this.store.set({ modelsState: 'error', modelsError: errorMessage(e), keyState: code === 'invalid_key' ? 'invalid' : this.store.get().keyState });
    }
  }

  async testKey(): Promise<{ ok: boolean; message: string }> {
    const r = await this.platform.bridge.call<{ ok: boolean; message: string }>('gemini.test', {});
    this.store.set({ keyState: r.ok ? 'ok' : 'invalid' });
    if (r.ok) void this.loadModels(true);
    return r;
  }

  async refreshUsage() {
    try {
      const usage = await this.platform.bridge.call<UsageStats>('usage.get', {});
      this.store.set({ usage });
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------ toasts
  toast(kind: Toast['kind'], text: string, action?: Toast['action']) {
    if (this.platform.subframe) {
      // frames have no UI of their own: show it in the top frame's panel
      this.platform.relay('top', 'toast', { kind, text });
      return;
    }
    const t: Toast = { id: ++toastSeq, kind, text, action, ttl: kind === 'error' ? 9000 : 4500 };
    this.store.set((s) => ({ toasts: [...s.toasts.slice(-3), t] }));
    setTimeout(() => this.store.set((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) })), t.ttl);
  }

  // ------------------------------------------------------------------ external commands
  findJobForUrl(src?: string): PageJob | undefined {
    if (!src) return this.currentJob();
    for (const j of this.order) if (j.url === src || (j.el as HTMLImageElement).currentSrc === src || (j.el as HTMLImageElement).src === src) return j;
    // not yet a candidate (e.g. smaller than the threshold): adopt it
    const img = Array.from(document.images).find((i) => i.currentSrc === src || i.src === src);
    if (img) {
      if (!this.jobs.has(img)) {
        const job = new PageJob(img, this.svc);
        this.jobs.set(img, job);
        this.reindex();
      }
      return this.jobs.get(img);
    }
    return undefined;
  }
}
