/**
 * Gemini REST client (bring-your-own-key). Environment agnostic: the extension background
 * and the userscript inject their own fetch + key/value storage.
 *
 * The API surface changes over time, so every optional request field has a fallback path that
 * is learned per model (stored in `caps`) after a 400 response names the offending field.
 */
import type { Settings } from '../shared/settings';
import type { AnalyzeResult, LetterFont, ModelInfo, RawRegion, RegionKind, Usage } from '../shared/types';
import { AbortError, sleep } from '../shared/util';
import { parseJsonLoose, RegionStreamParser } from './jsonStream';
import { aspectsFor, classifyModel, FALLBACK_IMAGE_MODELS, FALLBACK_TEXT_MODELS, maxImageSize, pickDefaultImage, pickDefaultText, pickFastText, prettyModelName, thinkingFor } from './models';
import { analyzeSchema, buildSystemPrompt, buildUserPrompt, LETTER_FONTS, REGION_KINDS, type AnalyzeContext } from './prompts';

export interface Http {
  fetch(url: string, init: RequestInit & { stream?: boolean }): Promise<Response>;
}

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

interface ModelCaps {
  schema?: 'jsonSchema' | 'responseFormat' | 'mimeOnly';
  minLevel?: 'minimal' | 'low';
  noThinking?: boolean;
  noMediaRes?: boolean;
  noSafety?: boolean;
  imageCfg?: 'imageConfig' | 'responseFormat' | 'none';
  modalities?: 'image' | 'textImage';
  noImageSize?: boolean;
  noStream?: boolean;
}

export class GeminiError extends Error {
  constructor(
    message: string,
    public code: 'invalid_key' | 'quota' | 'rate' | 'model' | 'blocked' | 'network' | 'server' | 'bad_request' | 'empty' | 'no_key' | 'cancelled',
    public status = 0,
    public retryAfterMs = 0,
  ) {
    super(message);
    this.name = 'GeminiError';
  }
}

const SAFETY_OFF = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'].map((category) => ({
  category,
  threshold: 'BLOCK_NONE',
}));

export interface AnalyzeRequest {
  b64: string;
  mime: string;
  width: number;
  height: number;
  context: AnalyzeContext;
  /** override model (e.g. crop OCR) */
  model?: string;
}

export interface EditRequest {
  b64: string;
  mime: string;
  prompt: string;
  aspect?: string;
  /** request a larger output (2K) when the model supports it */
  large?: boolean;
  model?: string;
}

export interface ModelsCache {
  ts: number;
  base: string;
  keyHash: string;
  models: ModelInfo[];
}

/** Stream events besides regions: the page language, and the end of the regions list. */
export type AnalyzeEvent = { type: 'lang'; lang: string } | { type: 'regionsDone' };

interface StreamResult {
  text: string;
  usage?: Usage;
  blocked?: string;
}

/** Most text blocks a single image can sensibly have; more means the model is looping. */
const MAX_REGIONS = 160;

export class GeminiClient {
  private capsCache: Record<string, ModelCaps> | null = null;
  /** recent times (ms) from request to first text block, for the stall backup */
  private ttfts: number[] = [];
  private lastRateLimit = 0;
  private warmAt = 0;

  constructor(
    private http: Http,
    private kv: KV,
    private settings: () => Promise<Settings>,
    private onUsage?: (u: Usage, model: string, kind: 'text' | 'image') => void,
  ) {}

  // ------------------------------------------------------------------ infrastructure
  private async caps(model: string): Promise<ModelCaps> {
    if (!this.capsCache) this.capsCache = (await this.kv.get<Record<string, ModelCaps>>('ml.caps')) || {};
    return this.capsCache[model] || (this.capsCache[model] = {});
  }

  private async saveCaps() {
    if (this.capsCache) await this.kv.set('ml.caps', this.capsCache);
  }

  private url(s: Settings, path: string) {
    return `${s.apiBase.replace(/\/+$/, '')}/v1beta/${path}`;
  }

  private headers(s: Settings): Record<string, string> {
    return { 'Content-Type': 'application/json', 'x-goog-api-key': s.apiKey.trim() };
  }

