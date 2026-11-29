/**
 * Finds page images on the site (including ones added later by infinite scroll / lazy loading)
 * and reports how close each one is to the viewport. Understands the common ways readers show
 * pages: <img> (incl. <picture>, srcset, blob: URLs), <canvas>, CSS background images, and
 * images inside shadow roots.
 */
import { throttle } from '../../shared/util';
import { bgGeometry, knownSize, parseBgUrl, probeSize, visibleFraction } from './bgimage';
import type { Target } from './display';

export interface ScanCallbacks {
  onCandidate(el: Target): void;
  onGone(el: Target): void;
  onScroll(): void;
  /** a known element may now show a different page */
  onSourceChange(el: Target): void;
}

const UI_SELECTOR = '[data-mangalens-ui],[data-mangalens-layer],[data-mangalens-badge]';
const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-url', 'data-echo'];
const OBSERVE: MutationObserverInit = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['src', 'srcset', 'data-src', 'class', 'style'],
};
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'svg', 'SVG', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'LINK', 'META', 'BR', 'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON']);

function shadowOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;
  if (!el.tagName.includes('-') && !CUSTOM_HOSTS.has(el.tagName)) return null;
  try {
    // extension APIs that also reach closed shadow roots (Chrome: chrome.dom, Firefox: on the element)
    const ff = (el as Element & { openOrClosedShadowRoot?: () => ShadowRoot | null }).openOrClosedShadowRoot;
    if (typeof ff === 'function') return ff.call(el) || null;
    const dom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } } }).chrome?.dom;
    return dom?.openOrClosedShadowRoot?.(el) || null;
  } catch {
    return null;
  }
}
/** built-in elements that may host a shadow root (custom elements always have a dash) */
const CUSTOM_HOSTS = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'SPAN', 'HEADER', 'FOOTER', 'NAV', 'BLOCKQUOTE', 'BODY', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

export class Scanner {
  private known = new Set<Target>();
  private roots = new Set<ShadowRoot>();
  /** images a JS lazy-loader has not filled in yet, with the URL it will load */
  readonly lazy = new Map<HTMLImageElement, string>();
  private mo: MutationObserver | null = null;
  private loadHandler = (e: Event) => {
    const t = e.target;
    if (!(t instanceof HTMLImageElement)) return;
    if (this.known.has(t)) this.cb.onSourceChange(t);
    else this.consider(t);
  };
  private scrollHandler: () => void;
  private rescanSoon: () => void;
  private deepSoon: () => void;
  /** pages on this site are CSS backgrounds: keep deep-scanning */
  private bgSite = false;
  private deepRuns = 0;

  constructor(private cb: ScanCallbacks, private minSize: () => number) {
    this.scrollHandler = throttle(() => this.cb.onScroll(), 120);
    this.rescanSoon = throttle(() => this.rescan(), 400);
    this.deepSoon = throttle(() => this.deepScan(), 2000);
  }

  start() {
    this.mo = new MutationObserver((recs) => this.onMutations(recs));
    this.mo.observe(document.documentElement, OBSERVE);
    this.rescan();
    this.deepScan();
    document.addEventListener('load', this.loadHandler, true);
    window.addEventListener('scroll', this.scrollHandler, { capture: true, passive: true });
    window.addEventListener('resize', this.scrollHandler, { passive: true });
  }

  stop() {
    this.mo?.disconnect();
    document.removeEventListener('load', this.loadHandler, true);
    window.removeEventListener('scroll', this.scrollHandler, true);
    window.removeEventListener('resize', this.scrollHandler);
  }

  private onMutations(recs: MutationRecord[]) {
    let any = false, deep = false;
    for (const r of recs) {
      if (r.type === 'childList') {
        r.removedNodes.forEach((n) => {
          if (n instanceof Element) this.checkRemoved(n);
        });
        if (r.addedNodes.length) {
          any = true;
          deep = true;
        }
        continue;
      }
      const t = r.target as Element;
      if (t.closest?.(UI_SELECTOR)) continue;
      const attr = r.attributeName || '';
      if (this.known.has(t as Target)) {
        const relevant = t instanceof HTMLImageElement ? attr === 'src' || attr === 'srcset' || attr === 'data-src' : !(t instanceof HTMLCanvasElement) && (attr === 'style' || attr === 'class');
        if (relevant) this.cb.onSourceChange(t as Target);
        continue;
      }
      if (t instanceof HTMLImageElement) any = true;
      else if (attr === 'style' && (t as HTMLElement).style?.backgroundImage) any = true;
      else if (attr === 'class' && this.bgSite) deep = true;
    }
    if (any) this.rescanSoon();
    if (deep && (this.bgSite || this.known.size < 3 || this.roots.size)) this.deepSoon();
  }

