import type { Mask, RGBAImage } from '../../engine/img';
import type { Rect } from '../../shared/types';
import { arrayBufferToBase64, base64ToBlob } from '../../shared/util';

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function ctx2d(c: HTMLCanvasElement, opts?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D {
  const ctx = c.getContext('2d', opts);
  if (!ctx) throw new Error('2D canvas unavailable (out of memory?)');
  return ctx;
}

/**
 * False when a composed page came out empty, which is how browsers (iOS Safari above all) fail
 * when they run out of canvas memory. Such a render must never replace the page.
 */
export function hasPixels(c: HTMLCanvasElement): boolean {
  try {
    const t = makeCanvas(4, 4);
    const x = ctx2d(t, { willReadFrequently: true });
    x.drawImage(c, 0, 0, 4, 4);
    const d = x.getImageData(0, 0, 4, 4).data;
    t.width = t.height = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
    return false;
  } catch {
    return true; // cannot tell (e.g. a cross-origin canvas): don't block the render
  }
}

export function imageDataOf(src: CanvasImageSource, w: number, h: number, rect?: Rect): ImageData {
  const r = rect || { x: 0, y: 0, w, h };
  const c = makeCanvas(r.w, r.h);
  const ctx = ctx2d(c, { willReadFrequently: true });
  ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  const d = ctx.getImageData(0, 0, r.w, r.h);
  c.width = c.height = 0;
  return d;
}

export function rgbaToCanvas(img: RGBAImage | { w: number; h: number; data: Uint8ClampedArray }): HTMLCanvasElement {
  const c = makeCanvas(img.w, img.h);
  const ctx = ctx2d(c);
  const id = new ImageData(new Uint8ClampedArray(img.data.buffer as ArrayBuffer, img.data.byteOffset, img.w * img.h * 4), img.w, img.h);
  ctx.putImageData(id, 0, 0);
  return c;
}

export function canvasToRgba(c: HTMLCanvasElement): RGBAImage {
  const ctx = ctx2d(c, { willReadFrequently: true });
  const d = ctx.getImageData(0, 0, c.width, c.height);
  return { w: c.width, h: c.height, data: d.data };
}

export function canvasToBlob(c: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas encode failed'))), type, quality);
  });
}

export async function canvasToB64(c: HTMLCanvasElement, type = 'image/png', q?: number): Promise<{ b64: string; mime: string }> {
  const b = await canvasToBlob(c, type, q);
  return { b64: arrayBufferToBase64(await b.arrayBuffer()), mime: b.type || type };
}

export async function b64ToCanvas(b64: string, mime: string): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(base64ToBlob(b64, mime));
  const c = makeCanvas(bmp.width, bmp.height);
  ctx2d(c).drawImage(bmp, 0, 0);
  bmp.close?.();
  return c;
}

let webpOk: boolean | null = null;
export async function outputType(pref: string): Promise<{ type: string; q: number }> {
  if (pref === 'png') return { type: 'image/png', q: 1 };
  if (pref === 'jpeg') return { type: 'image/jpeg', q: 0.93 };
  if (webpOk === null) {
    try {
      const b = await canvasToBlob(makeCanvas(2, 2), 'image/webp', 0.9);
      webpOk = b.type === 'image/webp';
    } catch {
      webpOk = false;
    }
  }
  if (webpOk) return { type: 'image/webp', q: 0.93 };
  return { type: 'image/jpeg', q: 0.93 };
}

/** Phones and low-memory devices keep compressed renders instead of lossless ones. */
export function lowMemoryDevice(): boolean {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return isIOS() || /Android|Mobile/i.test(navigator.userAgent) || (typeof mem === 'number' && mem <= 4);
}

/**
 * Encoding for the picture shown on the site. Renders made while a page is still filling in use
 * JPEG (~30 ms for a 2x page, WebP takes ~300 ms); the final one is lossless PNG on desktops.
 */
export async function displayFormat(final: boolean, pref: string): Promise<{ type: string; q: number }> {
  if (!final) return { type: 'image/jpeg', q: 0.9 };
  if (pref === 'auto') return lowMemoryDevice() ? { type: 'image/jpeg', q: 0.95 } : { type: 'image/png', q: 1 };
  return outputType(pref);
}

export function maskToCanvasAlpha(m: Mask, color = '#ff3b30', alpha = 0.45): HTMLCanvasElement {
  const c = makeCanvas(m.w, m.h);
  const ctx = ctx2d(c);
  const id = ctx.createImageData(m.w, m.h);
  const [r, g, b] = [parseInt(color.slice(1, 3), 16), parseInt(color.slice(3, 5), 16), parseInt(color.slice(5, 7), 16)];
  for (let i = 0; i < m.data.length; i++) {
    if (!m.data[i]) continue;
    id.data[i * 4] = r;
    id.data[i * 4 + 1] = g;
    id.data[i * 4 + 2] = b;
    id.data[i * 4 + 3] = Math.round(alpha * 255);
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

export const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
