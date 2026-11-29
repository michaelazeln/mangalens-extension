/**
 * Extension background (MV3 service worker in Chrome/Edge, event page in Firefox).
 * Owns the network: Gemini calls with the user's key and cross-origin image fetches.
 */
import { createIdbCache } from '../core/idbCache';
import { createServices, serializeError, type ServiceEnv } from '../core/services';
import { arrayBufferToBase64 } from '../shared/util';

const kv = {
  async get<T>(key: string): Promise<T | undefined> {
    const r = await chrome.storage.local.get(key);
    return r[key] as T | undefined;
  },
  async set(key: string, value: unknown) {
    await chrome.storage.local.set({ [key]: value });
  },
};

// --- Referer rules so hotlink-protected image CDNs accept our fetches -----------------------
const refRules = new Map<string, { id: number; ref: string }>();
let nextRuleId = 1000 + Math.floor(Math.random() * 1000);
async function ensureReferer(url: string, referer?: string) {
  const dnr = chrome.declarativeNetRequest;
  if (!dnr?.updateSessionRules || !referer) return;
  let host: string, ref: string;
  try {
    host = new URL(url).hostname;
    ref = new URL(referer).href;
  } catch {
    return;
  }
  const prev = refRules.get(host);
  if (prev && prev.ref === ref) return;
  const id = nextRuleId++;
  try {
    await dnr.updateSessionRules({
      removeRuleIds: prev ? [prev.id] : [],
      addRules: [
        {
          id,
          priority: 1,
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: ref }] },
          condition: { requestDomains: [host], tabIds: [-1], resourceTypes: ['xmlhttprequest', 'other', 'image'] },
        },
      ],
    });
    refRules.set(host, { id, ref });
  } catch (e) {
    console.warn('[MangaLens] referer rule failed', e);
  }
}

async function fetchBinary(url: string, referer?: string) {
  if (url.startsWith('data:')) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
    if (!m) throw new Error('bad data url');
    return { mime: m[1] || 'image/png', b64: m[2] ? m[3] : btoa(decodeURIComponent(m[3])) };
  }
  await ensureReferer(url, referer);
  let res = await fetch(url, { credentials: 'include', cache: 'force-cache', referrer: referer, referrerPolicy: 'unsafe-url' } as RequestInit).catch(() => null);
  if (!res || !res.ok) res = await fetch(url, { credentials: 'omit', cache: 'force-cache' });
  if (!res.ok) throw new Error(`Image request failed (HTTP ${res.status})`);
  const buf = await res.arrayBuffer();
  let mime = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!/^image\//.test(mime)) mime = sniffMime(new Uint8Array(buf.slice(0, 16)));
  return { b64: arrayBufferToBase64(buf), mime };
}

function sniffMime(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'image/avif';
  return 'image/jpeg';
}

const env: ServiceEnv = {
  http: { fetch: (url, init) => fetch(url, init) },
  kv,
  cache: createIdbCache(),
  fetchBinary,
  async capture(windowId?: number) {
    return chrome.tabs.captureVisibleTab(windowId ?? null, { format: 'png' });
  },
  async download(b64: string, mime: string, filename: string) {
    if (!chrome.downloads?.download) throw new Error('downloads API unavailable');
    await chrome.downloads.download({ url: `data:${mime};base64,${b64}`, filename, saveAs: false, conflictAction: 'uniquify' });
  },
};

const services = createServices(env);

// --- keep the service worker alive while calls are in flight ------------------------------
let inFlight = 0;
let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
function busy(delta: number) {
  inFlight += delta;
  if (inFlight > 0 && !keepAliveTimer) keepAliveTimer = setInterval(() => chrome.runtime.getPlatformInfo?.(() => {}), 20000);
  if (inFlight <= 0 && keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
    inFlight = 0;
  }
}

chrome.runtime.onConnect.addListener((port: any) => {
  if (port.name !== 'ml') return;
  const controllers = new Map<number, AbortController>();
  let alive = true;
  port.onDisconnect.addListener(() => {
    alive = false;
    controllers.forEach((c) => c.abort());
    controllers.clear();
  });
  port.onMessage.addListener(async (msg: any) => {
    if (msg?.cancel) {
      controllers.get(msg.id)?.abort();
      return;
    }
    const { id, method, params } = msg || {};
    if (method === 'tab.info') {
      try {
        port.postMessage({ id, result: { url: port.sender?.tab?.url || '', frameId: port.sender?.frameId ?? 0 } });
      } catch {
        /* closed */
      }
      return;
    }
    const ac = new AbortController();
    controllers.set(id, ac);
    busy(1);
    const post = (m: unknown) => {
      if (!alive) return;
      try {
        port.postMessage(m);
      } catch {
        alive = false;
      }
    };
    try {
      const result = await services.call(method, params, {
        emit: (event) => post({ id, event }),
        signal: ac.signal,
        tabId: port.sender?.tab?.id,
        windowId: port.sender?.tab?.windowId,
      });
      post({ id, result });
    } catch (e) {
      post({ id, error: serializeError(e) });
    } finally {
      controllers.delete(id);
      busy(-1);
    }
  });
});

