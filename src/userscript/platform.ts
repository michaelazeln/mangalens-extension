/**
 * Userscript platform (Safari via the "Userscripts" app on iOS/iPadOS, Tampermonkey /
 * Violentmonkey on Firefox for Android or any desktop browser). The "background" services
 * run in-page; cross-origin requests use GM.xmlHttpRequest.
 */
import { createIdbCache } from '../core/idbCache';
import { createServices, serializeError } from '../core/services';
import { anchorDownload, makeBridgeError, type Bridge, type Platform } from '../content/platform/types';
import { arrayBufferToBase64, uid } from '../shared/util';

type GmResponse = { status: number; response: any; responseText?: string; responseHeaders?: string; finalUrl?: string };

function gmRequest(details: Record<string, unknown>): Promise<GmResponse> {
  const g: any = typeof GM !== 'undefined' ? GM : null;
  const fn = g?.xmlHttpRequest || (typeof GM_xmlhttpRequest !== 'undefined' ? GM_xmlhttpRequest : null);
  if (!fn) return Promise.reject(new Error('GM.xmlHttpRequest is not available (grant missing?)'));
  return new Promise((resolve, reject) => {
    const res = fn({
      ...details,
      onload: (r: GmResponse) => resolve(r),
      onerror: (e: unknown) => reject(new Error(`Request failed: ${(e as any)?.error || 'network error'}`)),
      ontimeout: () => reject(new Error('Request timed out')),
      onabort: () => reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })),
    });
    // GM4 returns a promise in some managers; errors surface through onerror anyway
    if (res && typeof res.catch === 'function') res.catch(() => {});
  });
}

function parseHeaders(raw = ''): Headers {
  const h = new Headers();
  for (const line of raw.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) {
      try {
        h.append(line.slice(0, i).trim(), line.slice(i + 1).trim());
      } catch {
        /* ignore invalid header */
      }
    }
  }
  return h;
}

let pageFetchWorks: boolean | null = null;

async function httpFetch(url: string, init: RequestInit & { stream?: boolean }): Promise<Response> {
  if (pageFetchWorks !== false) {
    try {
      const res = await fetch(url, { ...init, credentials: 'omit', mode: 'cors' });
      pageFetchWorks = true;
      return res;
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
      pageFetchWorks = false; // CSP / CORS blocked in this page: use GM from now on
    }
  }
  const r = await gmRequest({
    method: init.method || 'GET',
    url,
    headers: init.headers,
    data: init.body,
    responseType: 'text',
    anonymous: true,
  });
  return new Response(r.responseText ?? r.response ?? '', { status: r.status || 200, headers: parseHeaders(r.responseHeaders) });
}

async function fetchBinary(url: string, referer?: string) {
  if (url.startsWith('data:')) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
    if (!m) throw new Error('bad data url');
    return { mime: m[1] || 'image/png', b64: m[2] ? m[3] : btoa(decodeURIComponent(m[3])) };
  }
  if (url.startsWith('blob:') || new URL(url, location.href).origin === location.origin) {
    const res = await fetch(url);
    const buf = await res.arrayBuffer();
    return { b64: arrayBufferToBase64(buf), mime: res.headers.get('content-type') || 'image/jpeg' };
  }
  const get = (responseType: string) => gmRequest({ method: 'GET', url, responseType, headers: referer ? { Referer: referer } : {} });
  let r = await get('arraybuffer');
  if (r.status && (r.status < 200 || r.status >= 300)) throw new Error(`Image request failed (HTTP ${r.status})`);
  // some managers only hand out binary data as a Blob
  if (!(r.response instanceof ArrayBuffer) && !(r.response instanceof Blob)) r = await get('blob');
  let buf: ArrayBuffer;
  if (r.response instanceof ArrayBuffer) buf = r.response;
  else if (r.response instanceof Blob) buf = await r.response.arrayBuffer();
  else if (r.response && typeof r.response === 'object' && 'byteLength' in r.response) buf = (r.response as ArrayBufferView).buffer as ArrayBuffer;
  else throw new Error('This userscript manager cannot download images; try Tampermonkey or Violentmonkey');
  const ct = parseHeaders(r.responseHeaders).get('content-type') || 'image/jpeg';
  return { b64: arrayBufferToBase64(buf), mime: ct.split(';')[0] };
}