  private checkRemoved(n: Element) {
    for (const el of this.known) {
      if (el === n || n.contains(el)) {
        // virtualised readers detach & reattach: confirm a bit later
        setTimeout(() => {
          if (!el.isConnected && this.known.has(el)) {
            this.known.delete(el);
            this.cb.onGone(el);
          }
        }, 1500);
      }
    }
  }

  rescan() {
    const imgs = document.images;
    for (let i = 0; i < imgs.length; i++) this.consider(imgs[i]);
    const canvases = document.getElementsByTagName('canvas');
    for (let i = 0; i < canvases.length; i++) this.consider(canvases[i]);
    const styled = document.querySelectorAll<HTMLElement>('[style*="background"]');
    for (let i = 0; i < styled.length && i < 3000; i++) {
      const el = styled[i];
      if (el !== document.body && el !== document.documentElement && el.style.backgroundImage.includes('url(')) this.consider(el);
    }
    for (const root of this.roots) {
      if (!root.host.isConnected) {
        this.roots.delete(root);
        continue;
      }
      root.querySelectorAll<HTMLImageElement | HTMLCanvasElement>('img,canvas').forEach((el) => this.consider(el));
    }
    this.cb.onScroll();
  }

  /**
   * Walk the whole tree once in a while: finds stylesheet-driven background pages and shadow
   * roots (which `document.images` and our observer cannot see into).
   */
  private deepScan() {
    this.deepRuns++;
    let visited = 0;
    const visit = (root: Document | ShadowRoot) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
        acceptNode: (n) => {
          const el = n as Element;
          if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
          if (el.hasAttribute('data-mangalens-ui') || el.hasAttribute('data-mangalens-layer')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let n: Node | null;
      while ((n = walker.nextNode()) && visited++ < 25000) {
        const el = n as HTMLElement;
        const sr = shadowOf(el);
        if (sr) {
          if (!this.roots.has(sr)) {
            this.roots.add(sr);
            try {
              this.mo?.observe(sr, OBSERVE);
              // load events are not composed: they never reach the document's listener
              sr.addEventListener('load', this.loadHandler, true);
            } catch {
              /* ignore */
            }
          }
          visit(sr);
        }
        if (el instanceof HTMLImageElement || el instanceof HTMLCanvasElement) {
          if (root !== document) this.consider(el);
          continue;
        }
        if (this.known.has(el) || el === document.body || el === document.documentElement) continue;
        if (el.clientWidth < 120 || el.clientHeight < 70) continue;
        const bg = getComputedStyle(el).backgroundImage;
        if (!bg || bg === 'none' || !bg.includes('url(')) continue;
        if (this.consider(el)) this.bgSite = true;
      }
    };
    visit(document);
  }

  /** Is this element a page image worth translating? */
  isCandidate(el: Target): boolean {
    if (el.closest(UI_SELECTOR)) return false;
    const min = this.minSize();
    let nw = 0, nh = 0;
    if (el instanceof HTMLImageElement) {
      if (!el.complete || !el.naturalWidth) {
        const lazyUrl = el.complete ? this.lazyPending(el) : '';
        if (lazyUrl) this.lazy.set(el, lazyUrl);
        return false;
      }
      const src = el.currentSrc || el.src || '';
      if (/^data:image\/svg|\.svg(\?|#|$)/i.test(src)) return false;
      if (el.getAttribute('data-ml-state') !== 'translated') {
        const lazyUrl = this.lazyPending(el);
        if (lazyUrl) {
          this.lazy.set(el, lazyUrl);
          return false;
        }
      }
      this.lazy.delete(el);
      nw = el.naturalWidth;
      nh = el.naturalHeight;
    } else if (el instanceof HTMLCanvasElement) {
      nw = el.width;
      nh = el.height;
    } else {
      if (el === document.body || el === document.documentElement) return false;
      const url = el.getAttribute('data-ml-bg-src') || parseBgUrl(getComputedStyle(el).backgroundImage);
      if (!url || /\.svg(\?|#|$)/i.test(url)) return false;
      const size = knownSize(url) || probeSize(url, () => this.consider(el));
      if (!size) return false;
      nw = size.w;
      nh = size.h;
      const g = bgGeometry(el, size);
      // patterns, sprites and decorations are not pages
      if (g.repeat || visibleFraction(g) < 0.5 || g.w < 120 || g.h < 70) return false;
    }
    if (Math.max(nw, nh) < min * 1.5 || Math.min(nw, nh) < min * 0.55) return false;
    if (nw / nh > 4.5) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 120 || r.height < 70) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.05) return false;
    return true;
  }

  /** The URL a JS lazy-loader will put in, while the element still shows a placeholder ('' otherwise). */
  private lazyPending(img: HTMLImageElement): string {
    const cur = img.currentSrc || img.src || '';
    let lazyUrl = '';
    for (const a of LAZY_ATTRS) {
      const v = img.getAttribute(a);
      if (!v || /^(data:|#|javascript:)/i.test(v)) continue;
      try {
        const want = new URL(v, location.href).href;
        if (want === cur || want === img.src) return '';
        lazyUrl ||= want;
      } catch {
        /* not a URL */
      }
    }
    if (!lazyUrl) return '';
    // the lazy URL is not what is shown; only a placeholder-looking source means "not loaded yet"
    // (loaders that put the real picture in srcset keep a stale data-src around)
    const placeholder = /^data:/i.test(cur) || !cur || img.naturalWidth <= 64 || /(placeholder|loading|lazy|blank|spacer|default|gr[ae]y|transparen|pixel|dummy)[^/]*\.(gif|png|jpe?g|webp|svg)/i.test(cur);
    return placeholder ? lazyUrl : '';
  }

  private consider(el: Target): boolean {
    if (this.known.has(el)) return false;
    if (!this.isCandidate(el)) return false;
    this.known.add(el);
    this.cb.onCandidate(el);
    return true;
  }

  forget(el: Target) {
    this.known.delete(el);
  }

  /** Let native lazy images ahead of the reader load now, so we can translate them in advance. */
  wakeLazy(aheadPx: number) {
    const vh = window.innerHeight;
    const imgs = document.images;
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (img.complete || img.loading !== 'lazy') continue;
      const r = img.getBoundingClientRect();
      if (r.top < vh + aheadPx && r.bottom > -vh) img.loading = 'eager';
    }
  }

  /** Does the page look like a comic reader? */
  looksLikeReader(): boolean {
    let big = 0;
    for (const el of this.known) {
      const r = el.getBoundingClientRect();
      if ((r.width >= 300 && r.height >= 300) || r.height > r.width * 1.8) big++;
      if (big >= 2) return true;
    }
    if (big === 1) {
      const [el] = [...this.known];
      const r = el.getBoundingClientRect();
      return r.height >= 600 || r.width >= 600;
    }
    return false;
  }
}

/** Signed distance (px) from the viewport: 0 when visible, >0 below, <0 above. */
export function viewportDistance(el: Element): number {
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight;
  if (r.bottom < 0) return r.bottom; // above (negative)
  if (r.top > vh) return r.top - vh; // below
  return 0;
}

export function visibleArea(el: Element): number {
  const r = el.getBoundingClientRect();
  const w = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0));
  const h = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
  return w * h;
}

/** Document order across shadow trees (compareDocumentPosition is arbitrary between trees). */
export function composedCompare(a: Node, b: Node): number {
  if (a === b) return 0;
  const chain = (n: Node) => {
    const out: Node[] = [n];
    let cur: Node = n;
    for (let i = 0; i < 32; i++) {
      const root = cur.getRootNode();
      if (root instanceof ShadowRoot) {
        cur = root.host;
        out.push(cur);
      } else break;
    }
    return out.reverse();
  };
  const A = chain(a), B = chain(b);
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    if (A[i] === B[i]) continue;
    const pos = A[i].compareDocumentPosition(B[i]);
    if (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) return -1;
    if (pos & Node.DOCUMENT_POSITION_CONTAINS) return 1;
    return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  }
  return A.length - B.length;
}
