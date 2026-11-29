/**
 * The "back end" of MangaLens: network + storage services exposed to the page through a bridge.
 * The extension runs this in its background worker; the userscript runs it in-page.
 */
import { normalizeSettings, SETTINGS_KEY, type Settings } from '../shared/settings';
import type { Usage } from '../shared/types';
import { errorMessage } from '../shared/util';
import { GeminiClient, GeminiError, type AnalyzeRequest, type EditRequest, type Http, type KV } from './gemini';

export interface BinaryResult {
  b64: string;
  mime: string;
}

export interface CacheStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  stats(): Promise<{ count: number }>;
}

export interface ServiceEnv {
  http: Http;
  kv: KV;
  cache: CacheStore;
  fetchBinary(url: string, referer?: string): Promise<BinaryResult>;
  capture?(windowId?: number): Promise<string>;
  download?(b64: string, mime: string, filename: string): Promise<void>;
}

export interface UsageStats {
  day: string;
  pages: number;
  textCalls: number;
  imageCalls: number;
  prompt: number;
  output: number;
  thoughts: number;
}

export interface CallContext {
  emit(event: unknown): void;
  signal: AbortSignal;
  /** extension: sender tab info */
  tabId?: number;
  windowId?: number;
}

type Handler = (params: any, ctx: CallContext) => Promise<unknown>;

const today = () => new Date().toISOString().slice(0, 10);

export function createServices(env: ServiceEnv) {
  let usage: UsageStats | null = null;
  const loadUsage = async (): Promise<UsageStats> => {
    if (!usage) usage = (await env.kv.get<UsageStats>('ml.usage')) || null;
    if (!usage || usage.day !== today()) usage = { day: today(), pages: 0, textCalls: 0, imageCalls: 0, prompt: 0, output: 0, thoughts: 0 };
    return usage;
  };
  let usageSaveTimer: ReturnType<typeof setTimeout> | null = null;
  const bumpUsage = async (u: Usage | null, kind: 'text' | 'image' | 'page') => {
    const st = await loadUsage();
    if (kind === 'text') st.textCalls++;
    if (kind === 'image') st.imageCalls++;
    if (kind === 'page') st.pages++;
    if (u) {
      st.prompt += u.prompt;
      st.output += u.output;
      st.thoughts += u.thoughts;
    }
    if (!usageSaveTimer)
      usageSaveTimer = setTimeout(() => {
        usageSaveTimer = null;
        env.kv.set('ml.usage', usage);
      }, 800);
  };

  const getSettings = async (): Promise<Settings> => normalizeSettings(await env.kv.get(SETTINGS_KEY));
  const gemini = new GeminiClient(env.http, env.kv, getSettings, (u, _model, kind) => {
    void bumpUsage(u, kind);
  });

  const handlers: Record<string, Handler> = {
    'gemini.analyze': async (p: AnalyzeRequest, ctx) =>
      gemini.analyze(
        p,
        (region) => ctx.emit({ type: 'region', region }),
        ctx.signal,
        (e) => ctx.emit(e),
      ),
    'gemini.warm': async () => gemini.warm(),
    'gemini.checkText': async (p: { b64: string; mime: string; words: string[] }, ctx) => gemini.checkText(p, ctx.signal),
    'gemini.edit': async (p: EditRequest, ctx) => gemini.editImage(p, ctx.signal),
    'gemini.models': async (p: { force?: boolean }) => gemini.listModels(!!p?.force),
    'gemini.resolve': async () => gemini.resolveModels(),
    'gemini.test': async () => gemini.testKey(),
    'gemini.aspects': async (p: { model?: string }) => gemini.aspectsFor(p?.model),
    'image.fetch': async (p: { url: string; referer?: string }) => env.fetchBinary(p.url, p.referer),
    'tab.capture': async (_p, ctx) => {
      if (!env.capture) throw new Error('Screen capture is not available here.');
      return env.capture(ctx.windowId);
    },
    'cache.get': async (p: { key: string }) => env.cache.get(p.key),
    'cache.put': async (p: { key: string; value: unknown }) => env.cache.put(p.key, p.value),
    'cache.delete': async (p: { key: string }) => env.cache.delete(p.key),
    'cache.clear': async () => env.cache.clear(),
    'cache.stats': async () => env.cache.stats(),
    'usage.get': async () => loadUsage(),
    'usage.page': async () => bumpUsage(null, 'page'),
    download: async (p: { b64: string; mime: string; filename: string }) => {
      if (!env.download) throw new Error('downloads unavailable');
      return env.download(p.b64, p.mime, p.filename);
    },
    ping: async () => 'pong',
  };

  return {
    gemini,
    getSettings,
    async call(method: string, params: unknown, ctx: CallContext): Promise<unknown> {
      const h = handlers[method];
      if (!h) throw new Error(`Unknown method ${method}`);
      return h(params, ctx);
    },
  };
}

/** Serialisable error shape passed across the bridge. */
export function serializeError(e: unknown): { message: string; code?: string; name?: string } {
  if (e instanceof GeminiError) return { message: e.message, code: e.code, name: 'GeminiError' };
  if (e && typeof e === 'object' && (e as Error).name === 'AbortError') return { message: 'Cancelled', name: 'AbortError', code: 'cancelled' };
  return { message: errorMessage(e) };
}
