/**
 * Puts rendered pages on the site without breaking its layout:
 *  - <img>: swap in our blob through `srcset` with a width descriptor + fixed `sizes`, so the
 *    intrinsic size (and therefore the page layout) stays exactly as before.
 *  - CSS background pages: swap the background layer through `image-set()` with a density that
 *    keeps the original intrinsic size, so background-size / position keep working.
 *  - <canvas> readers: a pointer-transparent overlay that tracks the element.
 *  - Pages whose Content-Security-Policy blocks `blob:` images: canvas overlays for everything
 *    (drawing into a canvas is not a network load, so no policy can block it).
 * Also draws small status badges next to images.
 */
import { bgGeometry, parseBgUrl, replaceBgLayer } from './bgimage';

const ATTR_ORIG_SRCSET = 'data-ml-orig-srcset';
const NONE = '\u0000none';

export type Target = HTMLImageElement | HTMLCanvasElement | HTMLElement;
export type ChangeKind = 'new-source' | 'reverted';

interface OverlayEntry {
  el: Target;
  node: HTMLImageElement | HTMLCanvasElement;
  url: string;
  blob?: Blob;
  /** size of the site's original image (for object-fit / background geometry) */
  natural: { w: number; h: number };
  outW: number;
  drawnKey?: string;
  drawing?: boolean;
}

interface BadgeEntry {
  el: Target;
  node: HTMLElement;
}

export interface DisplayHooks {
  onExternalChange(el: Target, kind: ChangeKind): void;
  /** the page blocks blob: images; everything must be re-applied as canvas overlays */
  onBlobBlocked?(): void;
}

export class Display {
  private applied = new WeakMap<HTMLImageElement, string>();
  private bgApplied = new WeakMap<HTMLElement, string>();
  private overlays = new Map<Target, OverlayEntry>();
  private badges = new Map<Target, BadgeEntry>();
  private layer: HTMLElement;
  private raf = 0;
  private suppress = new WeakSet<Element>();
  private observer: MutationObserver;
  private tick: ReturnType<typeof setInterval> | null = null;
  private overflowCache = new WeakMap<Element, boolean>();
  /** blob: images are blocked by the page's CSP: use canvas overlays */
  blobBlocked = false;

