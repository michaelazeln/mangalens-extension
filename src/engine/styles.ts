/**
 * Turns refined regions into editable text objects with scanlation-style defaults.
 */
import type { Settings } from '../shared/settings';
import type { LetterFont, Rect, Region, RGB, ShapeProfile, TextObj, TextStyle } from '../shared/types';
import { uid } from '../shared/util';
import { colorDist, lumaOf, rgbToHex } from './img';

/** Bundled typeface closest to each family of lettering the model can name. */
export const FONT_FOR: Record<LetterFont, string> = {
  bold: 'luckiestguy',
  rounded: 'titanone',
  condensed: 'anton',
  serif: 'serif',
  brush: 'knewave',
  handwritten: 'kalam',
  horror: 'creepster',
  block: 'bungee',
  cute: 'cherrybomb',
};

/** The font a region is lettered in: the reader's choice, or the original's look for styled text. */
export function fontFor(region: Pick<Region, 'kind' | 'closed' | 'font'>, settings: Settings): string {
  const own = region.kind === 'sfx' ? settings.sfxFont : region.kind === 'narration' && settings.narrationFont ? settings.narrationFont : settings.font;
  if (!settings.matchStyle || !region.font) return own;
  // speech keeps the reader's dialogue font; sound effects are already in a heavy display font
  if (region.closed && (region.kind === 'dialogue' || region.kind === 'thought')) return own;
  if (region.kind === 'sfx' && region.font === 'bold') return own;
  return FONT_FOR[region.font] || own;
}

/** Colour of measured lettering, snapped to pure black / white when it is nearly that. */
function lookHex(c: RGB): string {
  const l = lumaOf(c), sat = Math.max(...c) - Math.min(...c);
  if (sat < 28 && l < 45) return '#000000';
  if (sat < 28 && l > 225) return '#ffffff';
  return rgbToHex([Math.round(c[0]), Math.round(c[1]), Math.round(c[2])]);
}

function hexRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
const hexLuma = (hex: string) => lumaOf(hexRgb(hex));
function hexDist(a: string, b: string): number {
  const A = hexRgb(a), B = hexRgb(b);
  return colorDist(A[0], A[1], A[2], B[0], B[1], B[2]);
}

export function baseStyle(settings: Settings): TextStyle {
  return {
    font: settings.font,
    bold: false,
    italic: false,
    caps: settings.uppercase ? 'upper' : 'none',
    align: 'center',
    vertical: false,
    size: 24,
    lineSpacing: 0,
    letterSpacing: 0,
    color: '#000000',
    strokeColor: '#ffffff',
    strokeWidth: 0,
    outerStrokeColor: '#000000',
    outerStrokeWidth: 0,
    boxMode: 'none',
    boxColor: '#ffffff',
    boxPadding: 0,
    boxRadius: 0,
    opacity: 1,
    rotation: 0,
    skew: 0,
    arc: 0,
    shadowColor: '#000000',
    shadowBlur: 0,
    shadowX: 0,
    shadowY: 0,
    glowColor: '#ffffff',
    glowSize: 0,
    ...settings.styleDefaults,
  };
}

export interface RegionGeometry {
  /** typesetting box */
  rect: Rect;
  shape: ShapeProfile | null;
  glyphSize: number;
}

function snapInk(c: RGB): string {
  const l = lumaOf(c);
  const sat = Math.max(...c) - Math.min(...c);
  if (sat < 40) return l < 110 ? '#000000' : l > 170 ? '#ffffff' : rgbToHex(c);
  return rgbToHex(c);
}

/** Reference dialogue size for a page from its width (used before the page base is known). */
export function nominalSize(pageW: number, pageH: number): number {
  const ref = Math.min(pageW, pageH * 0.75);
  return Math.max(11, ref * 0.03);
}

