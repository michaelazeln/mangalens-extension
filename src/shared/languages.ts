export interface Lang {
  code: string;
  name: string;
  native: string;
  rtl?: boolean;
  /** script hint used for font fallback and hyphenation */
  script?: 'latin' | 'cjk' | 'cyrillic' | 'arabic' | 'other';
}

export const TARGET_LANGUAGES: Lang[] = [
  { code: 'en', name: 'English', native: 'English', script: 'latin' },
  { code: 'es', name: 'Spanish', native: 'Español', script: 'latin' },
  { code: 'es-419', name: 'Spanish (Latin America)', native: 'Español (Latinoamérica)', script: 'latin' },
  { code: 'pt-BR', name: 'Portuguese (Brazil)', native: 'Português (Brasil)', script: 'latin' },
  { code: 'pt', name: 'Portuguese (Portugal)', native: 'Português', script: 'latin' },
  { code: 'fr', name: 'French', native: 'Français', script: 'latin' },
  { code: 'de', name: 'German', native: 'Deutsch', script: 'latin' },
  { code: 'it', name: 'Italian', native: 'Italiano', script: 'latin' },
  { code: 'nl', name: 'Dutch', native: 'Nederlands', script: 'latin' },
  { code: 'pl', name: 'Polish', native: 'Polski', script: 'latin' },
  { code: 'tr', name: 'Turkish', native: 'Türkçe', script: 'latin' },
  { code: 'vi', name: 'Vietnamese', native: 'Tiếng Việt', script: 'latin' },
  { code: 'id', name: 'Indonesian', native: 'Bahasa Indonesia', script: 'latin' },
  { code: 'ms', name: 'Malay', native: 'Bahasa Melayu', script: 'latin' },
  { code: 'tl', name: 'Filipino', native: 'Filipino', script: 'latin' },
  { code: 'ro', name: 'Romanian', native: 'Română', script: 'latin' },
  { code: 'cs', name: 'Czech', native: 'Čeština', script: 'latin' },
  { code: 'hu', name: 'Hungarian', native: 'Magyar', script: 'latin' },
  { code: 'sv', name: 'Swedish', native: 'Svenska', script: 'latin' },
  { code: 'da', name: 'Danish', native: 'Dansk', script: 'latin' },
  { code: 'fi', name: 'Finnish', native: 'Suomi', script: 'latin' },
  { code: 'nb', name: 'Norwegian', native: 'Norsk', script: 'latin' },
  { code: 'ru', name: 'Russian', native: 'Русский', script: 'cyrillic' },
  { code: 'uk', name: 'Ukrainian', native: 'Українська', script: 'cyrillic' },
  { code: 'el', name: 'Greek', native: 'Ελληνικά', script: 'other' },
  { code: 'ar', name: 'Arabic', native: 'العربية', rtl: true, script: 'arabic' },
  { code: 'he', name: 'Hebrew', native: 'עברית', rtl: true, script: 'other' },
  { code: 'fa', name: 'Persian', native: 'فارسی', rtl: true, script: 'arabic' },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी', script: 'other' },
  { code: 'bn', name: 'Bengali', native: 'বাংলা', script: 'other' },
  { code: 'th', name: 'Thai', native: 'ไทย', script: 'other' },
  { code: 'ja', name: 'Japanese', native: '日本語', script: 'cjk' },
  { code: 'ko', name: 'Korean', native: '한국어', script: 'cjk' },
  { code: 'zh-Hans', name: 'Chinese (Simplified)', native: '简体中文', script: 'cjk' },
  { code: 'zh-Hant', name: 'Chinese (Traditional)', native: '繁體中文', script: 'cjk' },
];

export const SOURCE_LANGUAGES: Lang[] = [
  { code: 'ja', name: 'Japanese', native: '日本語' },
  { code: 'ko', name: 'Korean', native: '한국어' },
  { code: 'zh', name: 'Chinese', native: '中文' },
  { code: 'en', name: 'English', native: 'English' },
  { code: 'es', name: 'Spanish', native: 'Español' },
  { code: 'pt', name: 'Portuguese', native: 'Português' },
  { code: 'fr', name: 'French', native: 'Français' },
  { code: 'it', name: 'Italian', native: 'Italiano' },
  { code: 'de', name: 'German', native: 'Deutsch' },
  { code: 'id', name: 'Indonesian', native: 'Indonesia' },
  { code: 'tl', name: 'Filipino', native: 'Filipino' },
  { code: 'th', name: 'Thai', native: 'ไทย' },
  { code: 'vi', name: 'Vietnamese', native: 'Tiếng Việt' },
  { code: 'ru', name: 'Russian', native: 'Русский' },
  { code: 'ar', name: 'Arabic', native: 'العربية' },
  { code: 'tr', name: 'Turkish', native: 'Türkçe' },
];

export function langByCode(code: string): Lang {
  return TARGET_LANGUAGES.find((l) => l.code === code) || { code, name: code, native: code, script: 'latin' };
}

export function sourceLangName(code: string): string {
  const known = SOURCE_LANGUAGES.find((l) => l.code === code) || TARGET_LANGUAGES.find((l) => l.code === code);
  if (known) return known.name;
  try {
    const n = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    if (n && n !== code) return n;
  } catch {
    /* unknown code */
  }
  return code;
}

/** Primary subtag ("pt-BR" → "pt", "zh-Hans" → "zh"). */
export function baseLang(code: string): string {
  return (code || '').toLowerCase().split(/[-_]/)[0];
}

/** A detected source language that is the reading language needs no translation. */
export function sameLanguage(a: string, b: string): boolean {
  return !!a && !!b && baseLang(a) === baseLang(b);
}