  constructor(private hooks: DisplayHooks) {
    this.layer = document.createElement('div');
    this.layer.setAttribute('data-mangalens-layer', '');
    Object.assign(this.layer.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '2147483600',
      contain: 'strict',
    } as CSSStyleDeclaration);
    document.documentElement.appendChild(this.layer);
    const sched = () => this.schedule();
    window.addEventListener('scroll', sched, { capture: true, passive: true });
    window.addEventListener('resize', sched, { passive: true });
    document.addEventListener(
      'securitypolicyviolation',
      (e) => {
        const ev = e as SecurityPolicyViolationEvent;
        if (/^blob/i.test(ev.blockedURI || '') && /img-src|default-src/.test(ev.effectiveDirective || ev.violatedDirective || '')) this.markBlobBlocked();
      },
      true,
    );
    this.observer = new MutationObserver((recs) => {
      for (const r of recs) {
        const el = r.target as Element;
        if (this.suppress.has(el)) continue;
        if (el instanceof HTMLImageElement) this.onImgMutation(el, r.attributeName || '');
        else if (el instanceof HTMLElement && this.bgApplied.has(el)) this.onBgMutation(el);
      }
    });
  }

  private markBlobBlocked() {
    if (this.blobBlocked) return;
    this.blobBlocked = true;
    console.info('[MangaLens] this page blocks blob: images; using canvas overlays');
    this.hooks.onBlobBlocked?.();
  }

  private withSuppressed(el: Element, fn: () => void) {
    this.suppress.add(el);
    try {
      fn();
    } finally {
      // MutationObserver callbacks are async; clear after they ran
      queueMicrotask(() => setTimeout(() => this.suppress.delete(el), 0));
    }
  }

  // ---------------------------------------------------------------- site changes
  private onImgMutation(el: HTMLImageElement, attr: string) {
    const ours = this.applied.get(el);
    if (!ours) return;
    const origSrc = el.getAttribute('data-ml-orig-src') || '';
    const nowSrc = el.getAttribute('src') || '';
    if (attr === 'src' && nowSrc !== origSrc) {
      // the site loaded another image into this element (virtualised / single-page readers)
      this.applied.delete(el);
      this.restoreAttrs(el);
      this.hooks.onExternalChange(el, 'new-source');
    } else if (attr === 'srcset' && !(el.getAttribute('srcset') || '').startsWith(ours)) {
      const now = el.getAttribute('srcset');
      const orig = el.getAttribute(ATTR_ORIG_SRCSET);
      if (now !== null && orig !== null && orig !== NONE && now !== orig) {
        // a different picture was put into srcset: this is a new page, not a reset
        el.setAttribute(ATTR_ORIG_SRCSET, now);
        this.applied.delete(el);
        this.restoreAttrs(el, true);
        this.hooks.onExternalChange(el, 'new-source');
      } else {
        // something reset srcset to the original: put ours back
        this.hooks.onExternalChange(el, 'reverted');
      }
    }
  }

  /** Background value the site's own styles produce right now (without our override). */
  private siteBgValue(el: HTMLElement): string {
    if (!this.bgApplied.has(el) && !el.hasAttribute('data-ml-orig-bg')) return getComputedStyle(el).backgroundImage;
    let value = '';
    this.withSuppressed(el, () => {
      const curVal = el.style.getPropertyValue('background-image');
      const curPrio = el.style.getPropertyPriority('background-image');
      const orig = el.getAttribute('data-ml-orig-bg');
      const origPrio = el.getAttribute('data-ml-orig-bg-prio') || '';
      if (orig === null || orig === NONE) el.style.removeProperty('background-image');
      else el.style.setProperty('background-image', orig, origPrio);
      value = getComputedStyle(el).backgroundImage;
      if (curVal) el.style.setProperty('background-image', curVal, curPrio);
      else el.style.removeProperty('background-image');
    });
    return value;
  }

  private onBgMutation(el: HTMLElement) {
    const ours = this.bgApplied.get(el);
    if (!ours) return;
    const inline = el.style.getPropertyValue('background-image');
    const intact = inline.includes(ours);
    if (!intact) {
      // the site rewrote the inline style: that is the new "original" inline value
      el.setAttribute('data-ml-orig-bg', inline || NONE);
      el.setAttribute('data-ml-orig-bg-prio', el.style.getPropertyPriority('background-image') || '');
    }
    const site = parseBgUrl(intact ? this.siteBgValue(el) : getComputedStyle(el).backgroundImage);
    const src = el.getAttribute('data-ml-bg-src') || '';
    if (site !== src) {
      this.bgApplied.delete(el);
      this.withSuppressed(el, () => {
        if (intact) this.restoreBgInline(el);
        this.clearBgAttrs(el);
      });
      this.hooks.onExternalChange(el, 'new-source');
    } else if (!intact) this.hooks.onExternalChange(el, 'reverted');
  }

  private restoreBgInline(el: HTMLElement) {
    const orig = el.getAttribute('data-ml-orig-bg');
    const prio = el.getAttribute('data-ml-orig-bg-prio') || '';
    if (orig === null || orig === NONE) el.style.removeProperty('background-image');
    else el.style.setProperty('background-image', orig, prio);
  }

  private clearBgAttrs(el: HTMLElement) {
    el.removeAttribute('data-ml-orig-bg');
    el.removeAttribute('data-ml-orig-bg-prio');
    el.removeAttribute('data-ml-bg-src');
    el.removeAttribute('data-ml-state');
  }

  // ---------------------------------------------------------------- apply / restore
  /**
   * Show `url` in place of the element's image. `outW` is the rendered pixel width and `layoutW`
   * the original intrinsic width: a width descriptor + fixed `sizes` makes the browser ignore the
   * original `src` during candidate selection (a lone "2x" candidate loses to src on 1x screens)
   * while keeping the intrinsic size — and therefore the page layout — exactly as before.
   */
  apply(el: Target, url: string, outW: number, layoutW: number, natural: { w: number; h: number }, blob?: Blob) {
    const layoutNatural = { w: layoutW || natural.w, h: Math.round(((layoutW || natural.w) / natural.w) * natural.h) };
    if (this.blobBlocked && blob) {
      // undo any in-place swap, then overlay a canvas
      this.restoreInPlace(el);
      this.overlay(el, url, outW, layoutNatural, blob, true);
      return;
    }
    if (el instanceof HTMLImageElement) {
      this.withSuppressed(el, () => {
        if (!el.hasAttribute('data-ml-orig-src')) {
          el.setAttribute('data-ml-orig-src', el.getAttribute('src') || '');
          el.setAttribute(ATTR_ORIG_SRCSET, el.hasAttribute('srcset') ? el.getAttribute('srcset') || '' : NONE);
          el.setAttribute('data-ml-orig-sizes', el.hasAttribute('sizes') ? el.getAttribute('sizes') || '' : NONE);
          const cur = el.currentSrc || el.src;
          if (cur && !cur.startsWith('blob:' + location.origin + '/') && !this.applied.has(el)) el.setAttribute('data-ml-orig-current', cur);
        }
        const w = Math.max(1, Math.round(outW));
        const sizes = `${Math.max(1, Math.round(layoutW))}px`;
        const pic = el.parentElement instanceof HTMLPictureElement ? el.parentElement : null;
        if (pic) {
          for (const s of Array.from(pic.querySelectorAll('source'))) {
            if (!s.hasAttribute(ATTR_ORIG_SRCSET)) {
              s.setAttribute(ATTR_ORIG_SRCSET, s.getAttribute('srcset') || '');
              s.setAttribute('data-ml-orig-sizes', s.hasAttribute('sizes') ? s.getAttribute('sizes') || '' : NONE);
            }
            s.setAttribute('srcset', `${url} ${w}w`);
            s.setAttribute('sizes', sizes);
          }
        }
        el.setAttribute('srcset', `${url} ${w}w`);
        el.setAttribute('sizes', sizes);
        el.setAttribute('data-ml-state', 'translated');
        this.applied.set(el, url);
      });
      this.observer.observe(el, { attributes: true, attributeFilter: ['src', 'srcset'] });
      if (blob) this.watchImgError(el, url);
      return;
    }
    if (!(el instanceof HTMLCanvasElement)) {
      const siteValue = this.siteBgValue(el);
      this.withSuppressed(el, () => {
        if (!el.hasAttribute('data-ml-orig-bg')) {
          el.setAttribute('data-ml-orig-bg', el.style.getPropertyValue('background-image') || NONE);
          el.setAttribute('data-ml-orig-bg-prio', el.style.getPropertyPriority('background-image') || '');
        }
        let src = el.getAttribute('data-ml-bg-src');
        if (!src) {
          src = parseBgUrl(siteValue);
          el.setAttribute('data-ml-bg-src', src);
        }
        const density = Math.max(0.05, outW / Math.max(1, layoutW || natural.w));
        el.style.setProperty('background-image', replaceBgLayer(siteValue, src, url, density), 'important');
        el.setAttribute('data-ml-state', 'translated');
        this.bgApplied.set(el, url);
      });
      this.observer.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
      return;
    }
    // canvas readers: overlay
    this.overlay(el, url, outW, layoutNatural, blob, false);
  }

  private watchImgError(el: HTMLImageElement, url: string) {
    const onErr = () => {
      el.removeEventListener('error', onErr);
      if (this.applied.get(el) === url && (el.currentSrc === url || !el.naturalWidth)) this.markBlobBlocked();
    };
    el.addEventListener('error', onErr);
    setTimeout(() => el.removeEventListener('error', onErr), 15000);
  }

  private overlay(el: Target, url: string, outW: number, natural: { w: number; h: number }, blob: Blob | undefined, asCanvas: boolean) {
    let ov = this.overlays.get(el);
    const wantCanvas = asCanvas || (this.blobBlocked && !!blob);
    if (ov && (ov.node instanceof HTMLCanvasElement) !== wantCanvas) {
      ov.node.remove();
      this.overlays.delete(el);
      ov = undefined;
    }
    if (!ov) {
      const node = wantCanvas ? document.createElement('canvas') : document.createElement('img');
      Object.assign(node.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none', maxWidth: 'none', maxHeight: 'none', margin: '0', padding: '0', border: '0' } as CSSStyleDeclaration);
      if (node instanceof HTMLImageElement) node.alt = '';
      this.layer.appendChild(node);
      ov = { el, node, url, natural, outW };
      this.overlays.set(el, ov);
    }
    ov.url = url;
    ov.blob = blob;
    ov.natural = natural;
    ov.outW = outW;
    ov.drawnKey = undefined;
    if (ov.node instanceof HTMLImageElement) ov.node.src = url;
    ov.node.style.display = '';
    el.setAttribute('data-ml-state', 'translated');
    this.ensureTick();
    this.schedule();
  }

  /** Undo in-place swaps (srcset / background) without touching overlays. */
  private restoreInPlace(el: Target) {
    if (el instanceof HTMLImageElement) {
      if (!this.applied.has(el)) return;
      this.withSuppressed(el, () => {
        this.applied.delete(el);
        this.restoreAttrs(el);
      });
    } else if (!(el instanceof HTMLCanvasElement) && this.bgApplied.has(el)) {
      this.withSuppressed(el, () => {
        this.bgApplied.delete(el);
        this.restoreBgInline(el);
        this.clearBgAttrs(el);
      });
    }
  }

  isApplied(el: Target): boolean {
    const ov = this.overlays.get(el);
    if (ov) return ov.node.style.display !== 'none';
    if (el instanceof HTMLImageElement) return this.applied.has(el);
    if (!(el instanceof HTMLCanvasElement)) return this.bgApplied.has(el);
    return false;
  }

  appliedUrl(el: Target): string | undefined {
    const ov = this.overlays.get(el);
    if (ov && ov.node.style.display !== 'none') return ov.url;
    if (el instanceof HTMLImageElement) return this.applied.get(el);
    if (!(el instanceof HTMLCanvasElement)) return this.bgApplied.get(el);
    return undefined;
  }

  /**
   * Chromium keeps the pixel density of the last srcset pick when an <img> goes back to a plain
   * `src` (a src-only pick never updates it), so the next page loaded into the same element would
   * report half its real size. Let the browser pick the src once as an explicit "1x" candidate.
   */
  private resetDensity(el: HTMLImageElement) {
    const src = el.getAttribute('src');
    if (!src || el.parentElement instanceof HTMLPictureElement) {
      el.removeAttribute('srcset');
      return;
    }
    const tmp = `${src.replace(/\s/g, '%20').replace(/,/g, '%2C')} 1x`;
    el.setAttribute('data-ml-tmp-srcset', tmp);
    el.setAttribute('srcset', tmp);
    setTimeout(() => {
      this.withSuppressed(el, () => {
        if (el.getAttribute('srcset') === tmp) el.removeAttribute('srcset');
        el.removeAttribute('data-ml-tmp-srcset');
      });
    }, 0);
  }

  /** Put the site's attributes back. `keepSrcset`: the site already set a new srcset itself. */
  private restoreAttrs(el: HTMLImageElement, keepSrcset = false) {
    const orig = el.getAttribute(ATTR_ORIG_SRCSET);
    if (orig === null) return;
    if (!keepSrcset) {
      if (orig === NONE) this.resetDensity(el);
      else el.setAttribute('srcset', orig);
    }
    const sizes = el.getAttribute('data-ml-orig-sizes');
    if (sizes === NONE || sizes === null) el.removeAttribute('sizes');
    else el.setAttribute('sizes', sizes);
    el.removeAttribute(ATTR_ORIG_SRCSET);
    el.removeAttribute('data-ml-orig-src');
    el.removeAttribute('data-ml-orig-sizes');
    el.removeAttribute('data-ml-orig-current');
    el.removeAttribute('data-ml-state');
    const pic = el.parentElement instanceof HTMLPictureElement ? el.parentElement : null;
    if (pic)
      for (const s of Array.from(pic.querySelectorAll('source'))) {
        const o = s.getAttribute(ATTR_ORIG_SRCSET);
        if (o !== null) {
          if (o) s.setAttribute('srcset', o);
          else s.removeAttribute('srcset');
          s.removeAttribute(ATTR_ORIG_SRCSET);
          const so = s.getAttribute('data-ml-orig-sizes');
          if (so === NONE || so === null) s.removeAttribute('sizes');
          else s.setAttribute('sizes', so);
          s.removeAttribute('data-ml-orig-sizes');
        }
      }
  }

  /** Show the original image again (keeps our output so it can be re-applied). */
  restore(el: Target) {
    this.restoreInPlace(el);
    const ov = this.overlays.get(el);
    if (ov) {
      ov.node.style.display = 'none';
      if (ov.node instanceof HTMLCanvasElement) {
        // free the backing store; redrawn when shown again
        ov.node.width = ov.node.height = 0;
        ov.drawnKey = undefined;
      }
      if (!(el instanceof HTMLImageElement) || !this.applied.has(el)) el.removeAttribute('data-ml-state');
    }
  }

  forget(el: Target) {
    this.restore(el);
    const ov = this.overlays.get(el);
    if (ov) {
      ov.node.remove();
      this.overlays.delete(el);
    }
    const b = this.badges.get(el);
    if (b) {
      b.node.remove();
      this.badges.delete(el);
    }
  }

  // ---------------------------------------------------------------- badges
  badge(el: Target, state: { text: string; tone: 'busy' | 'ok' | 'error' | 'idle'; progress?: number; onClick?: () => void } | null) {
    let b = this.badges.get(el);
    if (!state) {
      if (b) {
        b.node.remove();
        this.badges.delete(el);
      }
      return;
    }
    if (!b) {
      const node = document.createElement('div');
      node.setAttribute('data-mangalens-badge', '');
      Object.assign(node.style, {
        position: 'fixed',
        left: '0',
        top: '0',
        font: '600 11px/1.2 system-ui, -apple-system, Segoe UI, sans-serif',
        padding: '4px 8px',
        borderRadius: '999px',
        color: '#fff',
        background: 'rgba(17,24,28,.82)',
        boxShadow: '0 1px 4px rgba(0,0,0,.35)',
        pointerEvents: 'auto',
        cursor: 'default',
        whiteSpace: 'nowrap',
        backdropFilter: 'blur(4px)',
        transition: 'opacity .3s',
        letterSpacing: '.02em',
        userSelect: 'none',
      } as CSSStyleDeclaration);
      this.layer.appendChild(node);
      b = { el, node };
      this.badges.set(el, b);
    }
    const colors = { busy: '#22b8cf', ok: '#3ddc84', error: '#ff6b6b', idle: '#9aa5ab' };
    const pct = state.progress !== undefined && state.tone === 'busy' ? ` ${Math.round(state.progress * 100)}%` : '';
    // built with CSSOM (not innerHTML styles) so strict page CSPs don't strip it
    let dot = b.node.firstChild as HTMLSpanElement | null;
    let label = b.node.lastChild as HTMLSpanElement | null;
    if (!dot || dot === label) {
      b.node.textContent = '';
      dot = document.createElement('span');
      Object.assign(dot.style, { display: 'inline-block', width: '7px', height: '7px', borderRadius: '50%', marginRight: '6px', verticalAlign: '1px' } as CSSStyleDeclaration);
      label = document.createElement('span');
      b.node.append(dot, label);
    }
    dot.style.background = colors[state.tone];
    dot.style.animation = state.tone === 'busy' ? 'mlpulse 1s ease-in-out infinite' : '';
    label!.textContent = state.text + pct;
    b.node.onclick = state.onClick
      ? (e) => {
          e.preventDefault();
          e.stopPropagation();
          state.onClick?.();
        }
      : null;
    b.node.style.cursor = state.onClick ? 'pointer' : 'default';
    b.node.style.opacity = '1';
    this.ensureTick();
    this.schedule();
  }

  fadeBadge(el: Target, ms = 1800) {
    const b = this.badges.get(el);
    if (!b) return;
    setTimeout(() => {
      if (this.badges.get(el) === b) {
        b.node.style.opacity = '0';
        setTimeout(() => {
          if (this.badges.get(el) === b && b.node.style.opacity === '0') {
            b.node.remove();
            this.badges.delete(el);
          }
        }, 400);
      }
    }, ms);
  }

  // ---------------------------------------------------------------- positioning
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.position();
    });
  }

  /** Layout can shift without scrolling (images loading above, readers animating): poll lightly. */
  private ensureTick() {
    if (this.tick) return;
    this.tick = setInterval(() => {
      if (!this.overlays.size && !this.badges.size) {
        clearInterval(this.tick!);
        this.tick = null;
        return;
      }
      if (document.visibilityState === 'visible') this.schedule();
    }, 400);
  }

  /** Where the page image is drawn inside `el`, in viewport coordinates. */
  private drawnRect(ov: OverlayEntry): { x: number; y: number; w: number; h: number } | null {
    const el = ov.el;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const cs = getComputedStyle(el);
    const bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
    const br = parseFloat(cs.borderRightWidth) || 0, bb = parseFloat(cs.borderBottomWidth) || 0;
    if (el instanceof HTMLImageElement || el instanceof HTMLCanvasElement) {
      const pl = parseFloat(cs.paddingLeft) || 0, pt = parseFloat(cs.paddingTop) || 0;
      const pr = parseFloat(cs.paddingRight) || 0, pb = parseFloat(cs.paddingBottom) || 0;
      const box = { x: r.left + bl + pl, y: r.top + bt + pt, w: r.width - bl - br - pl - pr, h: r.height - bt - bb - pt - pb };
      const fit = cs.objectFit || 'fill';
      if (fit === 'fill' || !ov.natural.w) return box;
      const nw = ov.natural.w, nh = ov.natural.h;
      let s = 1;
      if (fit === 'contain') s = Math.min(box.w / nw, box.h / nh);
      else if (fit === 'cover') s = Math.max(box.w / nw, box.h / nh);
      else if (fit === 'scale-down') s = Math.min(1, Math.min(box.w / nw, box.h / nh));
      const w = nw * s, h = nh * s;
      const [px = '50%', py = '50%'] = (cs.objectPosition || '50% 50%').split(/\s+/);
      const pos = (tok: string, free: number) => (tok.endsWith('%') ? (parseFloat(tok) / 100) * free : tok.endsWith('px') ? parseFloat(tok) : free / 2);
      return { x: box.x + pos(px, box.w - w), y: box.y + pos(py, box.h - h), w, h };
    }
    const g = bgGeometry(el as HTMLElement, ov.natural);
    return { x: r.left + bl + g.x, y: r.top + bt + g.y, w: g.w, h: g.h };
  }

  /** Visible part of the viewport after clipping by scrolling / overflow-hidden ancestors. */
  private clipRect(el: Element): { l: number; t: number; r: number; b: number } {
    let l = 0, t = 0, r = window.innerWidth, b = window.innerHeight;
    let p = el.parentElement;
    for (let i = 0; p && i < 24 && p !== document.body && p !== document.documentElement; i++, p = p.parentElement) {
      let clips = this.overflowCache.get(p);
      if (clips === undefined) {
        const cs = getComputedStyle(p);
        clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
        this.overflowCache.set(p, clips);
      }
      if (!clips) continue;
      const pr = p.getBoundingClientRect();
      l = Math.max(l, pr.left);
      t = Math.max(t, pr.top);
      r = Math.min(r, pr.right);
      b = Math.min(b, pr.bottom);
    }
    return { l, t, r, b };
  }

  private position() {
    const vh = window.innerHeight, vw = window.innerWidth;
    for (const ov of this.overlays.values()) {
      if (ov.node.style.display === 'none') continue;
      if (!ov.el.isConnected) {
        ov.node.style.visibility = 'hidden';
        continue;
      }
      const d = this.drawnRect(ov);
      if (!d || d.y + d.h < -50 || d.y > vh + 50 || d.x + d.w < -50 || d.x > vw + 50) {
        ov.node.style.visibility = 'hidden';
        continue;
      }
      const c = this.clipRect(ov.el);
      const it = Math.max(0, c.t - d.y), il = Math.max(0, c.l - d.x);
      const ib = Math.max(0, d.y + d.h - c.b), ir = Math.max(0, d.x + d.w - c.r);
      if (it + ib >= d.h || il + ir >= d.w) {
        ov.node.style.visibility = 'hidden';
        continue;
      }
      ov.node.style.visibility = '';
      ov.node.style.width = `${d.w}px`;
      ov.node.style.height = `${d.h}px`;
      ov.node.style.transform = `translate(${d.x}px, ${d.y}px)`;
      ov.node.style.clipPath = it || il || ib || ir ? `inset(${it}px ${ir}px ${ib}px ${il}px)` : '';
      if (ov.node instanceof HTMLCanvasElement) this.drawCanvasOverlay(ov, d.w, d.h);
    }
    for (const b of this.badges.values()) {
      if (!b.el.isConnected) {
        b.node.style.display = 'none';
        continue;
      }
      const r = b.el.getBoundingClientRect();
      const visible = r.bottom > 24 && r.top < vh - 10 && r.right > 0 && r.left < vw;
      b.node.style.display = visible ? '' : 'none';
      if (!visible) continue;
      const top = Math.min(Math.max(r.top + 8, 8), r.bottom - 30);
      b.node.style.transform = `translate(${Math.max(4, r.left + 8)}px, ${top}px)`;
    }
  }

  /** Canvas overlays are drawn at screen resolution (not the full render) to keep memory low. */
  private drawCanvasOverlay(ov: OverlayEntry, cssW: number, cssH: number) {
    const canvas = ov.node as HTMLCanvasElement;
    if (!ov.blob || ov.drawing) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const ratio = ov.outW / Math.max(1, ov.natural.w);
    const tw = Math.max(1, Math.round(Math.min(cssW * dpr, ov.natural.w * ratio)));
    const th = Math.max(1, Math.round((tw / Math.max(1, cssW)) * cssH));
    // redraw only when the size changed noticeably or the output changed
    const key = `${ov.url}|${Math.round(tw / 32)}`;
    if (ov.drawnKey === key) return;
    ov.drawing = true;
    const blob = ov.blob;
    const url = ov.url;
    createImageBitmap(blob, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'high' })
      .catch(() => createImageBitmap(blob))
      .then((bmp) => {
        if (ov.url === url && this.overlays.get(ov.el) === ov && ov.node.style.display !== 'none') {
          canvas.width = tw;
          canvas.height = th;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(bmp, 0, 0, tw, th);
          }
          ov.drawnKey = key;
        }
        bmp.close?.();
      })
      .catch(() => {})
      .finally(() => {
        ov.drawing = false;
        if (ov.drawnKey !== key) this.schedule();
      });
  }

  destroy() {
    this.observer.disconnect();
    if (this.tick) clearInterval(this.tick);
    this.layer.remove();
  }
}

/** One-time keyframes for the badge pulse (constructable sheet: allowed under strict CSP). */
export function injectGlobalStyle() {
  const w = window as unknown as { __mlStyle?: boolean };
  if (w.__mlStyle) return;
  w.__mlStyle = true;
  const css = `@keyframes mlpulse{0%,100%{opacity:1}50%{opacity:.35}}`;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch {
    const st = document.createElement('style');
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }
}