  private async errorFrom(res: Response): Promise<GeminiError> {
    let body: any = null;
    let text = '';
    try {
      text = await res.text();
      body = JSON.parse(text);
    } catch {
      /* not json */
    }
    const err = body?.error || {};
    const msg: string = err.message || text || res.statusText || `HTTP ${res.status}`;
    const status: string = err.status || '';
    let retry = 0;
    const ra = res.headers.get('retry-after');
    if (ra && !isNaN(+ra)) retry = +ra * 1000;
    for (const d of err.details || []) {
      if (d['@type']?.includes('RetryInfo') && d.retryDelay) retry = parseFloat(String(d.retryDelay)) * 1000;
    }
    if (res.status === 400 && /api key not valid|API_KEY_INVALID/i.test(msg)) return new GeminiError('Your Gemini API key is not valid.', 'invalid_key', 400);
    if (res.status === 401 || res.status === 403) {
      if (/api key|permission|unregistered/i.test(msg)) return new GeminiError(`Gemini refused the key: ${msg}`, 'invalid_key', res.status);
      return new GeminiError(msg, 'model', res.status);
    }
    if (res.status === 404) return new GeminiError(`Model not available: ${msg}`, 'model', 404);
    if (res.status === 429) {
      const daily = /per day|daily|quota exceeded for metric.*per_day|limit: 0/i.test(msg);
      return new GeminiError(daily ? `Gemini quota exhausted: ${msg}` : 'Gemini rate limit reached — slowing down.', daily ? 'quota' : 'rate', 429, retry || 4000);
    }
    if (res.status >= 500) return new GeminiError(`Gemini server error (${res.status}): ${msg}`, 'server', res.status, retry || 1500);
    void status;
    return new GeminiError(msg, 'bad_request', res.status);
  }