export function makeTextObj(region: Region, geo: RegionGeometry, settings: Settings, pageW: number, pageH: number): TextObj {
  const st = baseStyle(settings);
  const nominal = nominalSize(pageW, pageH);
  let size = nominal;
  const kind = region.kind;
  const onArt = !region.closed && (region.bg === 'art' || region.bg === 'texture');
  const inkHex = snapInk(region.ink);
  const fillHex = rgbToHex(region.fill);
  const darkBg = lumaOf(region.fill) < 110;

  st.color = inkHex === '#ffffff' && !darkBg ? '#000000' : inkHex;
  if (darkBg && lumaOf(region.ink) > 150) st.color = '#ffffff';
  // light lettering over artwork stays light (it gets a dark edge below); turning it black
  // there gave black letters with a black edge
  if (onArt && lumaOf(region.ink) > 150) st.color = '#ffffff';
  if (region.emphasis === 'shout') {
    st.bold = true;
    size *= 1.18;
  } else if (region.emphasis === 'whisper') size *= 0.85;

  st.font = fontFor(region, settings);
  switch (kind) {
    case 'thought':
      st.italic = true;
      break;
    case 'narration':
      size *= 0.95;
      break;
    case 'aside':
      size *= 0.78;
      break;
    case 'sign':
      size *= 0.9;
      break;
    case 'title':
      st.bold = true;
      size *= 1.4;
      break;
    case 'sfx':
      st.caps = 'upper';
      st.color = lumaOf(region.ink) > 150 ? '#ffffff' : inkHex === '#ffffff' ? '#000000' : inkHex;
      st.strokeColor = lumaOf(region.ink) > 150 ? '#000000' : '#ffffff';
      st.strokeWidth = Math.max(1.5, Math.min(geo.rect.w, geo.rect.h) * 0.05);
      st.rotation = Math.max(-75, Math.min(75, region.angle || 0));
      st.letterSpacing = 2;
      size = Math.max(geo.rect.w, geo.rect.h);
      break;
  }

  // lettering over art keeps the original's look: its colours, outline, glow and size
  const look = settings.matchStyle && !region.closed ? region.look : null;
  if (look) {
    st.color = lookHex(look.fill);
    if (look.outline && look.outlineW) {
      st.strokeColor = lookHex(look.outline);
      st.strokeWidth = Math.max(1, look.outlineW);
    } else if (kind === 'sfx' && colorDist(look.fill[0], look.fill[1], look.fill[2], region.fill[0], region.fill[1], region.fill[2]) < 90) {
      // keep a thin readable edge when the letters barely stand out from the cleaned art
      st.strokeColor = lumaOf(look.fill) > 140 ? '#000000' : '#ffffff';
      st.strokeWidth = Math.max(1.5, Math.min(geo.rect.w, geo.rect.h) * 0.03);
    } else st.strokeWidth = 0;
    if (look.glow && look.glowR) {
      st.glowColor = lookHex(look.glow);
      st.glowSize = look.glowR;
    }
    if (look.shadow && look.shadowR) {
      st.shadowColor = lookHex(look.shadow);
      st.shadowBlur = look.shadowR;
      st.shadowX = 0;
      st.shadowY = 0;
    }
    // titles and captions at the original's scale (English caps vs the original's glyph height)
    if (kind !== 'sfx') size = Math.max(nominal * 0.6, look.lineH * 1.1);
  }

  // readable outline for text sitting on artwork
  const outline = settings.textOutline;
  if (kind !== 'sfx' && ((outline === 'auto' && onArt && !look) || (outline === 'always' && !(look && look.outline)))) {
    st.strokeColor = hexLuma(st.color) > 140 ? '#000000' : '#ffffff';
    st.strokeWidth = Math.max(1.5, size * 0.16);
  }
  if (kind !== 'sfx' && region.closed && darkBg && st.color === '#000000') st.color = '#ffffff';
  // whatever led here: an edge in (nearly) the letters' own colour makes them unreadable blobs
  if (st.strokeWidth > 0 && Math.abs(hexLuma(st.color) - hexLuma(st.strokeColor)) < 70 && hexDist(st.color, st.strokeColor) < 110) {
    st.strokeColor = hexLuma(st.color) > 128 ? '#000000' : '#ffffff';
  }
  st.size = size;
  void fillHex;
  return {
    id: uid('t'),
    regionId: region.id,
    kind,
    text: region.tr,
    src: region.src,
    x: geo.rect.x,
    y: geo.rect.y,
    w: geo.rect.w,
    h: geo.rect.h,
    shape: geo.shape,
    autoFit: true,
    style: st,
  };
}

/**
 * Harmonise dialogue sizes across a page so normal speech uses one consistent size,
 * like a professional letterer would. `fitSizes` are the sizes each bubble could hold.
 */
export function pageBaseSize(fitSizes: number[], pageW: number, pageH: number, glyphHint = 0): number {
  const nominal = nominalSize(pageW, pageH);
  // lettering should feel about as large as the original glyphs (big webtoon text stays big)
  const cap = Math.min(nominal * 2, Math.max(nominal * 1.35, glyphHint * 1.05));
  if (!fitSizes.length) return Math.min(cap, Math.max(nominal, glyphHint * 0.9));
  const s = fitSizes.slice().sort((a, b) => a - b);
  // the size most bubbles can hold: lower-middle of the distribution
  const pick = s[Math.floor((s.length - 1) * 0.4)];
  return Math.max(nominal * 0.7, Math.min(cap, pick));
}
