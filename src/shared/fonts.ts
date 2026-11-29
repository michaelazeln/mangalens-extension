export interface FontFaceDef {
  file: string;
  weight: number;
  style?: 'normal' | 'italic';
  /** path inside github.com/google/fonts (used by the userscript build to fetch from a CDN) */
  cdn: string;
}

export interface FontDef {
  id: string;
  label: string;
  /** CSS family name registered with the FontFace API */
  family: string;
  category: 'dialogue' | 'sfx';
  faces: FontFaceDef[];
  /** default weight to use for normal dialogue */
  baseWeight: number;
  /** weight used when "bold" is on */
  boldWeight: number;
  /** relative width hint (1 = average), helps initial size guesses */
  width: number;
  note?: string;
  /** installed on the reader's device (nothing to load); `stack` lists the families to try */
  system?: boolean;
  stack?: string;
}

const GF = 'https://cdn.jsdelivr.net/gh/google/fonts@main/';

export const FONTS: FontDef[] = [
  {
    id: 'comicneue',
    label: 'Comic Neue',
    family: 'ML Comic Neue',
    category: 'dialogue',
    baseWeight: 700,
    boldWeight: 700,
    width: 1,
    note: 'Classic comic lettering (default)',
    faces: [
      { file: 'ComicNeue-Regular.woff', weight: 400, cdn: GF + 'ofl/comicneue/ComicNeue-Regular.ttf' },
      { file: 'ComicNeue-Bold.woff', weight: 700, cdn: GF + 'ofl/comicneue/ComicNeue-Bold.ttf' },
      { file: 'ComicNeue-Italic.woff', weight: 400, style: 'italic', cdn: GF + 'ofl/comicneue/ComicNeue-Italic.ttf' },
      { file: 'ComicNeue-BoldItalic.woff', weight: 700, style: 'italic', cdn: GF + 'ofl/comicneue/ComicNeue-BoldItalic.ttf' },
    ],
  },
  {
    id: 'mali',
    label: 'Mali (rounded)',
    family: 'ML Mali',
    category: 'dialogue',
    baseWeight: 600,
    boldWeight: 700,
    width: 1.08,
    note: 'Rounded, Anime-Ace-like',
    faces: [
      { file: 'Mali-Regular.woff', weight: 400, cdn: GF + 'ofl/mali/Mali-Regular.ttf' },
      { file: 'Mali-SemiBold.woff', weight: 600, cdn: GF + 'ofl/mali/Mali-SemiBold.ttf' },
      { file: 'Mali-Bold.woff', weight: 700, cdn: GF + 'ofl/mali/Mali-Bold.ttf' },
      { file: 'Mali-SemiBoldItalic.woff', weight: 600, style: 'italic', cdn: GF + 'ofl/mali/Mali-SemiBoldItalic.ttf' },
      { file: 'Mali-BoldItalic.woff', weight: 700, style: 'italic', cdn: GF + 'ofl/mali/Mali-BoldItalic.ttf' },
    ],
  },
  {
    id: 'patrickhand',
    label: 'Patrick Hand (narrow)',
    family: 'ML Patrick Hand',
    category: 'dialogue',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.82,
    note: 'Condensed hand lettering, fits small bubbles',
    faces: [{ file: 'PatrickHand-Regular.woff', weight: 400, cdn: GF + 'ofl/patrickhand/PatrickHand-Regular.ttf' }],
  },
  {
    id: 'shantell',
    label: 'Shantell Sans',
    family: 'ML Shantell Sans',
    category: 'dialogue',
    baseWeight: 500,
    boldWeight: 750,
    width: 1.05,
    faces: [
      { file: 'ShantellSans-Medium.woff', weight: 500, cdn: GF + 'ofl/shantellsans/ShantellSans%5BBNCE,INFM,SPAC,wght%5D.ttf' },
      { file: 'ShantellSans-Bold.woff', weight: 750, cdn: GF + 'ofl/shantellsans/ShantellSans%5BBNCE,INFM,SPAC,wght%5D.ttf' },
      { file: 'ShantellSans-BoldItalic.woff', weight: 750, style: 'italic', cdn: GF + 'ofl/shantellsans/ShantellSans-Italic%5BBNCE,INFM,SPAC,wght%5D.ttf' },
    ],
  },
  {
    id: 'kalam',
    label: 'Kalam (marker)',
    family: 'ML Kalam',
    category: 'dialogue',
    baseWeight: 700,
    boldWeight: 700,
    width: 0.95,
    faces: [
      { file: 'Kalam-Regular.woff', weight: 400, cdn: GF + 'ofl/kalam/Kalam-Regular.ttf' },
      { file: 'Kalam-Bold.woff', weight: 700, cdn: GF + 'ofl/kalam/Kalam-Bold.ttf' },
    ],
  },
  {
    id: 'shortstack',
    label: 'Short Stack',
    family: 'ML Short Stack',
    category: 'dialogue',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.12,
    faces: [{ file: 'ShortStack-Regular.woff', weight: 400, cdn: GF + 'ofl/shortstack/ShortStack-Regular.ttf' }],
  },
  {
    id: 'itim',
    label: 'Itim',
    family: 'ML Itim',
    category: 'dialogue',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.98,
    faces: [{ file: 'Itim-Regular.woff', weight: 400, cdn: GF + 'ofl/itim/Itim-Regular.ttf' }],
  },
  {
    id: 'caveatbrush',
    label: 'Caveat Brush (handwritten)',
    family: 'ML Caveat Brush',
    category: 'dialogue',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.85,
    faces: [{ file: 'CaveatBrush-Regular.woff', weight: 400, cdn: GF + 'ofl/caveatbrush/CaveatBrush-Regular.ttf' }],
  },
  {
    id: 'boogaloo',
    label: 'Boogaloo (condensed)',
    family: 'ML Boogaloo',
    category: 'dialogue',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.8,
    faces: [{ file: 'Boogaloo-Regular.woff', weight: 400, cdn: GF + 'ofl/boogaloo/Boogaloo-Regular.ttf' }],
  },
  // ---- SFX / display ----
  {
    id: 'bangers',
    label: 'Bangers',
    family: 'ML Bangers',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.85,
    note: 'Default SFX font',
    faces: [{ file: 'Bangers-Regular.woff', weight: 400, cdn: GF + 'ofl/bangers/Bangers-Regular.ttf' }],
  },
  {
    id: 'luckiestguy',
    label: 'Luckiest Guy',
    family: 'ML Luckiest Guy',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.05,
    faces: [{ file: 'LuckiestGuy-Regular.woff', weight: 400, cdn: GF + 'apache/luckiestguy/LuckiestGuy-Regular.ttf' }],
  },
  {
    id: 'knewave',
    label: 'Knewave (brush)',
    family: 'ML Knewave',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1,
    faces: [{ file: 'Knewave-Regular.woff', weight: 400, cdn: GF + 'ofl/knewave/Knewave-Regular.ttf' }],
  },
  {
    id: 'permanentmarker',
    label: 'Permanent Marker',
    family: 'ML Permanent Marker',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.1,
    faces: [{ file: 'PermanentMarker-Regular.woff', weight: 400, cdn: GF + 'apache/permanentmarker/PermanentMarker-Regular.ttf' }],
  },
  {
    id: 'titanone',
    label: 'Titan One',
    family: 'ML Titan One',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.15,
    faces: [{ file: 'TitanOne-Regular.woff', weight: 400, cdn: GF + 'ofl/titanone/TitanOne-Regular.ttf' }],
  },
  {
    id: 'potta',
    label: 'Potta One (brush)',
    family: 'ML Potta One',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.15,
    faces: [{ file: 'PottaOne-Regular.woff', weight: 400, cdn: GF + 'ofl/pottaone/PottaOne-Regular.ttf' }],
  },
  {
    id: 'anton',
    label: 'Anton (tall)',
    family: 'ML Anton',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.75,
    faces: [{ file: 'Anton-Regular.woff', weight: 400, cdn: GF + 'ofl/anton/Anton-Regular.ttf' }],
  },
  {
    id: 'sigmar',
    label: 'Sigmar One (heavy)',
    family: 'ML Sigmar One',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.25,
    faces: [{ file: 'SigmarOne-Regular.woff', weight: 400, cdn: GF + 'ofl/sigmarone/SigmarOne-Regular.ttf' }],
  },
  {
    id: 'chewy',
    label: 'Chewy',
    family: 'ML Chewy',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.95,
    faces: [{ file: 'Chewy-Regular.woff', weight: 400, cdn: GF + 'apache/chewy/Chewy-Regular.ttf' }],
  },
  {
    id: 'cherrybomb',
    label: 'Cherry Bomb (cute)',
    family: 'ML Cherry Bomb One',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.1,
    faces: [{ file: 'CherryBombOne-Regular.woff', weight: 400, cdn: GF + 'ofl/cherrybombone/CherryBombOne-Regular.ttf' }],
  },
  {
    id: 'creepster',
    label: 'Creepster (horror)',
    family: 'ML Creepster',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 0.85,
    faces: [{ file: 'Creepster-Regular.woff', weight: 400, cdn: GF + 'ofl/creepster/Creepster-Regular.ttf' }],
  },
  {
    id: 'rockSalt',
    label: 'Rock Salt (scratchy)',
    family: 'ML Rock Salt',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.4,
    faces: [{ file: 'RockSalt-Regular.woff', weight: 400, cdn: GF + 'apache/rocksalt/RockSalt-Regular.ttf' }],
  },
  {
    id: 'rampart',
    label: 'Rampart (outlined)',
    family: 'ML Rampart One',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.1,
    faces: [{ file: 'RampartOne-Regular.woff', weight: 400, cdn: GF + 'ofl/rampartone/RampartOne-Regular.ttf' }],
  },
  {
    id: 'bungee',
    label: 'Bungee (block)',
    family: 'ML Bungee',
    category: 'sfx',
    baseWeight: 400,
    boldWeight: 400,
    width: 1.2,
    faces: [{ file: 'Bungee-Regular.woff', weight: 400, cdn: GF + 'ofl/bungee/Bungee-Regular.ttf' }],
  },
  {
    id: 'serif',
    label: 'Serif (classic)',
    family: 'Georgia',
    stack: '"Georgia", "Times New Roman", "Noto Serif", "DejaVu Serif", serif',
    category: 'sfx',
    baseWeight: 700,
    boldWeight: 700,
    width: 1.05,
    note: 'For titles lettered in a serif typeface',
    system: true,
    faces: [],
  },
];

export interface CustomFontMeta {
  id: string;
  label: string;
  family: string;
  /** storage key of the font bytes */
  dataKey: string;
}

export const DEFAULT_DIALOGUE_FONT = 'comicneue';
export const DEFAULT_SFX_FONT = 'bangers';

export function fontById(id: string, custom: CustomFontMeta[] = []): FontDef {
  const f = FONTS.find((x) => x.id === id);
  if (f) return f;
  const c = custom.find((x) => x.id === id);
  if (c)
    return {
      id: c.id,
      label: c.label,
      family: c.family,
      category: 'dialogue',
      baseWeight: 400,
      boldWeight: 700,
      width: 1,
      faces: [],
    };
  return FONTS[0];
}

/** Fallback stack appended to every family so missing glyphs still render. */
export const FALLBACK_STACK = `"Comic Sans MS", "Chalkboard SE", "Segoe UI", "Noto Sans", "Noto Sans CJK JP", "Hiragino Sans", "Apple SD Gothic Neo", "Malgun Gothic", "Microsoft YaHei", sans-serif`;
