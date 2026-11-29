/** Lazy font loading through the FontFace API (bundled files or CDN in the userscript). */
import { fontById, FONTS, type CustomFontMeta, type FontDef } from '../shared/fonts';
import type { TextStyle } from '../shared/types';
import { base64ToBytes } from '../shared/util';
import type { Platform } from './platform/types';

const loaded = new Map<string, Promise<boolean>>();

function pickFace(def: FontDef, weight: number, italic: boolean) {
  let best = def.faces[0];
  let bestScore = Infinity;
  for (const f of def.faces) {
    const fItalic = f.style === 'italic';
    const score = Math.abs(f.weight - weight) + (fItalic === italic ? 0 : 1000);
    if (score < bestScore) {
      bestScore = score;
      best = f;
    }
  }
  return best;
}

export class FontManager {
  constructor(private platform: Platform, private getCustom: () => CustomFontMeta[]) {}

  ensure(fontId: string, bold: boolean, italic: boolean): Promise<boolean> {
    const custom = this.getCustom();
    const def = fontById(fontId, custom);
    const weight = bold ? def.boldWeight : def.baseWeight;
    if (def.system) return Promise.resolve(true);
    if (!def.faces.length) return this.ensureCustom(fontId, custom);
    const face = pickFace(def, weight, italic);
    const key = `${def.family}|${face.file}`;
    let p = loaded.get(key);
    if (!p) {
      p = (async () => {
        try {
          const buf = await this.platform.fontData(face.file, face.cdn);
          const ff = new FontFace(def.family, buf, { weight: String(face.weight), style: face.style || 'normal' });
          await ff.load();
          document.fonts.add(ff);
          return true;
        } catch (e) {
          console.warn('[MangaLens] font failed', face.file, e);
          loaded.delete(key);
          return false;
        }
      })();
      loaded.set(key, p);
    }
    return p;
  }

  private ensureCustom(fontId: string, custom: CustomFontMeta[]): Promise<boolean> {
    const meta = custom.find((c) => c.id === fontId);
    if (!meta) return Promise.resolve(false);
    const key = `custom|${meta.id}`;
    let p = loaded.get(key);
    if (!p) {
      p = (async () => {
        try {
          const b64 = await this.platform.storage.get<string>(meta.dataKey);
          if (!b64) return false;
          const ff = new FontFace(meta.family, base64ToBytes(b64).buffer);
          await ff.load();
          document.fonts.add(ff);
          return true;
        } catch (e) {
          console.warn('[MangaLens] custom font failed', e);
          loaded.delete(key);
          return false;
        }
      })();
      loaded.set(key, p);
    }
    return p;
  }

  async ensureStyles(styles: Pick<TextStyle, 'font' | 'bold' | 'italic'>[]): Promise<boolean> {
    const seen = new Set<string>();
    const tasks: Promise<boolean>[] = [];
    for (const s of styles) {
      const k = `${s.font}|${s.bold}|${s.italic}`;
      if (seen.has(k)) continue;
      seen.add(k);
      tasks.push(this.ensure(s.font, s.bold, s.italic));
    }
    const res = await Promise.all(tasks);
    return res.some(Boolean);
  }

  /** Preload all faces of a font (for previews in the font picker). */
  preloadAll(fontId: string) {
    const def = FONTS.find((f) => f.id === fontId);
    if (!def) return this.ensureCustom(fontId, this.getCustom());
    return Promise.all(def.faces.map((f) => this.ensure(fontId, f.weight >= 700, f.style === 'italic')));
  }
}
