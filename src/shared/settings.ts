import { DEFAULT_DIALOGUE_FONT, DEFAULT_SFX_FONT, type CustomFontMeta } from './fonts';
import type { TextStyle } from './types';

export type Reasoning = 'none' | 'low' | 'medium' | 'high';
export type SfxMode = 'hybrid' | 'ai' | 'local' | 'keep';

export interface GlossaryEntry {
  src: string;
  tr: string;
  note?: string;
}

export interface Settings {
  apiKey: string;
  apiBase: string;
  model: string;
  imageModel: string;
  reasoning: Reasoning;
  targetLang: string;
  sourceLangs: string[];
  /** find the comic's language from the first pages and stick with it (per site) */
  detectLanguage: boolean;
  font: string;
  sfxFont: string;
  narrationFont: string;
  uppercase: boolean;
  translateSfx: boolean;
  sfxMode: SfxMode;
  sfxLettering: 'font' | 'ai';
  /** letter text drawn over art like the original: colours, outline, glow, size, typeface */
  matchStyle: boolean;
  honorifics: 'keep' | 'localize';
  translatorNotes: boolean;
  customPrompt: string;
  glossary: GlossaryEntry[];
  keepContext: boolean;
  readingDirection: 'auto' | 'rtl' | 'ltr' | 'webtoon';
  detectQuality: 'standard' | 'high' | 'ultra';
  /**
   * balanced: best reading of the page. fast: shorter answers from a lighter model (the original
   * text is not written out, a smaller picture is sent) — pages finish sooner, tiny text may be
   * read a little less accurately.
   */
  speed: 'balanced' | 'fast';
  /** keep translating down the chapter in the background, not just the next screens */
  prefetchAll: boolean;
  renderScale: 'auto' | '1' | '2';
  outputFormat: 'auto' | 'webp' | 'jpeg' | 'png';
  concurrency: number;
  imageConcurrency: number;
  prefetchScreens: number;
  minImageSize: number;
  showBadges: boolean;
  autoColorize: boolean;
  textOutline: 'auto' | 'always' | 'never';
  theme: 'dark' | 'light';
  tabSide: 'right' | 'left';
  tabTop: number;
  showTab: 'auto' | 'always' | 'enabled';
  liveSites: string[];
  /** translate live on every site that looks like a comic reader (except liveOffSites) */
  liveEverywhere: boolean;
  liveOffSites: string[];
  hiddenSites: string[];
  cacheResults: boolean;
  stitchWebtoons: boolean;
  styleDefaults: Partial<TextStyle>;
  customFonts: CustomFontMeta[];
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  apiBase: 'https://generativelanguage.googleapis.com',
  model: '',
  imageModel: '',
  reasoning: 'none',
  targetLang: 'en',
  sourceLangs: ['ja', 'ko', 'zh'],
  detectLanguage: true,
  font: DEFAULT_DIALOGUE_FONT,
  sfxFont: DEFAULT_SFX_FONT,
  narrationFont: '',
  uppercase: true,
  translateSfx: true,
  sfxMode: 'hybrid',
  sfxLettering: 'font',
  matchStyle: true,
  honorifics: 'keep',
  translatorNotes: false,
  customPrompt: '',
  glossary: [],
  keepContext: true,
  readingDirection: 'auto',
  detectQuality: 'high',
  speed: 'balanced',
  prefetchAll: false,
  renderScale: 'auto',
  outputFormat: 'auto',
  concurrency: 3,
  imageConcurrency: 2,
  prefetchScreens: 3,
  minImageSize: 220,
  showBadges: true,
  autoColorize: false,
  textOutline: 'auto',
  theme: 'dark',
  tabSide: 'right',
  tabTop: 96,
  showTab: 'auto',
  liveSites: [],
  liveEverywhere: false,
  liveOffSites: [],
  hiddenSites: [],
  cacheResults: true,
  stitchWebtoons: true,
  styleDefaults: {},
  customFonts: [],
};

export const SETTINGS_KEY = 'ml.settings';

export function normalizeSettings(raw: unknown): Settings {
  const s = { ...DEFAULT_SETTINGS, ...((raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>) };
  // defensive coercion of values that may have been hand-edited or come from older versions
  s.concurrency = Math.min(8, Math.max(1, Number(s.concurrency) || DEFAULT_SETTINGS.concurrency));
  s.imageConcurrency = Math.min(4, Math.max(1, Number(s.imageConcurrency) || DEFAULT_SETTINGS.imageConcurrency));
  s.prefetchScreens = Math.min(8, Math.max(0, Number(s.prefetchScreens) ?? DEFAULT_SETTINGS.prefetchScreens));
  s.minImageSize = Math.min(1200, Math.max(80, Number(s.minImageSize) || DEFAULT_SETTINGS.minImageSize));
  if (!Array.isArray(s.sourceLangs)) s.sourceLangs = DEFAULT_SETTINGS.sourceLangs.slice();
  s.detectLanguage = s.detectLanguage !== false;
  s.speed = s.speed === 'fast' ? 'fast' : 'balanced';
  s.prefetchAll = !!s.prefetchAll;
  s.matchStyle = s.matchStyle !== false;
  if (!Array.isArray(s.liveSites)) s.liveSites = [];
  if (!Array.isArray(s.liveOffSites)) s.liveOffSites = [];
  s.liveEverywhere = !!s.liveEverywhere;
  if (!Array.isArray(s.hiddenSites)) s.hiddenSites = [];
  if (!Array.isArray(s.glossary)) s.glossary = [];
  if (!Array.isArray(s.customFonts)) s.customFonts = [];
  if (!s.apiBase) s.apiBase = DEFAULT_SETTINGS.apiBase;
  s.apiBase = s.apiBase.replace(/\/+$/, '');
  return s;
}

/** Settings that influence analysis output; used to key the result cache. */
export function analysisFingerprint(s: Settings): string {
  return [
    s.model || 'auto',
    s.speed === 'fast' ? 'fast' : '',
    s.targetLang,
    s.detectLanguage ? 'detect' : s.sourceLangs.slice().sort().join(','),
    s.translateSfx ? 'sfx' : 'nosfx',
    s.honorifics,
    s.translatorNotes ? 'tn' : '',
    s.customPrompt.length ? s.customPrompt.length + ':' + s.customPrompt.slice(0, 40) : '',
    s.glossary.length,
  ].join('|');
}
