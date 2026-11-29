import { langByCode, sameLanguage, sourceLangName } from '../shared/languages';
import type { GlossaryEntry, Settings } from '../shared/settings';

export interface AnalyzeContext {
  /** short summary of previous pages */
  summary?: string;
  /** recent source -> translation lines for continuity */
  recent?: { src: string; tr: string }[];
  /** learned names (session) + user glossary */
  names?: GlossaryEntry[];
  /** description of the slice: "page 3", "slice 2/5 of a long strip" */
  position?: string;
  /** reading direction hint */
  direction?: 'rtl' | 'ltr' | 'webtoon' | 'auto';
  /** this request covers only a cropped area chosen by the user */
  isCrop?: boolean;
  /** language already detected for this site (detect mode) */
  sourceLang?: string;
}

export const REGION_KINDS = ['dialogue', 'thought', 'narration', 'sfx', 'sign', 'aside', 'title'] as const;
export const LETTER_FONTS = ['bold', 'rounded', 'condensed', 'serif', 'brush', 'handwritten', 'horror', 'block', 'cute'] as const;

/** The answer's shape; in fast mode the original text and the page summary are left out. */
export function analyzeSchema(s: Pick<Settings, 'speed'>) {
  if (s.speed !== 'fast') return ANALYZE_SCHEMA;
  const { src: _src, ...props } = ANALYZE_SCHEMA.properties.regions.items.properties;
  void _src;
  return {
    type: 'object',
    properties: {
      lang: ANALYZE_SCHEMA.properties.lang,
      regions: { ...ANALYZE_SCHEMA.properties.regions, items: { type: 'object', properties: props, required: ['box_2d', 'kind', 'tr'] } },
      names: ANALYZE_SCHEMA.properties.names,
    },
    required: ['lang', 'regions'],
  };
}

export const ANALYZE_SCHEMA = {
  type: 'object',
  properties: {
    lang: {
      type: 'string',
      description: 'ISO 639-1 code of the main language of the text in this image (ja, ko, zh, es, fr, pt, id, th, vi, ru…); "none" if there is no text.',
    },
    regions: {
      type: 'array',
      description: 'Every translatable text block in natural reading order.',
      items: {
        type: 'object',
        properties: {
          box_2d: {
            type: 'array',
            description: 'Tight box around all glyphs of the block: [ymin, xmin, ymax, xmax] normalised to 0-1000.',
            items: { type: 'integer' },
            minItems: 4,
            maxItems: 4,
          },
          kind: { type: 'string', enum: [...REGION_KINDS] },
          src: { type: 'string', description: 'Exact original text (no furigana).' },
          tr: { type: 'string', description: 'Translation.' },
          vertical: { type: 'boolean' },
          angle: { type: 'integer', description: 'Baseline rotation in degrees, clockwise positive.' },
          style: { type: 'string', enum: ['normal', 'shout', 'whisper'] },
          edge: { type: 'string', enum: ['none', 'top', 'bottom', 'both'] },
          font: { type: 'string', enum: [...LETTER_FONTS], description: 'Typeface family of distinctive lettering; omit for ordinary lettering.' },
        },
        required: ['box_2d', 'kind', 'src', 'tr'],
      },
    },
    names: {
      type: 'array',
      description: 'Character names / special terms seen on this page with their chosen translation.',
      items: {
        type: 'object',
        properties: { src: { type: 'string' }, tr: { type: 'string' } },
        required: ['src', 'tr'],
      },
    },
    summary: { type: 'string', description: 'One sentence: what happens on this page (for continuity).' },
  },
  required: ['lang', 'regions'],
};

