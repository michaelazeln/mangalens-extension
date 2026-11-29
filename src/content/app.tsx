/**
 * Content entry shared by the extension and the userscript.
 */
import { createRoot } from 'react-dom/client';
import { normalizeSettings, SETTINGS_KEY } from '../shared/settings';
import { hostOf } from '../shared/util';
import { DETECTED_KEY, LiveController } from './live/controller';
import type { Platform } from './platform/types';
import { initialUiState, Store, type FrameStat, type UiState } from './store';
import { App } from './ui/App';
import { CSS } from './ui/styles';

declare global {
  interface Window {
    __mangalens?: { ctl: LiveController; store: Store<UiState> };
  }
}

const BUSY = ['queued', 'loading', 'analyzing', 'cleaning', 'redrawing'];

export async function start(platform: Platform) {
  if (window.__mangalens) return;
  if (location.protocol === 'chrome-extension:' || location.protocol === 'moz-extension:') return;
  // per-site settings follow the page in the address bar, also for readers inside iframes
  const host = platform.subframe ? await platform.topHost() : hostOf(location.href);
  if (window.__mangalens) return;
  const store = new Store<UiState>(initialUiState(host));
  const raw = await platform.storage.get(SETTINGS_KEY);
  const settings = normalizeSettings(raw);
  store.set({ settings, live: settings.liveSites.includes(host), keyState: settings.apiKey ? 'unknown' : 'missing' });
  const ctl = new LiveController(platform, store, host);
  store.set({ live: ctl.computeLive(settings) });
  window.__mangalens = { ctl, store };

  platform.storage.onChanged((key, value) => {
    if (key === SETTINGS_KEY) ctl.applySettings(normalizeSettings(value));
    else if (key === DETECTED_KEY) ctl.onDetectedChanged(value);
  });

  if (platform.subframe) {
    startFrame(platform, ctl);
    return;
  }

  // UI lives in a shadow root so site CSS cannot touch it (and ours cannot leak)
  let mounted = false;
  const mount = () => {
    if (mounted) return;
    mounted = true;
    const host = document.createElement('div');
    host.setAttribute('data-mangalens-ui', '');
    host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const st = document.createElement('style');
      st.textContent = CSS;
      shadow.appendChild(st);
    }
    const rootEl = document.createElement('div');
    shadow.appendChild(rootEl);
    document.documentElement.appendChild(host);
    createRoot(rootEl).render(<App ctl={ctl} store={store} />);
    // the brand font is used by the panel header
    void ctl.fonts.ensure('bangers', false, false);
  };

  // mount lazily: when the tab should show, or when the user asks for the panel
  const maybeMount = () => {
    const st = store.get();
    if (st.tabVisible || st.panelOpen || st.editor.open) mount();
  };
  store.subscribe(maybeMount);

  platform.onCommand((cmd, data) => {
    switch (cmd) {
      case 'open-panel':
        store.set({ tabVisible: true, panelOpen: true });
        break;
      case 'toggle-panel':
        store.set((s) => ({ tabVisible: true, panelOpen: !s.panelOpen }));
        break;
      case 'toggle-live':
        void ctl.setLive(!store.get().live);
        store.set({ tabVisible: true });
        break;
      case 'translate-all':
        if (data.relayed) break;
        store.set({ tabVisible: true });
        ctl.translateTargets('all');
        break;
      case 'translate-visible':
        if (data.relayed) break;
        ctl.translateTargets('this');
        break;
      case 'translate-image': {
        const job = ctl.findJobForUrl(data.srcUrl as string | undefined);
        store.set({ tabVisible: true });
        if (job) ctl.enqueue(job, 'translate', job.status === 'done', true);
        else ctl.toast('warn', 'That image could not be found on the page.');
        break;
      }
      case 'edit-image': {
        const job = ctl.findJobForUrl(data.srcUrl as string | undefined);
        if (!job) break;
        store.set((s) => ({ tabVisible: true, panelOpen: true, mode: 'edit', editor: { ...s.editor, open: !!job.doc, pageId: job.id, selection: [] } }));
        if (!job.doc) ctl.enqueue(job, 'translate', false, true);
        break;
      }
      case 'toggle-original-image': {
        const job = ctl.findJobForUrl(data.srcUrl as string | undefined);
        if (job) ctl.toggleOriginal(job);
        break;
      }
      case 'toggle-original':
        if (data.relayed) break;
        ctl.toggleOriginal();
        break;
      // ---- messages from readers embedded in iframes
      case 'frame-status':
        if (data.relayed && typeof data.from === 'string') ctl.setFrameStat(data.from, data as unknown as FrameStat);
        break;
      case 'toast':
        if (data.relayed) ctl.toast((data.kind as 'info') || 'info', String(data.text || ''));
        break;
      case 'need-key':
        if (data.relayed) ctl.needKey();
        break;
      case 'status': {
        const reply = data.reply as (r: unknown) => void;
        const st = store.get();
        const fr = Object.values(st.frames);
        reply({
          host,
          live: st.live,
          pages: st.pages.length + fr.reduce((a, f) => a + f.total, 0),
          done: st.pages.filter((p) => p.status === 'done').length + fr.reduce((a, f) => a + f.done, 0),
          busy: st.pages.filter((p) => BUSY.includes(p.status)).length + fr.reduce((a, f) => a + f.busy, 0),
          hasKey: !!st.settings.apiKey,
        });
        break;
      }
    }
  });

  ctl.start();
  maybeMount();
  if (store.get().live) store.set({ tabVisible: true });
  if (platform.kind === 'userscript') setTimeout(() => offerEmbeddedReader(ctl), 4000);
}

