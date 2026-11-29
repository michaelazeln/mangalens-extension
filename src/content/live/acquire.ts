/**
 * Getting the pixels of a page image, whatever the site does: same-origin / CORS images are read
 * directly, others are fetched by the background (with the page as referer), and canvases or
 * locked-down readers fall back to a screen capture.
 */
import { base64ToBlob } from '../../shared/util';
import type { Platform } from '../platform/types';
import { parseBgUrl } from './bgimage';
import type { Target } from './display';

export interface Acquired {
  bitmap: ImageBitmap;
  blob: Blob | null;
  url: string;
  via: 'direct' | 'fetch' | 'bridge' | 'capture' | 'canvas';
}

export function sourceUrl(el: Target): string {
  if (el instanceof HTMLImageElement) {
    const orig = el.getAttribute('data-ml-orig-src');
    if (orig !== null) {
      // when our srcset is applied, currentSrc is our blob
      const set = el.getAttribute('data-ml-orig-current');
      if (set) return set;
      return new URL(orig || el.src, location.href).href;
    }
    return el.currentSrc || el.src;
  }
  if (el instanceof HTMLCanvasElement) return '';
  const applied = el.getAttribute('data-ml-bg-src');
  if (applied) return applied;
  return parseBgUrl(getComputedStyle(el).backgroundImage);
}

/**
 * What the site asked this element to show, read from attributes (no lag, unlike currentSrc), so a
 * reader that loads another page into the same element is noticed right away.
 */
export function sourceSig(el: Target): string {
  if (el instanceof HTMLImageElement) {
    if (el.hasAttribute('data-ml-orig-src')) return `i|${el.getAttribute('data-ml-orig-src')}|${el.getAttribute('data-ml-orig-srcset')}`;
    const ss = el.getAttribute('srcset');
    // our own momentary "src 1x" (see Display.resetDensity) is not a change by the site
    const srcset = ss === null || ss === el.getAttribute('data-ml-tmp-srcset') ? '\u0000none' : ss;
    let sig = `i|${el.getAttribute('src') || ''}|${srcset}`;
    const pic = el.parentElement instanceof HTMLPictureElement ? el.parentElement : null;
    if (pic) for (const s of Array.from(pic.querySelectorAll('source'))) sig += `|${s.getAttribute('data-ml-orig-srcset') ?? s.getAttribute('srcset') ?? ''}`;
    return sig;
  }
  if (el instanceof HTMLCanvasElement) return 'c';
  return `b|${sourceUrl(el)}`;
}

/** Cheap fingerprint of what a canvas shows right now ('' when it cannot be read). */
export function canvasSig(c: HTMLCanvasElement): string {
  try {
    if (!c.width || !c.height) return '';
    const t = document.createElement('canvas');
    t.width = t.height = 24;
    const ctx = t.getContext('2d', { willReadFrequently: true });
    if (!ctx) return '';
    ctx.drawImage(c, 0, 0, 24, 24);
    const d = ctx.getImageData(0, 0, 24, 24).data;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < d.length; i += 4) h = Math.imul(h ^ ((d[i] + 2 * d[i + 1] + d[i + 2]) >> 5), 16777619) >>> 0;
    return `${c.width}x${c.height}:${h.toString(36)}`;
  } catch {
    return '';
  }
}

/** A blank bitmap (e.g. a WebGL canvas read back without preserveDrawingBuffer). */
function isBlank(bmp: ImageBitmap): boolean {
  try {
    const t = document.createElement('canvas');
    t.width = t.height = 16;
    const ctx = t.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data;
    let min = 255, max = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i + 3] < 8 ? -1 : (d[i] + d[i + 1] + d[i + 2]) / 3;
      if (v < 0) continue;
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    return max < 0 || max - min < 3 || min > max;
  } catch {
    return false;
  }
}

function isSameOrigin(url: string) {
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin || u.protocol === 'blob:' || u.protocol === 'data:';
  } catch {
    return false;
  }
}