export function buildSystemPrompt(s: Settings): string {
  const lang = langByCode(s.targetLang);
  const langName = lang.name;
  const lines: string[] = [];
  lines.push(
    `You are the lead translator of a professional scanlation team. You receive one image: a manga / manhwa / manhua page, or a slice of a long vertical webtoon strip. Find every piece of text a professional scanlation would translate and return it as JSON.`,
    '',
    'For each text block:',
    '- box_2d: [ymin, xmin, ymax, xmax] as integers normalised to 0-1000 of THIS image. The box must tightly enclose ALL glyphs of the block — every column or line, furigana/ruby, punctuation, small kana, dashes and trailing "!!" — but nothing else (not the whole speech bubble, not the artwork).',
    '- kind: "dialogue" (speech bubble), "thought" (thought bubble or inner monologue), "narration" (caption box / narration), "sfx" (sound effect or onomatopoeia drawn as part of the art), "sign" (text on objects, signs, screens, letters, phones), "aside" (small handwritten side comments floating outside bubbles), "title" (chapter title, logo).',
    ...(s.speed === 'fast' ? [] : ['- src: the exact original text without furigana.']),
    `- tr: the ${langName} translation${s.speed === 'fast' ? ' (read the original carefully, but do not write it out)' : ''}.`,
    '- vertical: true if the original is written vertically.',
    '- angle: rotation of the text baseline in degrees (clockwise positive) — mainly for tilted sound effects.',
    '- style: "shout" for yelling/strong emphasis (bold or jagged lettering, burst bubbles, "!!"), "whisper" for small or quiet text.',
    '- edge: "top" or "bottom" when the block is cut off by that edge of the image, "both" if both.',
    '- font: only for lettering drawn in a distinctive typeface (styled titles and captions, glowing or coloured text, signs, logos, sound effects): "bold" (heavy sans), "rounded" (round, bubbly), "condensed" (tall and narrow), "serif", "brush" (brush or marker strokes), "handwritten", "horror" (dripping, scratchy), "block" (blocky, digital), "cute".',
    '- Omit vertical, angle, style, edge and font when they have their default value (false, 0, "normal", "none", ordinary lettering) to keep the answer short.',
    '- lang (once, before the regions): the ISO 639-1 code of the main language of the text you see.',
    '',
    'Translation rules:',
    '- Output blocks in natural reading order (manga: right-to-left, top-to-bottom; webtoons and manhwa: top-to-bottom, left-to-right).',
    '- Translate the page as a whole. When one sentence is split across several bubbles, translate it so each bubble reads naturally in sequence and the split stays in the same place.',
    `- Write natural, idiomatic, publication-quality ${langName} that fits the bubble: concise, true to each character's voice, tone, slang and emotion. Do not explain or add commentary.`,
    '- Keep emphasis and rhythm: stretched vowels, stutters, "...", "!?" and repeated letters (AAAAH!!).',
  );
  if (s.honorifics === 'keep')
    lines.push('- Keep honorifics and forms of address as they are commonly romanised (-san, -kun, -chan, -sama, senpai, sensei; oppa, hyung, unnie, noona, sunbae; gege, shixiong, shizun).');
  else lines.push(`- Localise honorifics into natural ${langName} (drop -san, use names or titles; "senpai" → a natural equivalent).`);
  if (s.translateSfx)
    lines.push(
      `- Sound effects (kind "sfx"): give a short ${langName} onomatopoeia in capitals, e.g. ドドド → RUMBLE, ゴクッ → GULP, ガコン → KA-CHUNK, ドーン → BOOM, ザワ → MURMUR, 쾅 → BAM, 휙 → WHOOSH, 轰 → BOOM. For mimetic words that describe a state rather than a sound use a fitting word (ジー → STARE, ニコ → SMILE, シーン → SILENCE).`,
    );
  else lines.push('- Do NOT include sound effects or onomatopoeia drawn as art (kind "sfx"); only include real dialogue, narration, signs and asides.');
  lines.push(
    `- Skip text that is already in ${langName}, page numbers, watermarks, scanlator credits and website URLs. Which source languages to translate is stated in the request.`,
    '- Keep character names and special terms consistent with the glossary and context provided.',
  );
  if (s.translatorNotes) lines.push('- If a pun or cultural reference cannot be carried over, you may append a very short note in square brackets to the translation.');
  else lines.push('- Never add translator notes.');
  lines.push('- If there is no translatable text, return an empty regions list.');
  if (s.customPrompt.trim()) {
    lines.push('', 'Additional instructions from the reader (follow them unless they conflict with the JSON format):', s.customPrompt.trim());
  }
  return lines.join('\n');
}

/** Which text to translate, per request (detected language, or the reader's own list). */
export function sourceInstruction(s: Settings, ctx: AnalyzeContext): string {
  const target = langByCode(s.targetLang).name;
  if (s.detectLanguage) {
    // the comic is already in the reading language (the reader asked to translate it anyway)
    if (ctx.sourceLang && sameLanguage(ctx.sourceLang, s.targetLang))
      return `Most text on these pages is already in ${target}; leave it out. Translate only text written in other languages (often sound effects or signs), if there is any.`;
    if (ctx.sourceLang && ctx.sourceLang !== 'none')
      return `Source language: ${sourceLangName(ctx.sourceLang)} (detected on earlier pages). Translate every text that is not already in ${target} — usually ${sourceLangName(ctx.sourceLang)}, but also any other language that appears.`;
    return `Source language: not known yet — detect it. Text may be in any language; translate every text that is not already in ${target}.`;
  }
  const list = s.sourceLangs.length ? s.sourceLangs.map(sourceLangName).join(', ') : 'any language';
  return `Only translate text written in: ${list}. Leave text in other languages out of the results.`;
}

