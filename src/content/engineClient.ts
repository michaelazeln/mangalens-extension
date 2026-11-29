/**
 * Talks to the pixel engine: a small pool of Web Workers created from a blob URL when the page
 * allows it (each page is pinned to one worker, so pages clean in parallel), otherwise the same
 * code on the main thread (yielding between calls).
 *
 * Nothing starts until a comic page needs it: the content script runs on every site, and most
 * of them never show a comic.
 */
import { engineHandle, type EngineRequest } from '../engine/host';
import type { Platform } from './platform/types';

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void; sent?: number; op?: string };

const yieldToMain = () => new Promise<void>((r) => setTimeout(r, 0));

/** sites whose Content-Security-Policy forbids workers made from blob: URLs: { [host]: found at } */
export const NO_WORKERS_KEY = 'ml.noWorkers';
/** sites change their policies now and then: try again after a month */
const NO_WORKERS_DAYS = 30;

interface Slot {
  worker: Worker;
  busy: number;
}

export type EngineMode = 'idle' | 'pending' | 'worker' | 'main';

export class EngineClient {
  private slots: Slot[] = [];
  private ready: Promise<void> | null = null;
  private seq = 0;
  private pending = new Map<number, Pending & { slot: Slot }>();
  private fallback = false;
  private queue: Promise<unknown> = Promise.resolve();
  private pageSlot = new Map<string, Slot>();
  /** idle: not started yet; pending: starting; worker / main: where the engine runs */
  mode: EngineMode = 'idle';

  constructor(
    private platform: Platform,
    private onMode?: (mode: EngineMode) => void,
  ) {}

  /** Start the engine ahead of the first request (a comic page is about to be translated). */
  warm() {
    void this.start();
  }

  private start(): Promise<void> {
    if (!this.ready) {
      this.setMode('pending');
      this.ready = this.init();
    }
    return this.ready;
  }

  private setMode(mode: EngineMode) {
    this.mode = mode;
    this.onMode?.(mode);
  }

