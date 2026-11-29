/**
 * Draws typeset text objects onto a 2D canvas: strokes, double outlines, boxes, shadow/glow,
 * rotation, skew, arcs and vertical stacking.
 */
import { FALLBACK_STACK, fontById, type CustomFontMeta } from '../shared/fonts';
import type { TextObj, TextStyle } from '../shared/types';
import { layoutSfx, layoutText, type FontMetrics100, type LayoutResult, type Measurer, type SfxLayout } from './layout';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface ResolvedFont {
  family: string;
  weight: number;
  italic: boolean;
  key: string;
  css(size: number): string;
}

export function resolveFont(style: Pick<TextStyle, 'font' | 'bold' | 'italic'>, custom: CustomFontMeta[] = []): ResolvedFont {
  const def = fontById(style.font, custom);
  const weight = style.bold ? def.boldWeight : def.baseWeight;
  const italic = !!style.italic;
  const fam = def.stack || `"${def.family}"`;
  return {
    family: def.family,
    weight,
    italic,
    key: `${def.family}|${weight}|${italic ? 'i' : 'n'}`,
    css: (size: number) => `${italic ? 'italic ' : ''}${weight} ${Math.max(0.5, size).toFixed(2)}px ${fam}, ${FALLBACK_STACK}`,
  };
}

let measureCtx: Ctx2D | null = null;
function getMeasureCtx(): Ctx2D {
  if (measureCtx) return measureCtx;
  // a document canvas shares document.fonts (FontFace registrations) on every browser
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas').getContext('2d');
    if (c) return (measureCtx = c);
  }
  const c = new OffscreenCanvas(8, 8).getContext('2d');
  if (!c) throw new Error('2D canvas unavailable');
  return (measureCtx = c);
}

const widthCache = new Map<string, number>();
const metricCache = new Map<string, FontMetrics100>();

export function measurerFor(font: ResolvedFont): Measurer {
  const ctx = getMeasureCtx();
  const css100 = font.css(100);
  return {
    width(text: string) {
      const k = css100 + '\u0000' + text;
      let v = widthCache.get(k);
      if (v === undefined) {
        ctx.font = css100;
        if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D).letterSpacing = '0px';
        v = ctx.measureText(text).width;
        if (widthCache.size > 20000) widthCache.clear();
        widthCache.set(k, v);
      }
      return v;
    },
    metrics() {
      let m = metricCache.get(css100);
      if (!m) {
        ctx.font = css100;
        const H = ctx.measureText('HXEB');
        const x = ctx.measureText('xzvo');
        const g = ctx.measureText('gjpqy');
        const any = ctx.measureText('Hg') as TextMetrics;
        m = {
          ascent: any.fontBoundingBoxAscent || H.actualBoundingBoxAscent * 1.25 || 80,
          descent: g.actualBoundingBoxDescent || any.fontBoundingBoxDescent || 22,
          capHeight: H.actualBoundingBoxAscent || 70,
          xHeight: x.actualBoundingBoxAscent || 50,
        };
        metricCache.set(css100, m);
      }
      return m;
    },
  };
}

export function clearMeasureCaches() {
  widthCache.clear();
  metricCache.clear();
}

export function displayText(t: TextObj, lang = 'en'): string {
  const s = t.text || '';
  if (t.style.caps === 'upper') {
    try {
      return s.toLocaleUpperCase(lang);
    } catch {
      return s.toUpperCase();
    }
  }
  if (t.style.caps === 'lower') return s.toLocaleLowerCase(lang);
  return s;
}

export type TextLayout =
  | { kind: 'flow'; font: ResolvedFont; res: LayoutResult; text: string }
  | { kind: 'sfx'; font: ResolvedFont; res: SfxLayout; text: string }
  | { kind: 'vertical'; font: ResolvedFont; res: VerticalLayout; text: string };

export interface VerticalLayout {
  size: number;
  columns: { chars: string[]; x: number; y0: number }[];
  advance: number;
}

const layoutCache = new Map<string, TextLayout>();

function layoutKey(t: TextObj, text: string, extra: string) {
  const st = t.style;
  return [
    text,
    t.w.toFixed(1),
    t.h.toFixed(1),
    t.kind,
    t.autoFit ? 'a' : 'f',
    st.font,
    st.bold ? 1 : 0,
    st.italic ? 1 : 0,
    st.size.toFixed(2),
    st.lineSpacing,
    st.letterSpacing,
    st.align,
    st.vertical ? 'v' : 'h',
    st.rotation,
    t.shape ? t.shape.left.length + ':' + t.shape.left[0] + ':' + t.shape.right[t.shape.right.length >> 1] : 'r',
    extra,
  ].join('|');
}

