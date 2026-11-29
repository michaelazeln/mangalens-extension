import { arrayBufferToBase64, uid } from '../../shared/util';
import { anchorDownload, guessTopHost, makeBridgeError, type Bridge, type Platform } from './types';

let seq = 1;

function portCall<T>(method: string, params: unknown, onEvent: ((e: any) => void) | null, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(makeBridgeError({ message: 'Cancelled', name: 'AbortError', code: 'cancelled' }));
    let port: any;
    try {
      port = chrome.runtime.connect({ name: 'ml' });
    } catch (e) {
      return reject(makeBridgeError({ message: 'MangaLens was updated or reloaded — refresh this page.', code: 'context' }));
    }
    const id = seq++;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
      fn();
    };
    const onAbort = () => {
      try {
        port.postMessage({ id, cancel: true });
      } catch {
        /* ignore */
      }
      finish(() => reject(makeBridgeError({ message: 'Cancelled', name: 'AbortError', code: 'cancelled' })));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    port.onMessage.addListener((m: any) => {
      if (m?.id !== id) return;
      if (m.event !== undefined) {
        try {
          onEvent?.(m.event);
        } catch (e) {
          console.error('[MangaLens] stream handler', e);
        }
        return;
      }
      if (m.error) finish(() => reject(makeBridgeError(m.error)));
      else finish(() => resolve(m.result as T));
    });
    port.onDisconnect.addListener(() => {
      const le = chrome.runtime.lastError;
      finish(() => reject(makeBridgeError({ message: le?.message ? `Background disconnected: ${le.message}` : 'Background disconnected', code: 'disconnected' })));
    });
    port.postMessage({ id, method, params });
  });
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    // a service worker restart mid-call drops the port; try once more
    if (e?.code === 'disconnected') return fn();
    throw e;
  }
}

export function createExtensionPlatform(): Platform {
  const instanceId = uid();
  let subframe = false;
  try {
    subframe = window.top !== window;
  } catch {
    subframe = true;
  }
  const bridge: Bridge = {
    call: (method, params, signal) => withRetry(() => portCall(method, params, null, signal)),
    stream: (method, params, onEvent, signal) => withRetry(() => portCall(method, params, onEvent, signal)),
  };
  const listeners: ((k: string, v: unknown) => void)[] = [];
  chrome.storage.onChanged.addListener((changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local') return;
    for (const [k, c] of Object.entries(changes)) listeners.forEach((l) => l(k, c.newValue));
  });
  return {
    kind: 'extension',
    bridge,
    storage: {
      async get<T>(key: string) {
        const r = await chrome.storage.local.get(key);
        return r[key] as T | undefined;
      },
      async set(key: string, value: unknown) {
        await chrome.storage.local.set({ [key]: value });
      },
      onChanged(cb) {
        listeners.push(cb);
      },
    },
    async fontData(file: string) {
      const res = await fetch(chrome.runtime.getURL(`fonts/${file}`));
      if (!res.ok) throw new Error(`font ${file} missing`);
      return res.arrayBuffer();
    },
    async workerSource() {
      const res = await fetch(chrome.runtime.getURL('worker.js'));
      return res.text();
    },
    onCommand(cb) {
      chrome.runtime.onMessage.addListener((msg: any, _sender: any, sendResponse: (r: unknown) => void) => {
        if (msg?.type === 'ml.cmd') {
          if (msg.from === instanceId) return false;
          cb(msg.cmd, msg);
          sendResponse({ ok: true });
        } else if (msg?.type === 'ml.status') {
          if (subframe) return false;
          cb('status', { reply: sendResponse });
          return true;
        } else if (msg?.type === 'ml.ping') {
          sendResponse({ app: true });
        }
        return false;
      });
      // commands that were queued before this instance started (injected on demand)
      const w = window as unknown as { __mlPending?: [string, Record<string, unknown>][]; __mlRun?: (c: string, d?: Record<string, unknown>) => void };
      const pending = w.__mlPending;
      w.__mlPending = undefined;
      w.__mlRun = (c, d) => cb(c, d || {});
      pending?.forEach(([c, d]) => cb(c, d || {}));
    },
    subframe,
    instanceId,
    async topHost() {
      if (!subframe) return location.hostname;
      const ao = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
      if (ao && ao.length) {
        try {
          return new URL(ao[ao.length - 1]).hostname;
        } catch {
          /* fall through */
        }
      }
      try {
        const info = await bridge.call<{ url?: string }>('tab.info', {});
        if (info?.url) return new URL(info.url).hostname;
      } catch {
        /* fall through */
      }
      return guessTopHost();
    },
    relay(target, cmd, data = {}) {
      try {
        const p = chrome.runtime.sendMessage({ type: 'ml.relay', target, cmd, data, from: instanceId });
        (p as Promise<unknown> | undefined)?.catch?.(() => {});
      } catch {
        /* extension reloaded */
      }
    },
    canCapture: true,
    async download(blob: Blob, filename: string) {
      try {
        await anchorDownload(blob, filename);
      } catch {
        const b64 = arrayBufferToBase64(await blob.arrayBuffer());
        await bridge.call('download', { b64, mime: blob.type || 'application/octet-stream', filename });
      }
    },
  };
}