export function buildUserPrompt(s: Settings, ctx: AnalyzeContext): string {
  const parts: string[] = [];
  const lang = langByCode(s.targetLang).name;
  parts.push(sourceInstruction(s, ctx));
  if (ctx.isCrop) parts.push('This image is a crop the reader selected from a page; translate the text inside it.');
  if (ctx.position) parts.push(`Image: ${ctx.position}.`);
  const dir = ctx.direction && ctx.direction !== 'auto' ? ctx.direction : s.readingDirection;
  if (dir === 'rtl') parts.push('Reading direction: right-to-left (Japanese manga).');
  else if (dir === 'ltr') parts.push('Reading direction: left-to-right.');
  else if (dir === 'webtoon') parts.push('Format: vertical-scroll webtoon, read top to bottom.');
  const names = (ctx.names || []).filter((n) => n.src && n.tr);
  if (names.length) {
    parts.push('Glossary (use these translations):');
    for (const n of names.slice(0, 60)) parts.push(`- ${n.src} → ${n.tr}${n.note ? ` (${n.note})` : ''}`);
  }
  if (ctx.summary) parts.push(`Story so far: ${ctx.summary}`);
  if (ctx.recent && ctx.recent.length) {
    parts.push('Most recent lines (for continuity, do not repeat them):');
    for (const r of ctx.recent.slice(-10)) parts.push(r.src ? `- ${r.src.replace(/\s+/g, ' ').slice(0, 80)} → ${r.tr.replace(/\s+/g, ' ').slice(0, 100)}` : `- ${r.tr.replace(/\s+/g, ' ').slice(0, 100)}`);
  }
  parts.push(`Translate into ${lang}. Return only the JSON object.`);
  return parts.join('\n');
}

/**
 * Re-letter custom lettering (styled titles and captions, sound effects) in English, in the
 * original style. `eraseOthers`: the crop also holds lettering that is only to be removed.
 */
export function letteringPrompt(items: { src: string; tr: string }[], eraseOthers = false): string {
  const list = items.map((i) => (i.src ? `"${i.src}" → "${i.tr}"` : `"${i.tr}"`)).join(', ');
  return [
    'This is a crop of a comic page. Replace this lettering with English lettering: ' + list + '.',
    'Letter each English text where the original was, at the same size, angle and position and in the same style as the original — the same kind of typeface (weight, roundness, brush, serif or hand-drawn character), the same colours and gradients, outline, glow, shadow and texture — as a professional scanlation typesetter would. The English must be clearly readable and spelled exactly as given.',
    eraseOthers ? 'Erase any other lettering in the crop as well and repaint the art behind it.' : '',
    'Repaint the artwork behind the old lettering where the new letters do not cover it; never leave blank or white patches unless the background there is plain white.',
    'Keep everything that is not lettering exactly the same: framing, scale, line art, characters, screentones, colours. Do not remove, simplify or add anything else.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function sfxRemovalPrompt(kind: 'remove' | 'letter', items: { src: string; tr: string }[]): string {
  if (kind === 'letter' && items.length) return letteringPrompt(items);
  return [
    'This is a crop of a comic page. Erase every piece of lettering in it — Japanese, Korean or Chinese characters, sound effects, their outlines and any "!!" marks — and repaint the artwork that was behind it so the picture continues naturally: speed lines, smoke, screentone, backgrounds, hair, clothing, characters.',
    'Never leave blank or white patches where lettering was, unless the background there is plain white. Do not remove or simplify anything that is not lettering.',
    'Keep every other pixel exactly the same: identical framing, scale, perspective, line weight, screentone pattern and colours. Do not add text, logos or new objects. Output the edited image only.',
  ].join(' ');
}

export function colorizePrompt(extra?: string): string {
  return [
    'Colorize this black-and-white comic page with natural, consistent anime-style colours: plausible skin tones, hair, clothing, sky, sea and backgrounds, soft shading.',
    'Keep the exact line art, composition, framing and every speech bubble unchanged. Keep speech bubbles white. Do not add or remove any elements or text.',
    extra || '',
  ]
    .join(' ')
    .trim();
}