export interface LayoutContext {
  custom?: CustomFontMeta[];
  lang?: string;
  breakAnywhere?: boolean;
  hyphenate?: boolean;
}

export function computeLayout(t: TextObj, lc: LayoutContext = {}): TextLayout {
  const text = displayText(t, lc.lang);
  const key = layoutKey(t, text, (lc.breakAnywhere ? 'b' : '') + (lc.hyphenate === false ? 'nh' : ''));
  const cached = layoutCache.get(key);
  if (cached) return cached;
  const font = resolveFont(t.style, lc.custom);
  const m = measurerFor(font);
  const ls = t.style.letterSpacing / 100;
  let out: TextLayout;
  if (t.kind === 'sfx' && !t.shape) {
    const res = layoutSfx(text, m, Math.max(4, t.w), Math.max(4, t.h), 0, ls, 0.92 + t.style.lineSpacing / 100, t.style.vertical);
    if (!t.autoFit) {
      // scale to the requested size, keep proportions
      const k = t.style.size / Math.max(1, res.size);
      res.size = t.style.size;
      res.blockW *= k;
      res.blockH *= k;
      res.lines = res.lines.map((l) => ({ ...l, width: l.width * k }));
    }
    out = { kind: 'sfx', font, res, text };
  } else if (t.style.vertical) {
    out = { kind: 'vertical', font, res: layoutVertical(text, m, t, ls), text };
  } else {
    const lh = 1.08 + t.style.lineSpacing / 100;
    const inset = Math.max(1, Math.min(t.w, t.h) * (t.shape ? 0.075 : 0.04));
    const res = layoutText({
      text,
      measurer: m,
      area: { w: t.w, h: t.h, profile: t.shape || null },
      minSize: Math.max(4, Math.min(t.style.size * 0.3, 9)),
      maxSize: Math.max(5, t.style.size),
      lineHeight: lh,
      letterSpacing: ls,
      align: t.style.align,
      inset,
      hyphenate: lc.hyphenate !== false && !lc.breakAnywhere,
      breakAnywhere: lc.breakAnywhere,
      fixedSize: t.autoFit ? undefined : t.style.size,
    });
    out = { kind: 'flow', font, res, text };
  }
  if (layoutCache.size > 4000) layoutCache.clear();
  layoutCache.set(key, out);
  return out;
}

function layoutVertical(text: string, m: Measurer, t: TextObj, ls: number): VerticalLayout {
  const met = m.metrics();
  const words = text.split(/\s+/).filter(Boolean);
  const fit = (size: number) => {
    const k = size / 100;
    const adv = met.capHeight * k * (1.22 + ls);
    const colW = size * 1.05;
    const perCol = Math.max(1, Math.floor((t.h * 0.92) / adv));
    const cols: string[][] = [];
    for (const w of words) {
      const chars = [...w];
      for (let i = 0; i < chars.length; i += perCol) cols.push(chars.slice(i, i + perCol));
    }
    return { ok: cols.length * colW <= t.w * 0.95, cols, adv, colW };
  };
  let size = t.style.size;
  if (t.autoFit) {
    let lo = 4, hi = t.style.size;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (fit(mid).ok) lo = mid;
      else hi = mid;
    }
    size = lo;
  }
  const f = fit(size);
  const totalW = f.cols.length * f.colW;
  // columns right-to-left, centred
  const x0 = t.w / 2 + totalW / 2 - f.colW / 2;
  const columns = f.cols.map((chars, i) => {
    const h = chars.length * f.adv;
    return { chars, x: x0 - i * f.colW, y0: t.h / 2 - h / 2 + met.capHeight * (size / 100) };
  });
  return { size, columns, advance: f.adv };
}

export interface DrawOptions {
  scale: number;
  layout?: TextLayout;
  lc?: LayoutContext;
}

