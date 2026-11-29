/** Rolling story context so consecutive pages translate consistently (names, tone). */
import type { AnalyzeContext } from '../../core/prompts';
import type { Settings } from '../../shared/settings';
import type { AnalyzeResult } from '../../shared/types';

export class StoryMemory {
  private summaries: string[] = [];
  private recent: { src: string; tr: string }[] = [];
  private names = new Map<string, string>();

  context(settings: Settings, position?: string, direction?: AnalyzeContext['direction']): AnalyzeContext {
    if (!settings.keepContext)
      return { position, direction, names: settings.glossary.filter((g) => g.src && g.tr) };
    const names = [...settings.glossary.filter((g) => g.src && g.tr)];
    for (const [src, tr] of this.names) if (!names.some((n) => n.src === src)) names.push({ src, tr });
    return {
      position,
      direction,
      names: names.slice(0, 60),
      summary: this.summaries.slice(-3).join(' '),
      recent: this.recent.slice(-10),
    };
  }

  learn(r: AnalyzeResult) {
    if (r.summary) {
      this.summaries.push(r.summary.slice(0, 240));
      if (this.summaries.length > 6) this.summaries.shift();
    }
    for (const n of r.names || []) {
      if (n.src && n.tr && n.src.length < 40) this.names.set(n.src, n.tr);
    }
    if (this.names.size > 120) {
      const first = this.names.keys().next().value;
      if (first !== undefined) this.names.delete(first);
    }
    for (const reg of r.regions) {
      if (reg.kind === 'sfx' || !reg.tr) continue;
      this.recent.push({ src: reg.src, tr: reg.tr });
    }
    if (this.recent.length > 24) this.recent.splice(0, this.recent.length - 24);
  }

  reset() {
    this.summaries = [];
    this.recent = [];
    this.names.clear();
  }

  learnedNames() {
    return [...this.names.entries()].map(([src, tr]) => ({ src, tr }));
  }
}