  /** Adapt request caps from a 400 message; returns true when a retry makes sense. */
  private adapt(c: ModelCaps, msg: string, kind: 'text' | 'image'): boolean {
    const m = msg.toLowerCase();
    if (kind === 'text') {
      if (/thinking/.test(m)) {
        if (!c.minLevel || c.minLevel === 'minimal') {
          if (/minimal|level/.test(m)) {
            c.minLevel = 'low';
            return true;
          }
        }
        if (!c.noThinking) {
          c.noThinking = true;
          return true;
        }
      }
      if (/response_?json_?schema|responsejsonschema|response_?schema/.test(m) || (/unknown name/.test(m) && /schema/.test(m))) {
        if (!c.schema || c.schema === 'jsonSchema') c.schema = 'responseFormat';
        else if (c.schema === 'responseFormat') c.schema = 'mimeOnly';
        else return false;
        return true;
      }
      if (/response_?format|responseformat/.test(m) && c.schema === 'responseFormat') {
        c.schema = 'mimeOnly';
        return true;
      }
      if (/media_?resolution|mediaresolution/.test(m) && !c.noMediaRes) {
        c.noMediaRes = true;
        return true;
      }
      if (/response_?mime_?type|mime type/.test(m) && c.schema !== 'mimeOnly') {
        c.schema = 'mimeOnly';
        return true;
      }
    } else {
      if (/response_?modalities|modalit/.test(m)) {
        c.modalities = c.modalities === 'textImage' ? 'image' : 'textImage';
        return true;
      }
      if (/image_?size|imagesize/.test(m) && !c.noImageSize) {
        c.noImageSize = true;
        return true;
      }
      if (/image_?config|imageconfig|aspect/.test(m)) {
        if (!c.imageCfg || c.imageCfg === 'imageConfig') c.imageCfg = 'responseFormat';
        else if (c.imageCfg === 'responseFormat') c.imageCfg = 'none';
        else return false;
        return true;
      }
    }
    if (/safety/.test(m) && !c.noSafety) {
      c.noSafety = true;
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ models
  async listModels(force = false): Promise<ModelInfo[]> {
    const s = await this.settings();
    if (!s.apiKey) throw new GeminiError('Add your Gemini API key first.', 'no_key');
    const keyHash = String(s.apiKey.length) + s.apiKey.slice(-4);
    const cached = await this.kv.get<ModelsCache>('ml.models');
    if (!force && cached && cached.base === s.apiBase && cached.keyHash === keyHash && Date.now() - cached.ts < 12 * 3600e3) return cached.models;
    const models: ModelInfo[] = [];
    let pageToken = '';
    for (let page = 0; page < 5; page++) {
      const res = await this.http.fetch(this.url(s, `models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`), {
        method: 'GET',
        headers: { 'x-goog-api-key': s.apiKey.trim() },
      });
      if (!res.ok) throw await this.errorFrom(res);
      const j: any = await res.json();
      for (const m of j.models || []) {
        const id = String(m.name || '').replace(/^models\//, '');
        const methods: string[] = m.supportedGenerationMethods || m.supportedActions || [];
        models.push({
          id,
          label: prettyModelName(id, m.displayName),
          methods,
          inputLimit: m.inputTokenLimit,
          outputLimit: m.outputTokenLimit,
          thinking: !!m.thinking,
          kind: classifyModel(id, methods),
        });
      }
      pageToken = j.nextPageToken || '';
      if (!pageToken) break;
    }
    await this.kv.set('ml.models', { ts: Date.now(), base: s.apiBase, keyHash, models } satisfies ModelsCache);
    return models;
  }

  async resolveModels(): Promise<{ text: string; image: string }> {
    const s = await this.settings();
    let text = s.model, image = s.imageModel;
    if (!text || !image) {
      let models: ModelInfo[] = [];
      try {
        models = await this.listModels();
      } catch {
        models = [];
      }
      if (!text) text = models.length ? (s.speed === 'fast' ? pickFastText(models) : pickDefaultText(models)) : FALLBACK_TEXT_MODELS[0];
      if (!image) image = models.length ? pickDefaultImage(models) : FALLBACK_IMAGE_MODELS[0];
    }
    return { text, image };
  }

  async testKey(): Promise<{ ok: boolean; message: string; text?: string; image?: string }> {
    try {
      const models = await this.listModels(true);
      const text = pickDefaultText(models);
      const image = pickDefaultImage(models);
      const nText = models.filter((m) => m.kind === 'text').length;
      return { ok: true, message: `Key works — ${nText} text models available.`, text, image };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Open the HTTPS connection to the API ahead of the first page (TLS + HTTP/2 setup is a few
   * hundred milliseconds that would otherwise be added to the first translation).
   */
  async warm(): Promise<void> {
    const s = await this.settings();
    if (!s.apiKey || Date.now() - this.warmAt < 45000) return;
    this.warmAt = Date.now();
    try {
      await this.http.fetch(this.url(s, 'models?pageSize=1'), { method: 'GET', headers: { 'x-goog-api-key': s.apiKey.trim() } });
    } catch {
      /* best effort */
    }
  }

  /**
   * Keeps page requests under the key's rate limit. A refusal halves how many run at once and
   * holds new ones back for as long as Google asks; steady success lets one more through at a
   * time. Without this every waiting page would retry at once and be refused again.
   */
  private pacing = { cap: Infinity, active: 0, until: 0, good: 0, strikes: 0 };
  private async pace(signal?: AbortSignal): Promise<(ok: boolean, retryMs?: number) => void> {
    const p = this.pacing;
    while (p.active >= p.cap || Date.now() < p.until) {
      if (signal?.aborted) throw new AbortError();
      await sleep(Math.max(60, Math.min(500, p.until - Date.now())) + Math.random() * 120);
    }
    p.active++;
    let settled = false;
    return (ok, retryMs = 0) => {
      if (settled) return;
      settled = true;
      const running = p.active--;
      if (retryMs) {
        p.cap = Math.max(1, Math.floor(Math.min(p.cap, running) / 2));
        p.strikes = Math.min(5, p.strikes + 1);
        p.until = Math.max(p.until, Date.now() + Math.min(30000, retryMs * 2 ** (p.strikes - 1)));
        p.good = 0;
      } else if (ok) {
        p.strikes = 0;
        if (p.cap !== Infinity && ++p.good >= 3 && Date.now() - this.lastRateLimit > 15000) {
          p.good = 0;
          p.cap = p.cap >= 6 ? Infinity : p.cap + 1;
        }
      }
    };
  }

  /** How long to wait for the first text block before sending a backup request. */
  private hedgeDelay(s: Settings): number {
    if (s.reasoning !== 'none') return Infinity; // thinking delays the first block on purpose
    if (Date.now() - this.lastRateLimit < 120000) return Infinity; // don't add load while rate limited
    const t = this.ttfts.slice().sort((a, b) => a - b);
    const median = t.length ? t[t.length >> 1] : 2500;
    return Math.min(14000, Math.max(6000, median * 2.6));
  }

  // ------------------------------------------------------------------ analysis
  async analyze(req: AnalyzeRequest, onRegion: (r: RawRegion) => void, signal?: AbortSignal, onEvent?: (e: AnalyzeEvent) => void): Promise<AnalyzeResult> {
    const s = await this.settings();
    if (!s.apiKey) throw new GeminiError('Add your Gemini API key in MangaLens → Bring your own key.', 'no_key');
    const model = req.model || (await this.resolveModels()).text;
    const caps = await this.caps(model);
    const system = buildSystemPrompt(s);
    const user = buildUserPrompt(s, req.context);

    let attempt = 0;
    let adapted = 0;
    const emitted: RawRegion[] = [];
    let lang = '';
    let regionsDoneSent = false;
    const event = (e: AnalyzeEvent) => {
      if (e.type === 'lang') {
        if (lang) return;
        lang = e.lang;
      } else {
        if (regionsDoneSent) return;
        regionsDoneSent = true;
      }
      onEvent?.(e);
    };
    for (;;) {
      if (signal?.aborted) throw new AbortError();
      const body = this.analyzeBody(s, model, caps, req, system, user);
      const done = await this.pace(signal);
      try {
        const res = await this.streamWithBackup(
          s,
          model,
          body,
          caps,
          signal,
          (obj) => {
            const r = normalizeRegion(obj);
            if (!r) return;
            emitted.push(r);
            onRegion(r);
          },
          event,
        );
        const parsed = parseJsonLoose(res.text) as any;
        let regions: RawRegion[] = [];
        let names: { src: string; tr: string }[] = [];
        let summary = '';
        if (parsed && typeof parsed === 'object') {
          const arr = Array.isArray(parsed) ? parsed : parsed.regions;
          if (Array.isArray(arr)) regions = arr.map(normalizeRegion).filter(Boolean) as RawRegion[];
          if (!Array.isArray(parsed)) {
            if (Array.isArray(parsed.names)) names = parsed.names.filter((n: any) => n && n.src && n.tr).map((n: any) => ({ src: String(n.src), tr: String(n.tr) }));
            if (typeof parsed.summary === 'string') summary = parsed.summary;
            if (typeof parsed.lang === 'string') event({ type: 'lang', lang: parsed.lang });
          }
        }
        if (regions.length > MAX_REGIONS) regions = regions.slice(0, MAX_REGIONS);
        if (!regions.length && emitted.length) regions = emitted.slice();
        // announce any regions the streaming pass missed (e.g. non-streaming fallback)
        if (regions.length > emitted.length) for (const r of regions.slice(emitted.length)) onRegion(r);
        event({ type: 'regionsDone' });
        if (res.blocked && !regions.length) throw new GeminiError(`Gemini blocked this page (${res.blocked}).`, 'blocked');
        if (res.usage) this.onUsage?.(res.usage, model, 'text');
        done(true);
        return { regions, names, summary, usage: res.usage, model, lang };
      } catch (e) {
        done(false, e instanceof GeminiError && e.code === 'rate' ? e.retryAfterMs || 1000 : 0);
        if (signal?.aborted) throw new AbortError();
        if (!(e instanceof GeminiError)) {
          if (attempt++ < 2) {
            await sleep(800 * attempt);
            continue;
          }
          throw new GeminiError(`Network error talking to Gemini: ${e instanceof Error ? e.message : e}`, 'network');
        }
        if (e.code === 'bad_request' && adapted < 4 && this.adapt(caps, e.message, 'text')) {
          adapted++;
          await this.saveCaps();
          continue;
        }
        if (e.code === 'rate') this.lastRateLimit = Date.now();
        // part of the page already arrived: keep it rather than starting over
        if (emitted.length && regionsDoneSent) return { regions: emitted.slice(), names: [], summary: '', model, lang };
        // a rate limit is not the page's fault: pace() slows everything down, so keep trying
        if ((e.code === 'rate' && attempt < 12) || (e.code === 'server' && attempt < 5)) {
          attempt++;
          if (e.code === 'server') await sleep(Math.min(30000, (e.retryAfterMs || 1000) * attempt + Math.random() * 400));
          continue;
        }
        throw e;
      }
    }
  }

  private analyzeBody(s: Settings, model: string, caps: ModelCaps, req: AnalyzeRequest, system: string, user: string) {
    const imagePart: any = { inlineData: { mimeType: req.mime, data: req.b64 } };
    if (s.detectQuality === 'ultra' && !caps.noMediaRes) imagePart.mediaResolution = { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' };
    // a dense page is ~3-5k tokens; a cap stops a looping answer from taking minutes
    const gen: any = { maxOutputTokens: 8192 };
    const schemaMode = caps.schema || 'jsonSchema';
    if (schemaMode === 'jsonSchema') {
      gen.responseMimeType = 'application/json';
      gen.responseJsonSchema = analyzeSchema(s);
    } else if (schemaMode === 'responseFormat') {
      gen.responseFormat = { text: { mimeType: 'application/json', schema: analyzeSchema(s) } };
    } else {
      gen.responseMimeType = 'application/json';
    }
    if (!caps.noThinking) {
      const t = thinkingFor(model, s.reasoning, caps.minLevel);
      if (t) gen.thinkingConfig = t;
    }
    if (!caps.noMediaRes && s.detectQuality !== 'ultra') gen.mediaResolution = s.detectQuality === 'standard' || s.speed === 'fast' ? 'MEDIA_RESOLUTION_MEDIUM' : 'MEDIA_RESOLUTION_HIGH';
    if (/gemini-(1|2)\./.test(model)) gen.temperature = 0.3;
    let sys = system;
    if (schemaMode === 'mimeOnly')
      sys +=
        s.speed === 'fast'
          ? '\n\nReturn JSON exactly in this shape: {"lang":"ja","regions":[{"box_2d":[ymin,xmin,ymax,xmax],"kind":"dialogue","tr":"...","vertical":true,"style":"shout"}],"names":[{"src":"...","tr":"..."}]}'
          : '\n\nReturn JSON exactly in this shape: {"lang":"ja","regions":[{"box_2d":[ymin,xmin,ymax,xmax],"kind":"dialogue","src":"...","tr":"...","vertical":true,"style":"shout"}],"names":[{"src":"...","tr":"..."}],"summary":"..."}';
    const body: any = {
      systemInstruction: { parts: [{ text: sys }] },
      contents: [{ role: 'user', parts: [imagePart, { text: user }] }],
      generationConfig: gen,
    };
    if (!caps.noSafety) body.safetySettings = SAFETY_OFF;
    return body;
  }

  /**
   * Run the request; if no text block has arrived after a while (an overloaded server can take
   * 10-20 s to start answering), send one identical backup request and keep whichever answers
   * first. Only the winner's output is used.
   */
  private streamWithBackup(
    s: Settings,
    model: string,
    body: unknown,
    caps: ModelCaps,
    signal: AbortSignal | undefined,
    onObject: (o: unknown) => void,
    onEvent: (e: AnalyzeEvent) => void,
  ): Promise<StreamResult> {
    const delay = this.hedgeDelay(s);
    return new Promise<StreamResult>((resolve, reject) => {
      const ctrls: AbortController[] = [];
      let winner = -1;
      let settled = false;
      let running = 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        // whatever is still running lost the race
        ctrls.forEach((c, i) => i !== winner && c.abort());
        fn();
      };
      const onAbort = () => ctrls.forEach((c) => c.abort());
      signal?.addEventListener('abort', onAbort, { once: true });
      const launch = (idx: number) => {
        const ac = new AbortController();
        ctrls[idx] = ac;
        running++;
        const started = Date.now();
        const claim = () => {
          if (winner === -1) {
            winner = idx;
            ctrls.forEach((c, i) => i !== idx && c.abort());
            // how long a healthy answer takes to start, measured per attempt
            this.ttfts.push(Date.now() - started);
            if (this.ttfts.length > 20) this.ttfts.shift();
          }
          return winner === idx;
        };
        this.callStream(s, model, body, caps, ac.signal, (o) => claim() && onObject(o), (e) => (e.type === 'lang' ? (winner === -1 || winner === idx) && onEvent(e) : claim() && onEvent(e)))
          .then(
            (res) => {
              running--;
              if (winner === -1) winner = idx;
              if (winner === idx) finish(() => resolve(res));
            },
            (e) => {
              running--;
              // the answer we were using broke off, or nothing else is left to wait for
              if (winner === idx || (winner === -1 && running === 0)) finish(() => reject(signal?.aborted ? new AbortError() : e));
            },
          );
      };
      launch(0);
      if (isFinite(delay))
        timer = setTimeout(() => {
          timer = null;
          if (!settled && winner === -1 && running > 0) launch(1);
        }, delay);
    });
  }

  private async callStream(
    s: Settings,
    model: string,
    body: unknown,
    caps: ModelCaps,
    signal: AbortSignal | undefined,
    onObject: (o: unknown) => void,
    onEvent?: (e: AnalyzeEvent) => void,
  ): Promise<StreamResult> {
    const parser = new RegionStreamParser();
    let usage: Usage | undefined;
    let blocked: string | undefined;
    let finish = '';
    let objects = 0;
    let langSent = false, closedSent = false;
    const seen = new Map<string, number>();
    let runaway = false;
    const handleChunk = (j: any) => {
      if (j?.promptFeedback?.blockReason) blocked = j.promptFeedback.blockReason;
      const cand = j?.candidates?.[0];
      if (cand?.finishReason) finish = cand.finishReason;
      for (const p of cand?.content?.parts || []) {
        if (p.thought) continue;
        if (typeof p.text !== 'string' || runaway) continue;
        for (const o of parser.push(p.text)) {
          // a model stuck repeating the same block (or listing hundreds) is cut off
          const key = JSON.stringify([(o as any)?.box_2d, (o as any)?.tr]);
          const n = (seen.get(key) || 0) + 1;
          seen.set(key, n);
          if (n >= 3 || ++objects > MAX_REGIONS) {
            runaway = true;
            break;
          }
          onObject(o);
        }
        if (parser.lang && !langSent) {
          langSent = true;
          onEvent?.({ type: 'lang', lang: parser.lang });
        }
        if (parser.regionsClosed && !closedSent) {
          closedSent = true;
          onEvent?.({ type: 'regionsDone' });
        }
      }
      if (j?.usageMetadata) {
        const u = j.usageMetadata;
        usage = {
          prompt: u.promptTokenCount || 0,
          output: u.candidatesTokenCount || 0,
          thoughts: u.thoughtsTokenCount || 0,
          total: u.totalTokenCount || 0,
        };
      }
    };
    if (!caps.noStream) {
      const res = await this.http.fetch(this.url(s, `models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`), {
        method: 'POST',
        headers: this.headers(s),
        body: JSON.stringify(body),
        signal,
        stream: true,
      });
      if (!res.ok) throw await this.errorFrom(res);
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          if (runaway) {
            reader.cancel().catch(() => {});
            break;
          }
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx: number;
          while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
            const evt = buf.slice(0, idx);
            buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
            const data = evt
              .split(/\r?\n/)
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trimStart())
              .join('\n');
            if (!data || data === '[DONE]') continue;
            try {
              handleChunk(JSON.parse(data));
            } catch {
              /* partial / keepalive */
            }
          }
        }
        if (buf.trim().startsWith('data:')) {
          try {
            handleChunk(JSON.parse(buf.trim().slice(5)));
          } catch {
            /* ignore */
          }
        }
      } else {
        // environment without streaming bodies: SSE text in one go
        const txt = await res.text();
        for (const evt of txt.split(/\r?\n\r?\n/)) {
          const data = evt
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          try {
            handleChunk(JSON.parse(data));
          } catch {
            /* ignore */
          }
        }
      }
    } else {
      const res = await this.http.fetch(this.url(s, `models/${encodeURIComponent(model)}:generateContent`), {
        method: 'POST',
        headers: this.headers(s),
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw await this.errorFrom(res);
      handleChunk(await res.json());
    }
    if (finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT' || finish === 'BLOCKLIST') blocked = blocked || finish;
    if (!parser.fullText.trim() && !blocked) throw new GeminiError(`Gemini returned an empty response${finish ? ` (${finish})` : ''}.`, finish === 'MAX_TOKENS' ? 'empty' : 'server', 500, 1200);
    return { text: parser.fullText, usage, blocked };
  }

  // ------------------------------------------------------------------ image editing
  async editImage(req: EditRequest, signal?: AbortSignal): Promise<{ b64: string; mime: string }> {
    const s = await this.settings();
    if (!s.apiKey) throw new GeminiError('Add your Gemini API key first.', 'no_key');
    const model = req.model || (await this.resolveModels()).image;
    const caps = await this.caps(model);
    let attempt = 0, adapted = 0;
    for (;;) {
      if (signal?.aborted) throw new AbortError();
      const gen: any = {};
      gen.responseModalities = caps.modalities === 'textImage' ? ['TEXT', 'IMAGE'] : ['IMAGE'];
      const cfg: any = {};
      if (req.aspect) cfg.aspectRatio = req.aspect;
      const size = maxImageSize(model);
      if (req.large && size && !caps.noImageSize) cfg.imageSize = size;
      const mode = caps.imageCfg || 'imageConfig';
      if (Object.keys(cfg).length) {
        if (mode === 'imageConfig') gen.imageConfig = cfg;
        else if (mode === 'responseFormat') gen.responseFormat = { image: cfg };
      }
      const body: any = {
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: req.mime, data: req.b64 } }, { text: req.prompt }] }],
        generationConfig: gen,
      };
      if (!caps.noSafety) body.safetySettings = SAFETY_OFF;
      try {
        const res = await this.http.fetch(this.url(s, `models/${encodeURIComponent(model)}:generateContent`), {
          method: 'POST',
          headers: this.headers(s),
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) throw await this.errorFrom(res);
        const j: any = await res.json();
        if (j?.usageMetadata) {
          const u = j.usageMetadata;
          this.onUsage?.({ prompt: u.promptTokenCount || 0, output: u.candidatesTokenCount || 0, thoughts: u.thoughtsTokenCount || 0, total: u.totalTokenCount || 0 }, model, 'image');
        }
        const parts = j?.candidates?.[0]?.content?.parts || [];
        for (const p of parts) {
          const d = p.inlineData || p.inline_data;
          if (d?.data && !p.thought) return { b64: d.data, mime: d.mimeType || d.mime_type || 'image/png' };
        }
        const reason = j?.promptFeedback?.blockReason || j?.candidates?.[0]?.finishReason || 'no image returned';
        throw new GeminiError(`Image model returned no image (${reason}).`, /SAFETY|PROHIBITED|BLOCK/i.test(reason) ? 'blocked' : 'empty');
      } catch (e) {
        if (signal?.aborted) throw new AbortError();
        if (!(e instanceof GeminiError)) {
          if (attempt++ < 2) {
            await sleep(1000 * attempt);
            continue;
          }
          throw new GeminiError(`Network error talking to Gemini: ${e instanceof Error ? e.message : e}`, 'network');
        }
        if (e.code === 'bad_request' && adapted < 4 && this.adapt(caps, e.message, 'image')) {
          adapted++;
          await this.saveCaps();
          continue;
        }
        if ((e.code === 'rate' || e.code === 'server' || e.code === 'empty') && attempt < 3) {
          attempt++;
          await sleep(Math.min(30000, (e.retryAfterMs || 1500) * attempt));
          continue;
        }
        throw e;
      }
    }
  }

