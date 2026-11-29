import type { ModelInfo } from '../shared/types';

/** Fallback lists used when the models endpoint cannot be read. */
export const FALLBACK_TEXT_MODELS = ['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-flash'];
export const FALLBACK_IMAGE_MODELS = ['gemini-3.1-flash-image', 'gemini-nano-banana-2.1', 'gemini-3.1-flash-lite-image', 'gemini-3-pro-image', 'gemini-2.5-flash-image'];

const EXCLUDE = /(tts|live|audio|embedding|embed|robotics|transcribe|computer-use|aqa|veo|lyria|imagen|deep-research|antigravity|learnlm|translate|native-audio|exp-image)/i;

export function parseVersion(id: string): number {
  const m = /gemini-(\d+(?:\.\d+)?)/i.exec(id);
  if (m) return parseFloat(m[1]);
  if (/nano-banana-(\d+(?:\.\d+)?)/i.test(id)) return 3 + parseFloat(/nano-banana-(\d+(?:\.\d+)?)/i.exec(id)![1]) / 10;
  return 0;
}

export function classifyModel(id: string, methods: string[]): ModelInfo['kind'] {
  if (!methods.includes('generateContent')) return 'other';
  if (/image|nano-banana/i.test(id)) return 'image';
  if (EXCLUDE.test(id)) return 'other';
  if (!/gemini|gemma/i.test(id)) return 'other';
  return 'text';
}

export function prettyModelName(id: string, display?: string): string {
  if (display && display.length < 40) return display;
  return id
    .replace(/^models\//, '')
    .replace(/^gemini-/, 'Gemini ')
    .replace(/-preview/, ' Preview')
    .replace(/-lite/, ' Lite')
    .replace(/-flash/, ' Flash')
    .replace(/-pro/, ' Pro')
    .replace(/-image/, ' Image')
    .replace(/-/g, ' ');
}

/** Score a text model for default selection: newest stable Flash first. */
export function textModelScore(id: string): number {
  const v = parseVersion(id);
  let s = v * 10;
  if (/flash/i.test(id) && !/lite/i.test(id)) s += 5;
  else if (/lite/i.test(id)) s += 2;
  else if (/pro/i.test(id)) s += 1; // slower
  if (/preview|exp/i.test(id)) s -= 3;
  if (/latest/i.test(id)) s -= 1;
  if (/\d{3,}/.test(id.replace(/gemini-\d+(\.\d+)?/, ''))) s -= 0.5; // dated snapshots
  if (/gemma/i.test(id)) s -= 40;
  return s;
}

export function imageModelScore(id: string): number {
  const v = parseVersion(id);
  let s = v * 10;
  if (/flash/i.test(id) && !/lite/i.test(id)) s += 6;
  if (/nano-banana/i.test(id)) s += 5;
  if (/lite/i.test(id)) s += 1;
  if (/pro/i.test(id)) s += 2;
  if (/preview|exp/i.test(id)) s -= 3;
  return s;
}

export function pickDefaultText(models: ModelInfo[]): string {
  const t = models.filter((m) => m.kind === 'text').sort((a, b) => textModelScore(b.id) - textModelScore(a.id));
  return t[0]?.id || FALLBACK_TEXT_MODELS[0];
}

/** The lightest current text model (fast mode): the newest Flash Lite, else the default. */
export function pickFastText(models: ModelInfo[]): string {
  const lite = models.filter((m) => m.kind === 'text' && /flash-lite/i.test(m.id) && !/preview|exp/i.test(m.id)).sort((a, b) => textModelScore(b.id) - textModelScore(a.id));
  const best = pickDefaultText(models);
  // (an old Lite model is not worth it next to a much newer Flash)
  return lite[0] && parseVersion(lite[0].id) >= parseVersion(best) - 0.6 ? lite[0].id : best;
}

export function pickDefaultImage(models: ModelInfo[]): string {
  const t = models.filter((m) => m.kind === 'image').sort((a, b) => imageModelScore(b.id) - imageModelScore(a.id));
  return t[0]?.id || FALLBACK_IMAGE_MODELS[0];
}

/** Supported aspect ratios for an image model. */
export function aspectsFor(id: string): string[] {
  const std = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
  if (parseVersion(id) >= 3.1 || /nano-banana/i.test(id)) return [...std, '1:4', '4:1', '1:8', '8:1'];
  return std;
}

/** Largest output size string an image model accepts (null = do not send imageSize). */
export function maxImageSize(id: string): '1K' | '2K' | null {
  if (/2\.5/.test(id)) return null;
  if (/lite/i.test(id)) return '1K';
  return '2K';
}

export type ThinkingSpec = { thinkingLevel: string } | { thinkingBudget: number } | null;

export function thinkingFor(id: string, effort: 'none' | 'low' | 'medium' | 'high', minLevel?: string): ThinkingSpec {
  const v = parseVersion(id);
  if (/image/i.test(id) || /nano-banana/i.test(id)) return null;
  if (v > 0 && v < 3) {
    if (/pro/i.test(id)) return { thinkingBudget: effort === 'none' ? 128 : effort === 'low' ? 1024 : effort === 'medium' ? 4096 : 16384 };
    if (/lite/i.test(id)) return { thinkingBudget: effort === 'none' ? 0 : effort === 'low' ? 1024 : effort === 'medium' ? 4096 : 12288 };
    return { thinkingBudget: effort === 'none' ? 0 : effort === 'low' ? 1024 : effort === 'medium' ? 4096 : 16384 };
  }
  let level = effort === 'none' ? 'minimal' : effort;
  // Flash models take "minimal" (hardly any thinking: the answer starts sooner); Pro models and
  // any model that turned it down before (learned from its error) get "low"
  if (level === 'minimal' && (minLevel === 'low' || /pro/i.test(id))) level = 'low';
  return { thinkingLevel: level };
}