  private spawn(url: string): Promise<Worker> {
    return new Promise<Worker>((resolve, reject) => {
      let w: Worker | null = null;
      let settled = false;
      const finish = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        document.removeEventListener('securitypolicyviolation', onCsp);
        if (!err && w) return resolve(w);
        try {
          w?.terminate();
        } catch {
          /* ignore */
        }
        reject(err);
      };
      // the site's Content-Security-Policy may forbid workers made from blob: URLs
      const onCsp = (e: SecurityPolicyViolationEvent) => {
        const directive = e.effectiveDirective || e.violatedDirective || '';
        if (/^blob/i.test(e.blockedURI || '') && /^(worker|child|script|default)-src/.test(directive)) finish(Object.assign(new Error('workers are blocked on this site'), { csp: true }));
      };
      document.addEventListener('securitypolicyviolation', onCsp);
      const timer = setTimeout(() => finish(new Error('worker timeout')), 4000);
      try {
        w = new Worker(url);
      } catch (e) {
        // some browsers refuse right away
        finish(Object.assign(e instanceof Error ? e : new Error(String(e)), { csp: (e as Error)?.name === 'SecurityError' }));
        return;
      }
      // a blocked worker reports the policy violation around the same time: give it a moment
      w.onerror = (e) => setTimeout(() => finish(e), 60);
      w.onmessage = (e) => {
        if (e.data?.id === 0) finish(null);
      };
      w.postMessage({ id: 0, msg: { op: 'ping' } });
    });
  }

  private async init() {
    const host = location.host;
    let url = '';
    try {
      // known not to allow them: don't trip the site's policy (and its error) again
      if (await this.workersBlocked(host)) throw new Error('workers are blocked on this site');
      const src = await this.platform.workerSource();
      url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      this.workerUrl = url;
      const cores = navigator.hardwareConcurrency || 4;
      const n = Math.max(1, Math.min(3, cores - 1));
      const first = await this.spawn(url);
      this.addSlot(first);
      // extra workers in the background; failures just mean fewer workers
      for (let i = 1; i < n; i++) this.spawn(url).then((w) => this.addSlot(w)).catch(() => {});
      this.setMode('worker');
    } catch (e) {
      if (url) URL.revokeObjectURL(url);
      this.workerUrl = '';
      this.fallback = true;
      this.setMode('main');
      if ((e as { csp?: boolean })?.csp) void this.rememberBlocked(host);
    }
  }

  private async workersBlocked(host: string): Promise<boolean> {
    const all = await this.platform.storage.get<Record<string, number>>(NO_WORKERS_KEY).catch(() => undefined);
    const at = all && typeof all === 'object' ? all[host] : 0;
    return typeof at === 'number' && Date.now() - at < NO_WORKERS_DAYS * 864e5;
  }

  private async rememberBlocked(host: string) {
    const got = await this.platform.storage.get<Record<string, number>>(NO_WORKERS_KEY).catch(() => undefined);
    const all: Record<string, number> = got && typeof got === 'object' ? { ...got } : {};
    all[host] = Date.now();
    const hosts = Object.keys(all);
    if (hosts.length > 200) for (const h of hosts.sort((a, b) => all[a] - all[b]).slice(0, hosts.length - 200)) delete all[h];
    await this.platform.storage.set(NO_WORKERS_KEY, all).catch(() => {});
  }

  private workerUrl = '';
  private encoder: Promise<Slot | null> | null = null;

  /**
   * Encode a rendered page in a dedicated worker (lossless PNG takes 100-300 ms; this keeps it
   * off the main thread). Falls back to the page thread where workers or OffscreenCanvas are
   * unavailable.
   */
  async encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
    await this.start();
    const viaMain = () => new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), type, quality));
    if (this.fallback || !this.workerUrl || typeof OffscreenCanvas === 'undefined') return viaMain();
    if (!this.encoder) {
      this.encoder = this.spawn(this.workerUrl)
        .then((w) => {
          const slot: Slot = { worker: w, busy: 0 };
          w.onmessage = (e) => this.onMessage(e);
          return slot;
        })
        .catch(() => null);
    }
    const slot = await this.encoder;
    if (!slot) return viaMain();
    try {
      const bitmap = await createImageBitmap(canvas);
      return await new Promise<Blob>((resolve, reject) => {
        const id = ++this.seq;
        slot.busy++;
        this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, slot });
        slot.worker.postMessage({ id, msg: { op: 'encode', bitmap, type, quality } }, [bitmap]);
      });
    } catch {
      return viaMain();
    }
  }

  private addSlot(w: Worker) {
    const slot: Slot = { worker: w, busy: 0 };
    // compile the hot paths before the first page needs them
    w.postMessage({ id: -1, msg: { op: 'warmup' } });
    w.onmessage = (e) => this.onMessage(e);
    w.onerror = (e) => {
      console.warn('[MangaLens] worker error', e);
      this.slots = this.slots.filter((s) => s !== slot);
      for (const [id, p] of this.pending) if (p.slot === slot) {
        p.reject(new Error('worker crashed'));
        this.pending.delete(id);
      }
      for (const [pg, s] of this.pageSlot) if (s === slot) this.pageSlot.delete(pg);
      if (!this.slots.length) {
        this.fallback = true;
        this.setMode('main');
      }
    };
    this.slots.push(slot);
  }

  /** per operation: [count, ms waiting in the worker queue, ms computing] (diagnostics) */
  stats: Record<string, [number, number, number]> = {};

  private onMessage(e: MessageEvent) {
    const { id, ok, result, error, t } = e.data || {};
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (t && p.sent && p.op) {
      const st = (this.stats[p.op] ||= [0, 0, 0]);
      st[0]++;
      st[1] += Math.round(t[0] - p.sent);
      st[2] += Math.round(t[1] - t[0]);
    }
    p.slot.busy--;
    if (ok) p.resolve(result);
    else p.reject(new Error(error));
  }

  private slotFor(msg: EngineRequest): Slot {
    const page = (msg as { page?: string }).page;
    if (page) {
      let s = this.pageSlot.get(page);
      if (!s || !this.slots.includes(s)) {
        // pages are pinned to the least loaded worker when they are created
        s = this.slots.reduce((a, b) => (countPages(this.pageSlot, b) < countPages(this.pageSlot, a) ? b : a));
        this.pageSlot.set(page, s);
      }
      if (msg.op === 'release') this.pageSlot.delete(page);
      return s;
    }
    return this.slots.reduce((a, b) => (b.busy < a.busy ? b : a));
  }

  async request<T>(msg: EngineRequest, transfer: Transferable[] = []): Promise<T> {
    // nothing to let go of in an engine that never started
    if (msg.op === 'release' && !this.ready) return undefined as T;
    await this.start();
    if (this.fallback || !this.slots.length) {
      // serialise main-thread work so it never piles up in one frame
      const run = async () => {
        await yieldToMain();
        return engineHandle(msg).result as T;
      };
      const p = this.queue.then(run, run);
      this.queue = p.catch(() => {});
      return p;
    }
    const slot = this.slotFor(msg);
    return new Promise<T>((resolve, reject) => {
      const id = ++this.seq;
      slot.busy++;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, slot, sent: performance.timeOrigin + performance.now(), op: msg.op });
      slot.worker.postMessage({ id, msg }, transfer);
    });
  }
}

function countPages(map: Map<string, Slot>, s: Slot) {
  let n = 0;
  for (const v of map.values()) if (v === s) n++;
  return n;
}