/** MangaLens inside an iframe: no UI, follows commands from the panel in the top frame. */
function startFrame(platform: Platform, ctl: LiveController) {
  platform.onCommand((cmd, data) => {
    const force = !!data.force;
    switch (cmd) {
      case 'translate-all':
        ctl.translateTargets('all', force);
        break;
      case 'translate-visible':
        ctl.translateTargets('this', force);
        break;
      case 'inpaint-all':
        ctl.inpaintTargets('all');
        break;
      case 'colorize-all':
        ctl.colorizeTargets('all');
        break;
      case 'cancel-all':
        ctl.cancelAll(true);
        break;
      case 'retry-failed':
        ctl.retryFailed();
        break;
      case 'show-original':
        ctl.setShowOriginal(!!data.on, 'all');
        break;
      case 'toggle-original':
        if (!data.relayed) ctl.toggleOriginal();
        break;
      case 'download-all':
        void ctl.downloadTargets('all');
        break;
      case 'translate-image': {
        const job = ctl.findJobForUrl(data.srcUrl as string | undefined);
        if (job) ctl.enqueue(job, 'translate', job.status === 'done', true);
        break;
      }
      case 'toggle-original-image': {
        const job = ctl.findJobForUrl(data.srcUrl as string | undefined);
        if (job) ctl.toggleOriginal(job);
        break;
      }
      case 'edit-image':
        ctl.toast('info', 'Pages inside embedded readers are translated live; open the reader on its own to edit them.');
        break;
    }
  });
  ctl.start();
}

/**
 * Userscripts stay out of iframes (the bundle is big and most frames are ads). When the pages of
 * this site live in an embedded reader, offer to open that reader directly.
 */
function offerEmbeddedReader(ctl: LiveController) {
  if (ctl.order.length) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  const frame = Array.from(document.querySelectorAll('iframe')).find((f) => {
    const r = f.getBoundingClientRect();
    const src = f.src || '';
    return r.width >= vw * 0.55 && r.height >= Math.min(500, vh * 0.5) && /^https?:/.test(src) && !/youtube|vimeo|disqus|facebook|twitter|doubleclick|googlesyndication|recaptcha/i.test(src);
  });
  if (!frame) return;
  ctl.store.set({ tabVisible: true });
  ctl.toast('info', 'The pages on this site are inside an embedded reader. Open it on its own to translate them.', {
    label: 'Open reader',
    run: () => {
      location.href = frame.src;
    },
  });
}