const memo = new Map<string, unknown>();
const kv = {
  async get<T>(key: string): Promise<T | undefined> {
    if (memo.has(key)) return memo.get(key) as T;
    const g: any = typeof GM !== 'undefined' ? GM : null;
    let raw: unknown;
    if (g?.getValue) raw = await g.getValue(key);
    else if (typeof GM_getValue !== 'undefined') raw = GM_getValue(key);
    else raw = localStorage.getItem('mangalens:' + key);
    let val: unknown = raw;
    if (typeof raw === 'string') {
      try {
        val = JSON.parse(raw);
      } catch {
        val = raw;
      }
    }
    memo.set(key, val);
    return (val ?? undefined) as T | undefined;
  },
  async set(key: string, value: unknown) {
    memo.set(key, value);
    const s = JSON.stringify(value);
    const g: any = typeof GM !== 'undefined' ? GM : null;
    if (g?.setValue) await g.setValue(key, s);
    else if (typeof GM_setValue !== 'undefined') GM_setValue(key, s);
    else localStorage.setItem('mangalens:' + key, s);
    listeners.forEach((l) => l(key, value));
  },
};
const listeners: ((k: string, v: unknown) => void)[] = [];

export function createUserscriptPlatform(): Platform {
  const services = createServices({
    http: { fetch: httpFetch },
    kv,
    cache: createIdbCache('mangalens-cache'),
    fetchBinary,
  });
  const call = async (method: string, params: unknown, onEvent: ((e: any) => void) | null, signal?: AbortSignal) => {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await services.call(method, params, { emit: (e) => onEvent?.(e), signal: ac.signal });
    } catch (e) {
      throw makeBridgeError(serializeError(e));
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };
  const bridge: Bridge = {
    call: (m, p, s) => call(m, p, null, s) as Promise<any>,
    stream: (m, p, cb, s) => call(m, p, cb, s) as Promise<any>,
  };
  const fontCache = createIdbCache('mangalens-fonts', 200);
  const cmdListeners: ((cmd: string, data: Record<string, unknown>) => void)[] = [];
  const reg = (name: string, cmd: string) => {
    try {
      const g: any = typeof GM !== 'undefined' ? GM : null;
      if (g?.registerMenuCommand) g.registerMenuCommand(name, () => cmdListeners.forEach((l) => l(cmd, {})));
      else if (typeof GM_registerMenuCommand !== 'undefined') GM_registerMenuCommand(name, () => cmdListeners.forEach((l) => l(cmd, {})));
    } catch {
      /* menu commands are optional */
    }
  };
  reg('Open MangaLens panel', 'open-panel');
  reg('Translate all images', 'translate-all');
  reg('Toggle live translation on this site', 'toggle-live');
  return {
    kind: 'userscript',
    bridge,
    storage: {
      get: kv.get,
      set: kv.set,
      onChanged(cb) {
        listeners.push(cb);
      },
    },
    async fontData(file: string, cdn: string) {
      const hit = (await fontCache.get(file)) as ArrayBuffer | null;
      if (hit) return hit;
      const r = await gmRequest({ method: 'GET', url: cdn, responseType: 'arraybuffer' });
      let buf: ArrayBuffer = r.response;
      if (!(buf instanceof ArrayBuffer) && r.response instanceof Blob) buf = await r.response.arrayBuffer();
      await fontCache.put(file, buf).catch(() => {});
      return buf;
    },
    async workerSource() {
      return __WORKER_SOURCE__;
    },
    onCommand(cb) {
      cmdListeners.push(cb);
    },
    canCapture: false,
    download: anchorDownload,
    // userscripts run in the top frame only (@noframes keeps the big bundle out of ad iframes);
    // embedded readers are offered as "open the reader directly" instead
    subframe: false,
    instanceId: uid(),
    async topHost() {
      return location.hostname;
    },
    relay() {
      /* no frames to talk to */
    },
  };
}