  /**
   * Is each of `words` clearly lettered in the image? Used to confirm that the image model really
   * drew English sound effects before our own lettering is hidden. Any failure counts as "no".
   */
  async checkText(req: { b64: string; mime: string; words: string[] }, signal?: AbortSignal): Promise<boolean[]> {
    const s = await this.settings();
    if (!s.apiKey || !req.words.length) return req.words.map(() => false);
    const model = (await this.resolveModels()).text;
    const caps = await this.caps(model);
    const gen: any = { maxOutputTokens: 256, responseMimeType: 'application/json' };
    if ((caps.schema || 'jsonSchema') === 'jsonSchema') gen.responseJsonSchema = { type: 'object', properties: { found: { type: 'array', items: { type: 'boolean' } } }, required: ['found'] };
    if (!caps.noThinking) {
      const t = thinkingFor(model, 'none', caps.minLevel);
      if (t) gen.thinkingConfig = t;
    }
    const body: any = {
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: req.mime, data: req.b64 } },
            {
              text: `For each of these sound effects, is it clearly written in this image in English letters (hand-lettered is fine)? ${JSON.stringify(req.words)}. Answer as {"found": [one boolean per sound effect, in order]}.`,
            },
          ],
        },
      ],
      generationConfig: gen,
    };
    if (!caps.noSafety) body.safetySettings = SAFETY_OFF;
    try {
      const res = await this.http.fetch(this.url(s, `models/${encodeURIComponent(model)}:generateContent`), { method: 'POST', headers: this.headers(s), body: JSON.stringify(body), signal });
      if (!res.ok) return req.words.map(() => false);
      const j: any = await res.json();
      const text = (j?.candidates?.[0]?.content?.parts || []).filter((p: any) => !p.thought && typeof p.text === 'string').map((p: any) => p.text).join('');
      const parsed = parseJsonLoose(text) as { found?: unknown[] } | null;
      const found = Array.isArray(parsed?.found) ? parsed!.found : [];
      return req.words.map((_, i) => found[i] === true);
    } catch {
      return req.words.map(() => false);
    }
  }

  async aspectsFor(model?: string): Promise<string[]> {
    const m = model || (await this.resolveModels()).image;
    return aspectsFor(m);
  }
}