// --- frames: readers embedded in iframes -------------------------------------------------
async function injectApp(tabId: number, frameId: number, pending?: [string, Record<string, unknown>]) {
  if (!chrome.scripting?.executeScript) throw new Error('scripting API unavailable');
  if (pending) {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (c: string, d: Record<string, unknown>) => {
        const w = window as any;
        if (typeof w.__mlRun === 'function') w.__mlRun(c, d);
        else (w.__mlPending ||= []).push([c, d]);
      },
      args: pending,
    });
  }
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content.js'] });
}

/** Send a command to a frame; start MangaLens there first if it is not running yet. */
async function deliver(tabId: number | undefined, frameId: number, cmd: string, data: Record<string, unknown> = {}) {
  if (tabId === undefined || tabId < 0) return;
  const ok = await chrome.tabs
    .sendMessage(tabId, { type: 'ml.cmd', cmd, ...data }, { frameId })
    .then((r: any) => !!r?.ok)
    .catch(() => false);
  if (ok) return;
  try {
    await injectApp(tabId, frameId, [cmd, data]);
  } catch (e) {
    // browser pages, the extension gallery, PDFs…: nothing to translate there, not a fault
    console.info('[MangaLens] cannot run on this page:', (e as Error)?.message || e);
  }
}

// popup / content one-shot messages
chrome.runtime.onMessage.addListener((msg: any, sender: any, sendResponse: (r: unknown) => void) => {
  if (msg?.type === 'ml.injectFrame') {
    const tabId = sender?.tab?.id, frameId = sender?.frameId;
    if (tabId === undefined || !frameId) return false;
    injectApp(tabId, frameId, msg.pending).then(
      () => sendResponse({ ok: true }),
      (e) => sendResponse({ error: String(e?.message || e) }),
    );
    return true;
  }
  if (msg?.type === 'ml.relay') {
    const tabId = sender?.tab?.id;
    if (tabId === undefined) return false;
    const out = { type: 'ml.cmd', cmd: msg.cmd, ...(msg.data || {}), relayed: true, from: msg.from, fromFrame: sender?.frameId ?? 0 };
    const p = msg.target === 'top' ? chrome.tabs.sendMessage(tabId, out, { frameId: 0 }) : chrome.tabs.sendMessage(tabId, out);
    p?.catch?.(() => {});
    return false;
  }
  if (msg?.type !== 'ml.call') return false;
  const ac = new AbortController();
  services
    .call(msg.method, msg.params, { emit: () => {}, signal: ac.signal, tabId: sender?.tab?.id, windowId: sender?.tab?.windowId })
    .then((result) => sendResponse({ result }))
    .catch((e) => sendResponse({ error: serializeError(e) }));
  return true;
});

// --- context menus & keyboard commands ----------------------------------------------------

function setupMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'ml-translate-image', title: 'MangaLens: translate this image', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'ml-edit-image', title: 'MangaLens: open in editor', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'ml-toggle-original', title: 'MangaLens: show original / translation', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'ml-translate-page', title: 'MangaLens: translate all images on this page', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'ml-open-panel', title: 'MangaLens: open panel', contexts: ['page', 'action'] });
  });
}

chrome.runtime.onInstalled?.addListener(() => setupMenus());
chrome.runtime.onStartup?.addListener(() => setupMenus());

chrome.contextMenus?.onClicked.addListener((info: any, tab: any) => {
  const map: Record<string, string> = {
    'ml-translate-image': 'translate-image',
    'ml-edit-image': 'edit-image',
    'ml-toggle-original': 'toggle-original-image',
    'ml-translate-page': 'translate-all',
    'ml-open-panel': 'open-panel',
  };
  const cmd = map[info.menuItemId];
  if (cmd) void deliver(tab?.id, info.frameId || 0, cmd, { srcUrl: info.srcUrl });
});

chrome.commands?.onCommand.addListener((command: string, tab: any) => {
  const go = (t: any) => void deliver(t?.id, 0, command);
  if (tab) go(tab);
  else chrome.tabs.query({ active: true, currentWindow: true }, (tabs: any[]) => go(tabs[0]));
});
