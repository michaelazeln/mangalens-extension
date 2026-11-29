export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let uidCounter = 0;
export function uid(prefix = 'id'): string {
  uidCounter = (uidCounter + 1) % 1e9;
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}${uidCounter.toString(36)}`;
}

/** FNV-1a 32 bit hash, hex encoded. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function hashBytes(bytes: Uint8Array | Uint8ClampedArray, step = 1): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += step) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number): T & { flush(): void; cancel(): void } {
  let t: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: any[] | null = null;
  const wrapped = ((...args: any[]) => {
    lastArgs = args;
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      const a = lastArgs;
      lastArgs = null;
      if (a) fn(...a);
    }, ms);
  }) as T & { flush(): void; cancel(): void };
  wrapped.flush = () => {
    if (t) clearTimeout(t);
    t = null;
    const a = lastArgs;
    lastArgs = null;
    if (a) fn(...a);
  };
  wrapped.cancel = () => {
    if (t) clearTimeout(t);
    t = null;
    lastArgs = null;
  };
  return wrapped;
}

export function throttle<T extends (...a: any[]) => void>(fn: T, ms: number): T {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: any[] | null = null;
  return ((...args: any[]) => {
    const now = Date.now();
    const remaining = ms - (now - last);
    if (remaining <= 0) {
      last = now;
      fn(...args);
    } else {
      pending = args;
      if (!timer)
        timer = setTimeout(() => {
          timer = null;
          last = Date.now();
          const a = pending;
          pending = null;
          if (a) fn(...a);
        }, remaining);
    }
  }) as T;
}

export function arrayBufferToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(out);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function base64ToBlob(b64: string, mime: string): Blob {
  return new Blob([base64ToBytes(b64)], { type: mime });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return arrayBufferToBase64(await blob.arrayBuffer());
}

export function errorMessage(e: unknown): string {
  if (!e) return 'Unknown error';
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message || e.name;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

export class AbortError extends Error {
  constructor(msg = 'Cancelled') {
    super(msg);
    this.name = 'AbortError';
  }
}

export function isAbort(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as Error).name === 'AbortError';
}

export function throwIfAborted(signal?: AbortSignal | null) {
  if (signal?.aborted) throw new AbortError();
}

/** Simple counting semaphore with priority ordering (lower number = sooner). */
export class Semaphore {
  private active = 0;
  private waiters: { prio: number; seq: number; resolve: () => void; signal?: AbortSignal; reject: (e: unknown) => void }[] = [];
  private seq = 0;
  constructor(public limit: number) {}
  get running() {
    return this.active;
  }
  get waiting() {
    return this.waiters.length;
  }
  setLimit(n: number) {
    this.limit = Math.max(1, n | 0);
    this.pump();
  }
  acquire(prio = 0, signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new AbortError());
      const w = {
        prio,
        seq: this.seq++,
        signal,
        reject,
        resolve: () => {
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            this.active--;
            this.pump();
          });
        },
      };
      this.waiters.push(w);
      signal?.addEventListener(
        'abort',
        () => {
          const i = this.waiters.indexOf(w);
          if (i >= 0) {
            this.waiters.splice(i, 1);
            reject(new AbortError());
          }
        },
        { once: true },
      );
      this.pump();
    });
  }
  /** Re-prioritise waiting entries. */
  reprioritise(fn: (signal?: AbortSignal) => number | undefined) {
    for (const w of this.waiters) {
      const p = fn(w.signal);
      if (p !== undefined) w.prio = p;
    }
  }
  private pump() {
    while (this.active < this.limit && this.waiters.length) {
      let bi = 0;
      for (let i = 1; i < this.waiters.length; i++) {
        const a = this.waiters[i];
        const b = this.waiters[bi];
        if (a.prio < b.prio || (a.prio === b.prio && a.seq < b.seq)) bi = i;
      }
      const w = this.waiters.splice(bi, 1)[0];
      this.active++;
      w.resolve();
    }
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatTokens(n: number): string {
  if (n < 1000) return `${n}`;
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(2)}M`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