async function canReadImg(img: HTMLImageElement): Promise<boolean> {
  if (!img.complete || !img.naturalWidth) return false;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0, 1, 1);
    ctx.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

export async function captureElement(platform: Platform, el: Element): Promise<ImageBitmap> {
  const r = el.getBoundingClientRect();
  if (r.top < -2 || r.left < -2 || r.bottom > window.innerHeight + 2 || r.right > window.innerWidth + 2)
    throw new Error('The image must be fully visible on screen to capture it.');
  const layer = document.querySelector('[data-mangalens-layer]') as HTMLElement | null;
  const ui = document.querySelector('[data-mangalens-ui]') as HTMLElement | null;
  const prevL = layer?.style.visibility, prevU = ui?.style.visibility;
  if (layer) layer.style.visibility = 'hidden';
  if (ui) ui.style.visibility = 'hidden';
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  try {
    const dataUrl = await platform.bridge.call<string>('tab.capture', {});
    const blob = await (await fetch(dataUrl)).blob();
    const full = await createImageBitmap(blob);
    const dpr = full.width / window.innerWidth;
    return await createImageBitmap(full, Math.round(r.left * dpr), Math.round(r.top * dpr), Math.round(r.width * dpr), Math.round(r.height * dpr));
  } finally {
    if (layer) layer.style.visibility = prevL || '';
    if (ui) ui.style.visibility = prevU || '';
  }
}

export async function acquire(el: Target, platform: Platform, signal?: AbortSignal): Promise<Acquired> {
  const url = sourceUrl(el);
  if (el instanceof HTMLCanvasElement) {
    try {
      const blob = await new Promise<Blob | null>((res) => el.toBlob(res, 'image/png'));
      if (blob) {
        const bitmap = await createImageBitmap(blob);
        if (!platform.canCapture || !isBlank(bitmap)) return { bitmap, blob, url: '', via: 'canvas' };
        bitmap.close?.();
      }
    } catch {
      /* tainted */
    }
    if (!platform.canCapture) throw new Error('This reader draws pages on a protected canvas; it can only be translated by the browser extension (screen capture).');
    return { bitmap: await captureElement(platform, el), blob: null, url: '', via: 'capture' };
  }
  if (!url) throw new Error('No image source found');
  if (isSameOrigin(url)) {
    try {
      const res = await fetch(url, { signal });
      if (res.ok) {
        const blob = await res.blob();
        return { bitmap: await createImageBitmap(blob), blob, url, via: 'fetch' };
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
    }
  }
  if (el instanceof HTMLImageElement && el.getAttribute('data-ml-state') !== 'translated' && (await canReadImg(el))) {
    try {
      return { bitmap: await createImageBitmap(el), blob: null, url, via: 'direct' };
    } catch {
      /* fall through */
    }
  }
  try {
    const r = await platform.bridge.call<{ b64: string; mime: string }>('image.fetch', { url, referer: location.href }, signal);
    const blob = base64ToBlob(r.b64, r.mime);
    return { bitmap: await createImageBitmap(blob), blob, url, via: 'bridge' };
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    if (platform.canCapture) {
      try {
        return { bitmap: await captureElement(platform, el), blob: null, url, via: 'capture' };
      } catch {
        /* report the original error */
      }
    }
    throw new Error(`Could not load the image: ${(e as Error)?.message || e}`);
  }
}

/** Re-acquire an original we dropped from memory. */
export async function reacquire(url: string, platform: Platform): Promise<{ bitmap: ImageBitmap; blob: Blob | null }> {
  if (isSameOrigin(url)) {
    const res = await fetch(url);
    const blob = await res.blob();
    return { bitmap: await createImageBitmap(blob), blob };
  }
  const r = await platform.bridge.call<{ b64: string; mime: string }>('image.fetch', { url, referer: location.href });
  const blob = base64ToBlob(r.b64, r.mime);
  return { bitmap: await createImageBitmap(blob), blob };
}