export function normalizeRegion(o: any): RawRegion | null {
  if (!o || typeof o !== 'object') return null;
  const b = o.box_2d || o.box || o.bbox;
  if (!Array.isArray(b) || b.length < 4) return null;
  let [y0, x0, y1, x1] = b.slice(0, 4).map((v: unknown) => Math.max(0, Math.min(1000, Number(v) || 0)));
  if (y1 < y0) [y0, y1] = [y1, y0];
  if (x1 < x0) [x0, x1] = [x1, x0];
  if (y1 - y0 < 2 || x1 - x0 < 2) return null;
  const kind: RegionKind = (REGION_KINDS as readonly string[]).includes(o.kind) ? o.kind : o.kind === 'speech' ? 'dialogue' : o.kind === 'caption' ? 'narration' : 'dialogue';
  const src = String(o.src ?? o.text ?? '').trim();
  const tr = String(o.tr ?? o.translation ?? '').trim();
  if (!tr && !src) return null;
  return {
    box: [y0, x0, y1, x1],
    kind,
    src,
    tr: tr || src,
    vertical: !!o.vertical,
    angle: Number.isFinite(+o.angle) ? Math.max(-90, Math.min(90, +o.angle)) : 0,
    style: o.style === 'shout' || o.style === 'whisper' ? o.style : 'normal',
    edge: ['top', 'bottom', 'both'].includes(o.edge) ? o.edge : 'none',
    ...((LETTER_FONTS as readonly string[]).includes(o.font) ? { font: o.font as LetterFont } : {}),
  };
}
