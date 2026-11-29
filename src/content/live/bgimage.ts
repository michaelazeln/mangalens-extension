/**
 * Helpers for readers that show pages as CSS background images.
 */

/** Split a CSS value on top-level commas (not inside parentheses or quotes). */
export function splitLayers(value: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) {
      out.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = value.slice(start).trim();
  if (last) out.push(last);
  return out;
}

const URL_RE = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]*))\s*\)/g;

function unescapeCss(s: string) {
  return s.replace(/\\(.)/g, '$1');
}

interface UrlHit {
  url: string;
  /** index of the layer it belongs to */
  layer: number;
  density: number;
}

function urlsIn(value: string): UrlHit[] {
  const hits: UrlHit[] = [];
  splitLayers(value).forEach((layer, li) => {
    const isSet = /^(-webkit-)?image-set\(/i.test(layer);
    if (isSet) {
      const inner = layer.slice(layer.indexOf('(') + 1, layer.lastIndexOf(')'));
      for (const cand of splitLayers(inner)) {
        URL_RE.lastIndex = 0;
        const m = URL_RE.exec(cand);
        let url = '';
        if (m) url = unescapeCss(m[1] ?? m[2] ?? m[3] ?? '');
        else {
          const q = /^\s*(["'])((?:\\.|(?!\1).)*)\1/.exec(cand);
          if (q) url = unescapeCss(q[2]);
        }
        if (!url) continue;
        const d = /\s([\d.]+)(x|dppx)\b/i.exec(cand);
        hits.push({ url, layer: li, density: d ? parseFloat(d[1]) || 1 : 1 });
      }
    } else {
      URL_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = URL_RE.exec(layer))) {
        const url = unescapeCss(m[1] ?? m[2] ?? m[3] ?? '');
        if (url) hits.push({ url, layer: li, density: 1 });
      }
    }
  });
  return hits;
}

/** The page image in a computed `background-image` value (highest density of the first image layer). */
export function parseBgUrl(value: string, base = location.href): string {
  if (!value || value === 'none') return '';
  const hits = urlsIn(value).filter((h) => !/^data:image\/svg/i.test(h.url));
  if (!hits.length) return '';
  const layer = hits[0].layer;
  const best = hits.filter((h) => h.layer === layer).sort((a, b) => b.density - a.density)[0];
  try {
    return new URL(best.url, base).href;
  } catch {
    return '';
  }
}

/**
 * Replace the layer that shows `srcUrl` with our rendered image, keeping other layers (gradients,
 * frames) intact. `density` keeps the intrinsic size identical to the original image.
 */
export function replaceBgLayer(value: string, srcUrl: string, ourUrl: string, density: number): string {
  const ours = `image-set(url("${ourUrl}") ${density.toFixed(4)}x)`;
  if (!value || value === 'none') return ours;
  const layers = splitLayers(value);
  const hits = urlsIn(value);
  let idx = -1;
  for (const h of hits) {
    let abs = h.url;
    try {
      abs = new URL(h.url, location.href).href;
    } catch {
      /* keep */
    }
    if (abs === srcUrl) {
      idx = h.layer;
      break;
    }
  }
  if (idx < 0) idx = hits.length ? hits[0].layer : 0;
  layers[idx] = ours;
  return layers.join(', ');
}

// ---------------------------------------------------------------- intrinsic sizes
const sizeCache = new Map<string, { w: number; h: number } | 'pending' | 'error'>();

/** Natural size of an image URL, or null while unknown (starts loading it; `onReady` fires once known). */
export function probeSize(url: string, onReady: () => void): { w: number; h: number } | null {
  const c = sizeCache.get(url);
  if (c && typeof c === 'object') return c;
  if (c === 'error') return null;
  if (c === 'pending') {
    waiters.get(url)?.add(onReady);
    return null;
  }
  sizeCache.set(url, 'pending');
  waiters.set(url, new Set([onReady]));
  const img = new Image();
  img.decoding = 'async';
  const done = (ok: boolean) => {
    sizeCache.set(url, ok && img.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : 'error');
    const ws = waiters.get(url);
    waiters.delete(url);
    ws?.forEach((f) => f());
  };
  img.onload = () => done(true);
  img.onerror = () => done(false);
  img.src = url;
  if (sizeCache.size > 2000) {
    for (const k of sizeCache.keys()) {
      sizeCache.delete(k);
      if (sizeCache.size < 1500) break;
    }
  }
  return null;
}
const waiters = new Map<string, Set<() => void>>();

export function knownSize(url: string): { w: number; h: number } | null {
  const c = sizeCache.get(url);
  return c && typeof c === 'object' ? c : null;
}

export function rememberSize(url: string, w: number, h: number) {
  if (url && w && h) sizeCache.set(url, { w, h });
}

// ---------------------------------------------------------------- geometry
function lengthOf(token: string, ref: number): number | null {
  if (!token || token === 'auto') return null;
  if (token.endsWith('%')) return (parseFloat(token) / 100) * ref;
  if (token.endsWith('px')) return parseFloat(token);
  const n = parseFloat(token);
  return Number.isFinite(n) ? n : null;
}

/**
 * Where the background image is drawn inside the element's box (CSS px, relative to the border box),
 * for the first layer. Approximate but good enough to tell page images from patterns and sprites.
 */
export function bgGeometry(el: HTMLElement, natural: { w: number; h: number }): { x: number; y: number; w: number; h: number; repeat: boolean; boxW: number; boxH: number } {
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const boxW = r.width, boxH = r.height;
  const first = (v: string) => splitLayers(v)[0] || '';
  const size = first(cs.backgroundSize).trim();
  let w = natural.w, h = natural.h;
  if (size === 'contain' || size === 'cover') {
    const s = size === 'contain' ? Math.min(boxW / natural.w, boxH / natural.h) : Math.max(boxW / natural.w, boxH / natural.h);
    w = natural.w * s;
    h = natural.h * s;
  } else if (size && size !== 'auto' && size !== 'auto auto') {
    const [a, b = 'auto'] = size.split(/\s+/);
    const lw = lengthOf(a, boxW), lh = lengthOf(b, boxH);
    if (lw !== null && lh !== null) {
      w = lw;
      h = lh;
    } else if (lw !== null) {
      w = lw;
      h = (lw / natural.w) * natural.h;
    } else if (lh !== null) {
      h = lh;
      w = (lh / natural.h) * natural.w;
    }
  }
  const px = first(cs.backgroundPositionX || '0%').trim();
  const py = first(cs.backgroundPositionY || '0%').trim();
  const pos = (tok: string, free: number) => {
    if (tok.endsWith('%')) return (parseFloat(tok) / 100) * free;
    if (tok.endsWith('px')) return parseFloat(tok);
    if (tok === 'center') return free / 2;
    if (tok === 'right' || tok === 'bottom') return free;
    const calc = /calc\(\s*([\d.]+)%\s*([+-])\s*([\d.]+)px\s*\)/.exec(tok);
    if (calc) return (parseFloat(calc[1]) / 100) * free + (calc[2] === '-' ? -1 : 1) * parseFloat(calc[3]);
    return 0;
  };
  const rep = first(cs.backgroundRepeat).trim();
  const parts = rep.split(/\s+/);
  let rx = parts[0] || 'repeat', ry = parts[1] || parts[0] || 'repeat';
  if (rep === 'repeat-x') (rx = 'repeat'), (ry = 'no-repeat');
  else if (rep === 'repeat-y') (rx = 'no-repeat'), (ry = 'repeat');
  // a tile smaller than the box that repeats is a pattern, not a page
  const repeat = (rx !== 'no-repeat' && w < boxW * 0.9) || (ry !== 'no-repeat' && h < boxH * 0.9);
  return { x: pos(px, boxW - w), y: pos(py, boxH - h), w, h, repeat, boxW, boxH };
}

/** Share of the drawn background image that is inside the element (0..1). */
export function visibleFraction(g: { x: number; y: number; w: number; h: number; boxW: number; boxH: number }): number {
  const ix = Math.max(0, Math.min(g.x + g.w, g.boxW) - Math.max(g.x, 0));
  const iy = Math.max(0, Math.min(g.y + g.h, g.boxH) - Math.max(g.y, 0));
  return g.w > 0 && g.h > 0 ? (ix * iy) / (g.w * g.h) : 0;
}