/** Draw a text object in natural-pixel coordinates scaled by `opts.scale`. */
export function drawTextObj(ctx: Ctx2D, t: TextObj, opts: DrawOptions): TextLayout {
  const lay = opts.layout || computeLayout(t, opts.lc);
  if (t.hidden) return lay;
  const st = t.style;
  const s = opts.scale;
  ctx.save();
  ctx.setTransform(s, 0, 0, s, 0, 0);
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
  ctx.translate(cx, cy);
  if (st.rotation) ctx.rotate((st.rotation * Math.PI) / 180);
  if (st.skew) ctx.transform(1, 0, Math.tan((-st.skew * Math.PI) / 180), 1, 0, 0);
  ctx.translate(-t.w / 2, -t.h / 2);
  ctx.globalAlpha = Math.max(0, Math.min(1, st.opacity));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  const glyphs = collectGlyphRuns(lay, t);
  const size = glyphs.size;
  ctx.font = lay.font.css(size);
  const lsPx = (st.letterSpacing / 100) * size;
  const nativeLs = 'letterSpacing' in (ctx as object);
  if (nativeLs) (ctx as CanvasRenderingContext2D).letterSpacing = `${lsPx}px`;

  // background box
  if (st.boxMode !== 'none' && glyphs.bounds) {
    const b = glyphs.bounds;
    const pad = st.boxPadding + size * 0.18;
    const x = b.x - pad, y = b.y - pad, w = b.w + pad * 2, h = b.h + pad * 2;
    const rad = (Math.min(w, h) / 2) * (st.boxRadius / 50);
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, rad);
    if (st.boxMode === 'fill') {
      ctx.fillStyle = st.boxColor;
      ctx.fill();
    } else {
      ctx.strokeStyle = st.boxColor;
      ctx.lineWidth = Math.max(1, size * 0.07);
      ctx.stroke();
    }
  }

  const runs = glyphs.runs;
  const drawRun = (mode: 'stroke' | 'fill', r: GlyphRun) => {
    if (r.rot) {
      ctx.save();
      ctx.translate(r.x, r.y);
      ctx.rotate(r.rot);
      if (mode === 'stroke') ctx.strokeText(r.text, r.ax ?? 0, 0);
      else ctx.fillText(r.text, r.ax ?? 0, 0);
      ctx.restore();
      return;
    }
    if (!nativeLs && lsPx && [...r.text].length > 1) {
      let x = r.x;
      for (const ch of r.text) {
        if (mode === 'stroke') ctx.strokeText(ch, x, r.y);
        else ctx.fillText(ch, x, r.y);
        x += ctx.measureText(ch).width + lsPx;
      }
      return;
    }
    if (mode === 'stroke') ctx.strokeText(r.text, r.x, r.y);
    else ctx.fillText(r.text, r.x, r.y);
  };

  // glow
  if (st.glowSize > 0) {
    ctx.save();
    ctx.shadowColor = st.glowColor;
    ctx.shadowBlur = st.glowSize * s;
    ctx.strokeStyle = st.glowColor;
    ctx.lineWidth = Math.max(1, st.strokeWidth * 2 + st.outerStrokeWidth * 2 + st.glowSize * 0.5);
    for (const r of runs) drawRun('stroke', r);
    ctx.restore();
  }
  // outer stroke
  if (st.outerStrokeWidth > 0) {
    ctx.save();
    if (st.shadowBlur > 0 || st.shadowX || st.shadowY) applyShadow(ctx, st, s);
    ctx.strokeStyle = st.outerStrokeColor;
    ctx.lineWidth = (st.strokeWidth + st.outerStrokeWidth) * 2;
    for (const r of runs) drawRun('stroke', r);
    ctx.restore();
  }
  // main stroke
  if (st.strokeWidth > 0) {
    ctx.save();
    if (!st.outerStrokeWidth && (st.shadowBlur > 0 || st.shadowX || st.shadowY)) applyShadow(ctx, st, s);
    ctx.strokeStyle = st.strokeColor;
    ctx.lineWidth = st.strokeWidth * 2;
    for (const r of runs) drawRun('stroke', r);
    ctx.restore();
  }
  // fill
  ctx.save();
  if (!st.strokeWidth && !st.outerStrokeWidth && (st.shadowBlur > 0 || st.shadowX || st.shadowY)) applyShadow(ctx, st, s);
  ctx.fillStyle = st.color;
  for (const r of runs) drawRun('fill', r);
  ctx.restore();
  ctx.restore();
  return lay;
}

function applyShadow(ctx: Ctx2D, st: TextStyle, s: number) {
  ctx.shadowColor = st.shadowColor;
  ctx.shadowBlur = st.shadowBlur * s;
  ctx.shadowOffsetX = st.shadowX * s;
  ctx.shadowOffsetY = st.shadowY * s;
}

interface GlyphRun {
  text: string;
  x: number;
  y: number;
  rot?: number;
  /** x offset applied after rotation (for centring single glyphs) */
  ax?: number;
}

