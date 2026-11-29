export type RGB = [number, number, number];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type RegionKind = 'dialogue' | 'thought' | 'narration' | 'sfx' | 'sign' | 'aside' | 'title';
export type Emphasis = 'normal' | 'shout' | 'whisper';
export type EdgeCut = 'none' | 'top' | 'bottom' | 'both';

/** A text block as returned by the model, coordinates normalised 0..1000 in the analysed image. */
export interface RawRegion {
  box: [number, number, number, number]; // ymin, xmin, ymax, xmax
  kind: RegionKind;
  src: string;
  tr: string;
  vertical?: boolean;
  angle?: number;
  style?: Emphasis;
  edge?: EdgeCut;
  font?: LetterFont;
}

export interface AnalyzeResult {
  regions: RawRegion[];
  names?: { src: string; tr: string }[];
  summary?: string;
  usage?: Usage;
  model?: string;
  /** main language of the text (ISO 639-1), as reported by the model */
  lang?: string;
}

export interface Usage {
  prompt: number;
  output: number;
  thoughts: number;
  total: number;
}

/** Row-span profile of an irregular area (speech-bubble interior) relative to a rect. */
export interface ShapeProfile {
  /** left/right bounds per row, relative to rect.x; left = -1 when the row is empty. */
  left: number[];
  right: number[];
  /** vertical sampling step in px (rows are rect.y + i*step). */
  step: number;
}

export interface TextStyle {
  font: string;
  bold: boolean;
  italic: boolean;
  caps: 'upper' | 'lower' | 'none';
  align: 'left' | 'center' | 'right';
  vertical: boolean;
  /** font size in natural image pixels */
  size: number;
  /** percent added to the default line height */
  lineSpacing: number;
  /** percent of font size */
  letterSpacing: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  outerStrokeColor: string;
  outerStrokeWidth: number;
  boxMode: 'none' | 'fill' | 'outline';
  boxColor: string;
  boxPadding: number;
  /** percent 0..50 */
  boxRadius: number;
  opacity: number;
  rotation: number;
  skew: number;
  /** -100..100 arc bend */
  arc: number;
  shadowColor: string;
  shadowBlur: number;
  shadowX: number;
  shadowY: number;
  glowColor: string;
  glowSize: number;
}

export interface TextObj {
  id: string;
  regionId?: string;
  kind: RegionKind;
  text: string;
  src?: string;
  /** layout box in natural image px (unrotated) */
  x: number;
  y: number;
  w: number;
  h: number;
  /** bubble interior profile relative to (x, y) */
  shape?: ShapeProfile | null;
  autoFit: boolean;
  style: TextStyle;
  hidden?: boolean;
  /** set when the user edited this text by hand */
  userEdited?: boolean;
  /** twin of this text on the neighbouring webtoon slice: twin = ((x - ox) * k, (y - oy) * k) */
  link?: { page: string; text: string; ox: number; oy: number; k: number };
}

export interface ImageObj {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity: number;
  /** key into blob storage */
  blobId: string;
}

export type PatchKind = 'clean' | 'inpaint' | 'ai' | 'paint' | 'restore' | 'colorize' | 'user-inpaint';

export interface PatchMeta {
  id: string;
  kind: PatchKind;
  regionIds?: string[];
  x: number;
  y: number;
  w: number;
  h: number;
  /** canvas globalCompositeOperation used to draw it */
  blend?: 'source-over' | 'color';
  /** superseded patches are kept for undo but not drawn */
  off?: boolean;
}

export type CleanMethod = 'fill' | 'inpaint' | 'ai' | 'none';
export type BgKind = 'flat' | 'gradient' | 'texture' | 'art';

/**
 * Measured look of original lettering drawn over artwork (titles, captions, coloured SFX), so the
 * translation can be lettered alike.
 */
export interface LetterLook {
  /** main letter colour */
  fill: RGB;
  /** border drawn around the letters, and its width in px */
  outline?: RGB;
  outlineW?: number;
  /** light glow around the letters, and its reach in px */
  glow?: RGB;
  glowR?: number;
  /** dark soft halo / blur around the letters */
  shadow?: RGB;
  shadowR?: number;
  /** height of one line of the original glyphs in px */
  lineH: number;
}

/** Typeface family the model saw for distinctive lettering (omitted for ordinary lettering). */
export type LetterFont = 'bold' | 'rounded' | 'condensed' | 'serif' | 'brush' | 'handwritten' | 'horror' | 'block' | 'cute';

export interface Region {
  id: string;
  kind: RegionKind;
  src: string;
  tr: string;
  /** model box mapped to image px */
  rawBox: Rect;
  /** refined glyph box */
  box: Rect;
  vertical: boolean;
  angle: number;
  emphasis: Emphasis;
  edge: EdgeCut;
  closed: boolean;
  bubble: Rect | null;
  bg: BgKind;
  fill: RGB;
  ink: RGB;
  cleanMethod: CleanMethod;
  /** AI redraw state for hybrid mode */
  redraw?: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  /** id of the bubble group shared with other regions */
  group?: string;
  /** user removed this region (keep original text) */
  ignored?: boolean;
  /** shared id of a bubble split across two stacked webtoon images */
  link?: string;
  /** remove text pixels only, no lettering (continuation of a bubble from the slice above) */
  cleanOnly?: boolean;
  /** cleaned with a quick placeholder that still needs full texture synthesis */
  upgrade?: boolean;
  /** measured style of the original lettering (text over art) */
  look?: LetterLook | null;
  /** typeface family of distinctive lettering, as described by the model */
  font?: LetterFont;
  /** the image model re-lettered this block in its original style (our text is hidden) */
  aiLettered?: boolean;
}

export type PageStatus = 'idle' | 'queued' | 'loading' | 'analyzing' | 'cleaning' | 'redrawing' | 'done' | 'error' | 'cancelled';

export interface PageDoc {
  v: 1;
  key: string;
  url: string;
  width: number;
  height: number;
  createdAt: number;
  updatedAt: number;
  regions: Region[];
  texts: TextObj[];
  images: ImageObj[];
  patches: PatchMeta[];
  colorized?: boolean;
  summary?: string;
  edited?: boolean;
  model?: string;
  targetLang?: string;
  /** main language of the page's text as reported by the model */
  lang?: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  methods: string[];
  inputLimit?: number;
  outputLimit?: number;
  thinking?: boolean;
  kind: 'text' | 'image' | 'other';
}
