/**
 * Shape-aware text fitting for speech bubbles.
 *
 * Finds the largest font size at which the text fits the bubble interior (or a rect), choosing
 * the number of lines and the line breaks so that line lengths follow the bubble's outline
 * (short lines at the top and bottom of an oval, long ones in the middle).
 */
import type { ShapeProfile } from '../shared/types';
import { hyphenatePieces } from './hyphen';

export interface FontMetrics100 {
  /** all at font size 100 */
  ascent: number;
  descent: number;
  capHeight: number;
  xHeight: number;
}

export interface Measurer {
  /** advance width of `text` at font size 100 (letter spacing excluded) */
  width(text: string): number;
  metrics(): FontMetrics100;
}

export interface LayoutArea {
  w: number;
  h: number;
  profile?: ShapeProfile | null;
}

export interface LayoutOptions {
  text: string;
  measurer: Measurer;
  area: LayoutArea;
  minSize: number;
  maxSize: number;
  /** line pitch as a multiple of the font size */
  lineHeight: number;
  /** extra tracking in em */
  letterSpacing: number;
  align: 'left' | 'center' | 'right';
  /** padding inside the area (px) */
  inset: number;
  hyphenate: boolean;
  /** break between any characters (CJK targets) */
  breakAnywhere?: boolean;
  /** fixed size (no auto-fit) */
  fixedSize?: number;
}

export interface LayoutLine {
  text: string;
  /** left x of the line (relative to the area) */
  x: number;
  /** baseline y (relative to the area) */
  y: number;
  width: number;
}

export interface LayoutResult {
  size: number;
  lines: LayoutLine[];
  lineHeight: number;
  /** visual block bounds (relative to area) */
  top: number;
  bottom: number;
  left: number;
  right: number;
  overflow: boolean;
  glyphTop: number;
}

type Join = 'space' | 'none' | 'hyphen' | 'forced';
interface Token {
  text: string;
  w: number; // width at 100 incl. letter spacing
  join: Join;
}

const HYPHEN = '-';