/** Positions of everything to draw, relative to the object box (pre-rotation). */
export function collectGlyphRuns(lay: TextLayout, t: TextObj): { runs: GlyphRun[]; size: number; bounds: { x: number; y: number; w: number; h: number } | null } {
  const st = t.style;
  const met = measurerFor(lay.font).metrics();
  if (lay.kind === 'flow') {
    const r = lay.res;
    const k = r.size / 100;
    let runs: GlyphRun[] = r.lines.map((l) => ({ text: l.text, x: l.x, y: l.y }));
    if (st.arc && runs.length) runs = arcRuns(runs, lay, t, r.size);
    const bounds = r.lines.length ? { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top + met.descent * k * 0.2 } : null;
    return { runs, size: r.size, bounds };
  }
  if (lay.kind === 'sfx') {
    const r = lay.res;
    const k = r.size / 100;
    const runs: GlyphRun[] = [];
    if (r.mode === 'stacked') {
      const adv = met.capHeight * k * 1.18;
      let y = t.h / 2 - r.blockH / 2 + met.capHeight * k;
      for (const l of r.lines) {
        runs.push({ text: l.text, x: t.w / 2 - l.width / 2, y });
        y += adv;
      }
    } else {
      const lh = r.size * (0.92 + st.lineSpacing / 100);
      let y = t.h / 2 - r.blockH / 2 + met.capHeight * k;
      for (const l of r.lines) {
        const x = st.align === 'left' ? t.w / 2 - r.blockW / 2 : st.align === 'right' ? t.w / 2 + r.blockW / 2 - l.width : t.w / 2 - l.width / 2;
        runs.push({ text: l.text, x, y });
        y += lh;
      }
    }
    let out = runs;
    if (st.arc && r.mode === 'horizontal') out = arcRuns(runs, lay, t, r.size);
    return { runs: out, size: r.size, bounds: { x: t.w / 2 - r.blockW / 2, y: t.h / 2 - r.blockH / 2, w: r.blockW, h: r.blockH } };
  }
  const r = lay.res;
  const runs: GlyphRun[] = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const m = measurerFor(lay.font);
  const k = r.size / 100;
  for (const col of r.columns) {
    col.chars.forEach((ch, i) => {
      const w = m.width(ch) * k;
      const x = col.x - w / 2;
      const y = col.y0 + i * r.advance;
      runs.push({ text: ch, x, y });
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + w);
      minY = Math.min(minY, y - met.capHeight * k);
      maxY = Math.max(maxY, y);
    });
  }
  return { runs, size: r.size, bounds: runs.length ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null };
}

/** Re-flow runs along a circular arc (st.arc in -100..100). */
function arcRuns(runs: GlyphRun[], lay: TextLayout, t: TextObj, size: number): GlyphRun[] {
  const m = measurerFor(lay.font);
  const k = size / 100;
  const bend = t.style.arc / 100; // + bends upward (smile ends up)
  const out: GlyphRun[] = [];
  const ls = (t.style.letterSpacing / 100) * size;
  for (const r of runs) {
    const chars = [...r.text];
    const widths = chars.map((c) => m.width(c) * k + ls);
    const total = widths.reduce((a, v) => a + v, 0);
    if (!total) continue;
    const span = bend * Math.PI * 0.9; // radians covered by the line
    const R = total / Math.max(1e-3, Math.abs(span));
    const cxl = r.x + total / 2;
    const cyl = bend > 0 ? r.y - R : r.y + R;
    let acc = 0;
    chars.forEach((c, i) => {
      const mid = acc + widths[i] / 2;
      const theta = ((mid - total / 2) / total) * span;
      const x = bend > 0 ? cxl + R * Math.sin(theta) : cxl + R * Math.sin(theta);
      const y = bend > 0 ? cyl + R * Math.cos(theta) : cyl - R * Math.cos(theta);
      out.push({ text: c, x, y, rot: bend > 0 ? -theta : theta, ax: -(widths[i] - ls) / 2 });
      acc += widths[i];
    });
  }
  return out;
}

function roundRectPath(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** Axis-aligned bounds of the rotated object box (for hit testing / dirty rects). */
export function objectCorners(t: { x: number; y: number; w: number; h: number; style?: { rotation: number } }): { x: number; y: number }[] {
  const rot = ((t.style?.rotation || 0) * Math.PI) / 180;
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
  const c = Math.cos(rot), s = Math.sin(rot);
  return [
    [-t.w / 2, -t.h / 2],
    [t.w / 2, -t.h / 2],
    [t.w / 2, t.h / 2],
    [-t.w / 2, t.h / 2],
  ].map(([dx, dy]) => ({ x: cx + dx * c - dy * s, y: cy + dx * s + dy * c }));
}

/** Point-in-rotated-box test. */
export function hitTest(t: { x: number; y: number; w: number; h: number; style?: { rotation: number } }, px: number, py: number, pad = 0): boolean {
  const rot = ((t.style?.rotation || 0) * Math.PI) / 180;
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
  const dx = px - cx, dy = py - cy;
  const c = Math.cos(-rot), s = Math.sin(-rot);
  const lx = dx * c - dy * s, ly = dx * s + dy * c;
  return Math.abs(lx) <= t.w / 2 + pad && Math.abs(ly) <= t.h / 2 + pad;
}