function tokenize(text: string, m: Measurer, ls: number, hyphenate: boolean, breakAnywhere: boolean): Token[] {
  const tokens: Token[] = [];
  const paragraphs = text.replace(/\r/g, '').split('\n');
  const tw = (s: string) => m.width(s) + ls * 100 * Math.max(0, [...s].length - 1);
  paragraphs.forEach((para, pi) => {
    const isLastPara = pi === paragraphs.length - 1;
    if (breakAnywhere) {
      const chars = [...para.trim()];
      chars.forEach((c, ci) => {
        if (c === ' ') return;
        tokens.push({ text: c, w: tw(c), join: ci === chars.length - 1 ? (isLastPara ? 'space' : 'forced') : 'none' });
      });
      return;
    }
    const words = para.split(/\s+/).filter(Boolean);
    words.forEach((word, wi) => {
      const lastWord = wi === words.length - 1;
      const endJoin: Join = lastWord ? (isLastPara ? 'space' : 'forced') : 'space';
      // allow breaks after hyphens / dashes / slashes that are already in the word
      const parts = word.split(/(?<=[-–—/])(?=\p{L})/u);
      parts.forEach((p, idx) => {
        const lastPart = idx === parts.length - 1;
        if (hyphenate && [...p].length >= 7 && !/['’\d]/.test(p)) {
          const pieces = hyphenatePieces(p);
          pieces.forEach((pc, k) => {
            const lastPiece = k === pieces.length - 1;
            tokens.push({ text: pc, w: tw(pc), join: lastPiece ? (lastPart ? endJoin : 'none') : 'hyphen' });
          });
        } else {
          tokens.push({ text: p, w: tw(p), join: lastPart ? endJoin : 'none' });
        }
      });
    });
    if (!words.length && !isLastPara) tokens.push({ text: '', w: 0, join: 'forced' });
  });
  return tokens;
}

interface LineSpan {
  avail: number;
  center: number;
  left: number;
  right: number;
}

/** Available horizontal span for the band [y0, y1] (relative to the area). */
function spanFor(area: LayoutArea, y0: number, y1: number, inset: number): LineSpan {
  if (!area.profile) {
    const left = inset, right = area.w - inset;
    return { avail: right - left, center: (left + right) / 2, left, right };
  }
  const p = area.profile;
  let L = -Infinity, R = Infinity;
  const i0 = Math.max(0, Math.floor((y0 - inset * 0.5) / p.step));
  const i1 = Math.min(p.left.length - 1, Math.ceil((y1 + inset * 0.5) / p.step));
  if (i0 > i1 || y0 < 0 || y1 > area.h) return { avail: -1, center: area.w / 2, left: 0, right: 0 };
  for (let i = i0; i <= i1; i++) {
    if (p.left[i] < 0) return { avail: -1, center: area.w / 2, left: 0, right: 0 };
    if (p.left[i] > L) L = p.left[i];
    if (p.right[i] < R) R = p.right[i];
  }
  // horizontal inset grows slightly where the outline is steep (top/bottom of ovals)
  const left = L + inset, right = R - inset;
  return { avail: right - left, center: (left + right) / 2, left, right };
}

/** Width-weighted vertical centroid of the profile (optical centre of the bubble). */
function opticalCenterY(area: LayoutArea): number {
  if (!area.profile) return area.h / 2;
  const p = area.profile;
  let sw = 0, sy = 0;
  for (let i = 0; i < p.left.length; i++) {
    if (p.left[i] < 0) continue;
    const w = Math.max(0, p.right[i] - p.left[i]);
    // weight by width^2 so tails and thin tips barely matter
    const wt = w * w;
    sw += wt;
    sy += wt * (i * p.step);
  }
  return sw > 0 ? sy / sw : area.h / 2;
}

/** Balanced line breaking into exactly `n` lines with per-line widths (DP). */
function breakLines(tokens: Token[], widths: number[], size: number, spaceW: number, hyphenW: number): number[][] | null {
  const n = widths.length;
  const m = tokens.length;
  if (m === 0) return widths.map(() => []);
  if (m < n) return null;
  const scale = size / 100;
  // prefix sums
  const pre = new Float64Array(m + 1);
  for (let i = 0; i < m; i++) pre[i + 1] = pre[i] + tokens[i].w * scale;
  const spacePre = new Float64Array(m + 1);
  for (let i = 0; i < m; i++) spacePre[i + 1] = spacePre[i] + (tokens[i].join === 'space' ? spaceW * scale : 0);
  const lineWidth = (a: number, b: number) => {
    // tokens a..b-1 ; spaces between them only
    let w = pre[b] - pre[a] + (spacePre[b - 1] - spacePre[a]);
    if (tokens[b - 1].join === 'hyphen') w += hyphenW * scale;
    return w;
  };
  const INF = 1e18;
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  const back = Array.from({ length: n + 1 }, () => new Int32Array(m + 1).fill(-1));
  cost[0][0] = 0;
  for (let k = 0; k < n; k++) {
    const W = widths[k];
    for (let a = 0; a < m; a++) {
      if (cost[k][a] >= INF) continue;
      // a line cannot start right after a token that forbids... (all joins allow breaks)
      for (let b = a + 1; b <= m; b++) {
        // forced break inside the line?
        if (b - 1 > a && tokens[b - 2].join === 'forced') break;
        const lw = lineWidth(a, b);
        if (lw > W + 0.01) break;
        // remaining tokens must fit in remaining lines (at least one token per line)
        if (m - b < n - k - 1) break;
        if (k === n - 1 && b !== m) continue;
        // if the token before b is forced, the line must end at b
        const slack = (W - lw) / Math.max(1, W);
        let c = slack * slack;
        if (k === n - 1) c *= 0.6; // the last line may be shorter
        if (tokens[b - 1].join === 'hyphen') c += 0.45;
        if (b - a === 1 && m > n && tokens[a].w * scale < W * 0.35) c += 0.25; // lonely short word
        const total = cost[k][a] + c;
        if (total < cost[k + 1][b]) {
          cost[k + 1][b] = total;
          back[k + 1][b] = a;
        }
        if (tokens[b - 1].join === 'forced') break;
      }
    }
  }
  if (cost[n][m] >= INF) return null;
  const lines: number[][] = [];
  let b = m;
  for (let k = n; k > 0; k--) {
    const a = back[k][b];
    if (a < 0) return null;
    lines.unshift([a, b]);
    b = a;
  }
  return lines;
}

function lineText(tokens: Token[], a: number, b: number): string {
  let s = '';
  for (let i = a; i < b; i++) {
    s += tokens[i].text;
    if (i < b - 1) s += tokens[i].join === 'space' ? ' ' : '';
  }
  if (tokens[b - 1]?.join === 'hyphen') s += HYPHEN;
  return s;
}

interface Attempt {
  ok: boolean;
  result?: LayoutResult;
}

function tryLayout(o: LayoutOptions, tokens: Token[], size: number, allowOverflow: boolean): Attempt {
  const met = o.measurer.metrics();
  const s = size / 100;
  const lh = size * o.lineHeight;
  const hasDesc = /[gjpqy,;]/.test(o.text);
  const glyphH = met.capHeight * s + (hasDesc ? met.descent * s * 0.55 : 0);
  const spaceW = o.measurer.width(' ') + o.letterSpacing * 100;
  const hyphenW = o.measurer.width(HYPHEN) + o.letterSpacing * 100;
  const area = o.area;
  const inset = o.inset;
  const cy = opticalCenterY(area);
  const totalW = tokens.reduce((a, t) => a + t.w * s, 0) + tokens.length * spaceW * s * 0.9;
  const maxAvail = spanFor(area, Math.max(0, cy - glyphH / 2), Math.min(area.h, cy + glyphH / 2), inset).avail;
  if (maxAvail <= 0 && !allowOverflow) return { ok: false };
  const forced = tokens.filter((t) => t.join === 'forced').length;
  const minLines = Math.max(1 + forced, Math.ceil(totalW / Math.max(1, maxAvail)));
  const maxLines = Math.max(1, Math.floor((area.h - 2 * inset - glyphH) / lh) + 1);
  for (let n = minLines; n <= Math.max(minLines, maxLines); n++) {
    const blockH = (n - 1) * lh + glyphH;
    let top = cy - blockH / 2;
    // keep the block inside the area
    if (top < inset) top = inset;
    if (top + blockH > area.h - inset) top = area.h - inset - blockH;
    if (top < inset - 0.5 && !allowOverflow) return { ok: false };
    const spans: LineSpan[] = [];
    let bad = false;
    for (let i = 0; i < n; i++) {
      const gTop = top + i * lh;
      const sp = spanFor(area, gTop, gTop + glyphH, inset);
      if (sp.avail <= size * 0.6 && !allowOverflow) {
        bad = true;
        break;
      }
      spans.push(sp.avail <= 0 ? { avail: area.w - 2 * inset, center: area.w / 2, left: inset, right: area.w - inset } : sp);
    }
    if (bad) continue;
    const widths = spans.map((sp) => sp.avail);
    let br = breakLines(tokens, widths, size, spaceW, hyphenW);
    if (!br && allowOverflow) br = breakLines(tokens, widths.map((w) => w * 50), size, spaceW, hyphenW);
    if (!br) continue;
    const lines: LayoutLine[] = br.map(([a, b], i) => {
      const text = lineText(tokens, a, b);
      const w = o.measurer.width(text) * s + o.letterSpacing * size * Math.max(0, [...text].length - 1);
      const sp = spans[i];
      const x = o.align === 'left' ? sp.left : o.align === 'right' ? sp.right - w : sp.center - w / 2;
      const baseline = top + i * lh + met.capHeight * s;
      return { text, x, y: baseline, width: w };
    });
    const left = Math.min(...lines.map((l) => l.x));
    const right = Math.max(...lines.map((l) => l.x + l.width));
    const overflow = lines.some((l, i) => l.width > spans[i].avail + 0.5) || top < 0 || top + blockH > area.h;
    return {
      ok: true,
      result: {
        size,
        lines,
        lineHeight: lh,
        top,
        bottom: top + blockH,
        left,
        right,
        overflow,
        glyphTop: top,
      },
    };
  }
  return { ok: false };
}

export function layoutText(o: LayoutOptions): LayoutResult {
  const tokens = tokenize(o.text, o.measurer, o.letterSpacing, o.hyphenate, !!o.breakAnywhere);
  if (o.fixedSize) {
    const a = tryLayout(o, tokens, o.fixedSize, false);
    if (a.ok && a.result) return a.result;
    return tryLayout({ ...o, area: { ...o.area, profile: null } }, tokens, o.fixedSize, true).result!;
  }
  // without hyphenation first: only hyphenate when it buys a meaningfully larger size
  const noHyph = o.hyphenate ? tokenize(o.text, o.measurer, o.letterSpacing, false, !!o.breakAnywhere) : tokens;
  const search = (toks: Token[]): LayoutResult | null => {
    let lo = o.minSize, hi = Math.max(o.minSize, o.maxSize);
    let best: LayoutResult | null = null;
    const top = tryLayout(o, toks, hi, false);
    if (top.ok) return top.result!;
    for (let iter = 0; iter < 14 && hi - lo > 0.35; iter++) {
      const mid = (lo + hi) / 2;
      const a = tryLayout(o, toks, mid, false);
      if (a.ok) {
        best = a.result!;
        lo = mid;
      } else hi = mid;
    }
    if (!best) {
      const a = tryLayout(o, toks, o.minSize, false);
      if (a.ok) best = a.result!;
    }
    return best;
  };
  const plain = search(noHyph);
  if (o.hyphenate) {
    const hy = search(tokens);
    if (hy && (!plain || hy.size > plain.size * 1.12)) return hy;
  }
  if (plain) return plain;
  // nothing fits: smallest size, ignore the shape, accept overflow
  const fallback = tryLayout({ ...o, area: { ...o.area, profile: null } }, tokens, o.minSize, true);
  return fallback.result || { size: o.minSize, lines: [], lineHeight: o.minSize, top: 0, bottom: 0, left: 0, right: 0, overflow: true, glyphTop: 0 };
}

// ---------------------------------------------------------------------------------------------
// Single-block fitting for sound effects (no wrapping, optional rotation / vertical stacking)

export interface SfxLayout {
  size: number;
  mode: 'horizontal' | 'stacked';
  lines: { text: string; width: number }[];
  /** block size in the text's own (rotated) frame */
  blockW: number;
  blockH: number;
}

export function layoutSfx(text: string, m: Measurer, boxW: number, boxH: number, angleDeg: number, letterSpacing: number, lineHeight = 0.95, preferStacked = false): SfxLayout {
  const met = m.metrics();
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) lines.push(text);
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  const width100 = (t: string) => m.width(t) + letterSpacing * 100 * Math.max(0, [...t].length - 1);
  const fitH = (size: number) => {
    const k = size / 100;
    const bw = Math.max(...lines.map((l) => width100(l))) * k;
    const bh = (lines.length - 1) * size * lineHeight + met.capHeight * k;
    return { bw, bh, ok: bw * c + bh * s <= boxW && bw * s + bh * c <= boxH };
  };
  const stackedChars = [...lines.join('')].filter((ch) => ch.trim());
  const fitV = (size: number) => {
    const k = size / 100;
    const bw = Math.max(...stackedChars.map((ch) => width100(ch))) * k;
    const bh = stackedChars.length * met.capHeight * k * 1.18;
    return { bw, bh, ok: bw <= boxW && bh <= boxH };
  };
  const tall = boxH > boxW * 1.6 && Math.abs(angleDeg) < 20 && stackedChars.length <= 8;
  const useStacked = preferStacked || tall;
  const fit = useStacked ? fitV : fitH;
  let lo = 4, hi = Math.max(8, Math.max(boxW, boxH) * 1.4);
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (fit(mid).ok) lo = mid;
    else hi = mid;
  }
  const size = lo;
  const f = fit(size);
  if (useStacked) {
    return { size, mode: 'stacked', lines: stackedChars.map((ch) => ({ text: ch, width: width100(ch) * size / 100 })), blockW: f.bw, blockH: f.bh };
  }
  return { size, mode: 'horizontal', lines: lines.map((l) => ({ text: l, width: width100(l) * size / 100 })), blockW: f.bw, blockH: f.bh };
}
