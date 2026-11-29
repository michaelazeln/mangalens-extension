/**
 * Editing operations on a page document (no React here).
 */
import { normalizeRegion } from '../../core/gemini';
import { compositeAi, nearestAspect } from '../../engine/aiComposite';
import { clampRect, expandRect } from '../../engine/img';
import { makeTextObj, nominalSize } from '../../engine/styles';
import { computeLayout } from '../../engine/textRender';
import type { AnalyzeResult, RawRegion, Rect, Region, TextObj, TextStyle } from '../../shared/types';
import { escapeRegExp, uid } from '../../shared/util';
import { b64ToCanvas, canvasToB64, canvasToRgba, ctx2d, makeCanvas } from '../live/canvasUtil';
import type { LiveController } from '../live/controller';
import type { PageJob } from '../live/pageJob';

export interface Stroke {
  points: { x: number; y: number }[];
  size: number;
  hardness: number;
}

/** Rasterise strokes into an alpha mask canvas covering `bounds`. */
export function strokesToMask(strokes: Stroke[], bounds: Rect): HTMLCanvasElement {
  const c = makeCanvas(bounds.w, bounds.h);
  const ctx = ctx2d(c);
  ctx.translate(-bounds.x, -bounds.y);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of strokes) {
    ctx.save();
    const soft = Math.max(0, 1 - s.hardness) * s.size * 0.5;
    if (soft > 0.5) {
      ctx.shadowColor = '#000';
      ctx.shadowBlur = soft;
    }
    ctx.strokeStyle = '#000';
    ctx.fillStyle = '#000';
    ctx.lineWidth = Math.max(1, s.size - soft);
    if (s.points.length === 1) {
      ctx.beginPath();
      ctx.arc(s.points[0].x, s.points[0].y, Math.max(0.5, (s.size - soft) / 2), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i].x, s.points[i].y);
      ctx.stroke();
    }
    ctx.restore();
  }
  return c;
}

export function strokeBounds(strokes: Stroke[], W: number, H: number): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes)
    for (const p of s.points) {
      x0 = Math.min(x0, p.x - s.size);
      y0 = Math.min(y0, p.y - s.size);
      x1 = Math.max(x1, p.x + s.size);
      y1 = Math.max(y1, p.y + s.size);
    }
  if (!isFinite(x0)) return null;
  const r = clampRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, W, H);
  return r.w > 0 && r.h > 0 ? r : null;
}

function addCanvasPatch(job: PageJob, c: HTMLCanvasElement, r: Rect, kind: 'paint' | 'restore' | 'user-inpaint') {
  const id = uid('p');
  job.patchCanvases.set(id, c);
  job.doc!.patches.push({ id, kind, x: r.x, y: r.y, w: r.w, h: r.h });
}

export async function applyRestore(job: PageJob, strokes: Stroke[]) {
  const r = strokeBounds(strokes, job.natural.w, job.natural.h);
  if (!r || !job.doc) return;
  const bmp = await job.ensureBitmap();
  const mask = strokesToMask(strokes, r);
  const c = makeCanvas(r.w, r.h);
  const ctx = ctx2d(c);
  ctx.drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  job.pushHistory();
  addCanvasPatch(job, c, r, 'restore');
}

export async function applyPaint(job: PageJob, strokes: Stroke[], color: string) {
  const r = strokeBounds(strokes, job.natural.w, job.natural.h);
  if (!r || !job.doc) return;
  const mask = strokesToMask(strokes, r);
  const c = makeCanvas(r.w, r.h);
  const ctx = ctx2d(c);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, r.w, r.h);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  job.pushHistory();
  addCanvasPatch(job, c, r, 'paint');
}

/** Inpaint the painted mask locally (PatchMatch in the worker) or with the image model. */
export async function applyInpaint(ctl: LiveController, job: PageJob, strokes: Stroke[], engine: 'local' | 'ai') {
  const W = job.natural.w, H = job.natural.h;
  const r0 = strokeBounds(strokes, W, H);
  if (!r0 || !job.doc) return;
  const margin = Math.round(Math.max(30, Math.max(r0.w, r0.h) * 0.6));
  const R = clampRect(expandRect(r0, margin), W, H);
  const mask = strokesToMask(strokes, R);
  const md = ctx2d(mask, { willReadFrequently: true }).getImageData(0, 0, R.w, R.h).data;
  const hole = new Uint8Array(R.w * R.h);
  for (let i = 0; i < hole.length; i++) hole[i] = md[i * 4 + 3] > 40 ? 1 : 0;
  // current page without text
  const page = await job.compose(1, false);
  const cropC = makeCanvas(R.w, R.h);
  ctx2d(cropC, { willReadFrequently: true }).drawImage(page, R.x, R.y, R.w, R.h, 0, 0, R.w, R.h);
  page.width = page.height = 0;
  const localFill = async (): Promise<HTMLCanvasElement> => {
    const rgba = canvasToRgba(cropC);
    const res = await ctl.engine.request<{ w: number; h: number; data: Uint8ClampedArray }>(
      { op: 'inpaint', w: R.w, h: R.h, buffer: rgba.data.buffer as ArrayBuffer, hole, method: 'patchmatch' },
      [rgba.data.buffer as ArrayBuffer],
    );
    const c = makeCanvas(R.w, R.h);
    const id = new ImageData(new Uint8ClampedArray(res.data), R.w, R.h);
    // alpha = mask (soft edge)
    for (let i = 0; i < hole.length; i++) id.data[i * 4 + 3] = Math.min(255, md[i * 4 + 3] * 1.2);
    ctx2d(c).putImageData(id, 0, 0);
    return c;
  };
  let out: HTMLCanvasElement;
  if (engine === 'local') {
    out = await localFill();
  } else {
    // highlight the area for the model, then keep only pixels inside the mask
    const aspects = await ctl.platform.bridge.call<string[]>('gemini.aspects', {}).catch(() => ['1:1', '3:4', '4:3']);
    const asp = nearestAspect(R.w, R.h, aspects);
    const fullW = Math.max(R.w, Math.round(R.h * asp.ratio)), fullH = Math.max(R.h, Math.round(R.w / asp.ratio));
    const sc = 1024 / Math.max(fullW, fullH);
    const inp = makeCanvas(fullW * sc, fullH * sc);
    const ictx = ctx2d(inp);
    ictx.fillStyle = '#fff';
    ictx.fillRect(0, 0, inp.width, inp.height);
    const ox = ((fullW - R.w) / 2) * sc, oy = ((fullH - R.h) / 2) * sc;
    ictx.drawImage(cropC, ox, oy, R.w * sc, R.h * sc);
    const red = makeCanvas(R.w, R.h);
    const rctx = ctx2d(red);
    rctx.fillStyle = 'rgba(255,0,0,0.5)';
    rctx.fillRect(0, 0, R.w, R.h);
    rctx.globalCompositeOperation = 'destination-in';
    rctx.drawImage(mask, 0, 0);
    ictx.drawImage(red, ox, oy, R.w * sc, R.h * sc);
    const enc = await canvasToB64(inp, 'image/jpeg', 0.95);
    const prompt =
      'In this comic image, the area tinted semi-transparent red must be repainted. Remove any text, marks or objects inside it and redraw the artwork that belongs there so it continues naturally from its surroundings — line art, screentone, shading, backgrounds. The red tint must not remain. Never leave the area blank or white unless the surroundings are plain white. Keep every pixel outside the red area identical: same framing, scale, line art and tones. Output only the edited image.';
    let problem = '';
    try {
      const res = await ctl.platform.bridge.call<{ b64: string; mime: string }>('gemini.edit', { b64: enc.b64, mime: enc.mime, prompt, aspect: asp.label });
      const o = await b64ToCanvas(res.b64, res.mime);
      const k = o.width / fullW, ky = o.height / fullH;
      const aiC = makeCanvas(R.w, R.h);
      ctx2d(aiC, { willReadFrequently: true }).drawImage(o, ((fullW - R.w) / 2) * k, ((fullH - R.h) / 2) * ky, R.w * k, R.h * ky, 0, 0, R.w, R.h);
      const allowed = new Uint8Array(hole.length);
      for (let i = 0; i < hole.length; i++) allowed[i] = md[i * 4 + 3] > 10 ? 1 : 0;
      const comp = compositeAi(canvasToRgba(cropC), canvasToRgba(aiC), allowed, hole);
      if (comp.problem) problem = comp.problem;
      out = makeCanvas(R.w, R.h);
      ctx2d(out).putImageData(new ImageData(new Uint8ClampedArray(comp.patch.data), R.w, R.h), 0, 0);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'invalid_key' || code === 'quota' || code === 'no_key') throw e;
      problem = (e as Error).message || String(e);
      out = makeCanvas(1, 1);
    }
    if (problem) {
      // never erase part of the page because the image model misbehaved
      ctl.toast('warn', `AI redraw didn't fit — ${problem}. The area was rebuilt locally instead.`);
      out = await localFill();
    }
  }
  job.pushHistory();
  addCanvasPatch(job, out, R, 'user-inpaint');
}

/** Read + translate a user-drawn box and letter it. */
export async function ocrRegion(ctl: LiveController, job: PageJob, box: Rect): Promise<number> {
  const W = job.natural.w, H = job.natural.h;
  const R = clampRect(expandRect(box, Math.max(8, Math.max(box.w, box.h) * 0.06)), W, H);
  const bmp = await job.ensureBitmap();
  const sc = Math.min(3, 1024 / Math.max(R.w, R.h));
  const c = makeCanvas(R.w * sc, R.h * sc);
  const ctx = ctx2d(c);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, R.x, R.y, R.w, R.h, 0, 0, c.width, c.height);
  const enc = await canvasToB64(c, 'image/jpeg', 0.95);
  const s = ctl.settings();
  const ctxA = { ...ctl.memory.context(s), isCrop: true, sourceLang: ctl.currentSourceLang() || undefined };
  const raws: RawRegion[] = [];
  const res = await ctl.platform.bridge.stream<AnalyzeResult>(
    'gemini.analyze',
    { b64: enc.b64, mime: enc.mime, width: c.width, height: c.height, context: ctxA },
    (ev) => {
      if (ev?.type === 'region') {
        const raw = normalizeRegion({ box_2d: ev.region.box, ...ev.region });
        if (raw) raws.push(raw);
      }
    },
  );
  const list = raws.length ? raws : res.regions;
  if (!list.length) return 0;
  if (!job.doc) return 0;
  job.pushHistory();
  const regions: Region[] = [];
  for (const raw of list) {
    const [y0, x0, y1, x1] = raw.box;
    const rb = clampRect({ x: R.x + (x0 / 1000) * R.w, y: R.y + (y0 / 1000) * R.h, w: ((x1 - x0) / 1000) * R.w, h: ((y1 - y0) / 1000) * R.h }, W, H);
    // replace texts we already had inside the box
    for (const t of job.doc.texts) {
      const reg = job.doc.regions.find((x) => x.id === t.regionId);
      if (reg && overlap(reg.rawBox, rb) > 0.5) {
        reg.ignored = true;
        t.hidden = true;
      }
    }
    regions.push({
      id: uid('r'),
      kind: raw.kind,
      src: raw.src,
      tr: raw.tr,
      rawBox: rb,
      box: rb,
      vertical: !!raw.vertical,
      angle: raw.angle || 0,
      emphasis: raw.style || 'normal',
      edge: 'none',
      closed: false,
      bubble: null,
      bg: 'flat',
      fill: [255, 255, 255],
      ink: [0, 0, 0],
      cleanMethod: 'fill',
    });
  }
  job.doc.regions.push(...regions);
  await job.processRegions(regions, null, true);
  for (const r of regions) {
    const t = job.doc.texts.find((x) => x.regionId === r.id);
    if (t) t.style.size = nominalSize(W, H) * (r.emphasis === 'shout' ? 1.18 : 1);
  }
  // letter the new blocks like the rest of the page
  job.harmonize();
  job.scheduleRender(30);
  return regions.length;
}

function overlap(a: Rect, b: Rect) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  return ((x1 - x0) * (y1 - y0)) / Math.max(1, a.w * a.h);
}

/** Re-translate a single text block from its original text, keeping the page context. */
export async function retranslateText(ctl: LiveController, job: PageJob, t: TextObj): Promise<void> {
  const reg = job.doc?.regions.find((r) => r.id === t.regionId);
  const box = reg?.rawBox || { x: t.x, y: t.y, w: t.w, h: t.h };
  const n = await ocrRegion(ctl, job, box);
  if (!n) throw new Error('No text found in that area.');
}

export function newTextBox(job: PageJob, rect: Rect, ctl: LiveController): TextObj {
  const s = ctl.settings();
  const W = job.natural.w, H = job.natural.h;
  const region: Region = {
    id: uid('r'),
    kind: 'dialogue',
    src: '',
    tr: 'New text',
    rawBox: rect,
    box: rect,
    vertical: false,
    angle: 0,
    emphasis: 'normal',
    edge: 'none',
    closed: false,
    bubble: null,
    bg: 'flat',
    fill: [255, 255, 255],
    ink: [0, 0, 0],
    cleanMethod: 'none',
  };
  const t = makeTextObj(region, { rect, shape: null, glyphSize: 0 }, s, W, H);
  t.regionId = undefined;
  t.text = 'New text';
  t.style.size = nominalSize(W, H);
  t.userEdited = true;
  return t;
}

/** Current visual size of a text (after auto-fit). */
export function effectiveSize(ctl: LiveController, t: TextObj): number {
  const s = ctl.settings();
  try {
    const lay = computeLayout(t, { custom: s.customFonts, lang: s.targetLang });
    return lay.kind === 'flow' ? lay.res.size : lay.kind === 'sfx' ? lay.res.size : lay.res.size;
  } catch {
    return t.style.size;
  }
}

const STYLE_KEYS_NO_GEOMETRY: (keyof TextStyle)[] = [
  'font', 'bold', 'italic', 'caps', 'align', 'vertical', 'lineSpacing', 'letterSpacing', 'color', 'strokeColor', 'strokeWidth', 'outerStrokeColor', 'outerStrokeWidth',
  'boxMode', 'boxColor', 'boxPadding', 'boxRadius', 'opacity', 'skew', 'arc', 'shadowColor', 'shadowBlur', 'shadowX', 'shadowY', 'glowColor', 'glowSize',
];

/** Copy the look of `src` onto other texts (same family: SFX ↔ SFX, lettering ↔ lettering). */
export function applyStyleTo(ctl: LiveController, src: TextObj, scope: 'this' | 'all', job: PageJob): number {
  const jobs = scope === 'this' ? [job] : ctl.order.filter((j) => j.doc);
  const isSfx = src.kind === 'sfx';
  let n = 0;
  for (const j of jobs) {
    if (!j.doc) continue;
    j.pushHistory();
    for (const t of j.doc.texts) {
      if (t === src || (t.kind === 'sfx') !== isSfx) continue;
      for (const k of STYLE_KEYS_NO_GEOMETRY) (t.style as any)[k] = (src.style as any)[k];
      n++;
    }
    j.scheduleRender(60);
    j.scheduleSave();
  }
  return n;
}

export interface FindOptions {
  find: string;
  replace: string;
  matchCase: boolean;
  wholeWord: boolean;
  scope: 'this' | 'all';
}

function findRegex(o: FindOptions): RegExp | null {
  if (!o.find) return null;
  const body = o.wholeWord ? `\\b${escapeRegExp(o.find)}\\b` : escapeRegExp(o.find);
  return new RegExp(body, o.matchCase ? 'g' : 'gi');
}

export function findMatches(ctl: LiveController, job: PageJob, o: FindOptions): { job: PageJob; text: TextObj }[] {
  const re = findRegex(o);
  if (!re) return [];
  const jobs = o.scope === 'this' ? [job] : ctl.order.filter((j) => j.doc);
  const out: { job: PageJob; text: TextObj }[] = [];
  for (const j of jobs) for (const t of j.doc?.texts || []) if (re.test(t.text)) out.push({ job: j, text: t }), (re.lastIndex = 0);
  return out;
}

export function replaceAll(ctl: LiveController, job: PageJob, o: FindOptions): number {
  const re = findRegex(o);
  if (!re) return 0;
  const jobs = o.scope === 'this' ? [job] : ctl.order.filter((j) => j.doc);
  let n = 0;
  for (const j of jobs) {
    let changed = false;
    for (const t of j.doc?.texts || []) {
      const next = t.text.replace(re, () => {
        n++;
        return o.replace;
      });
      if (next !== t.text) {
        if (!changed) j.pushHistory();
        changed = true;
        t.text = next;
        t.userEdited = true;
      }
    }
    if (changed) {
      j.scheduleRender(60);
      j.scheduleSave();
    }
  }
  return n;
}

export function exportTexts(ctl: LiveController, scope: 'this' | 'all', job: PageJob | undefined, format: 'txt' | 'json'): Blob {
  const jobs = scope === 'this' && job ? [job] : ctl.order.filter((j) => j.doc);
  if (format === 'json') {
    const data = jobs.map((j) => ({
      page: j.index + 1,
      name: j.name,
      url: j.url,
      width: j.natural.w,
      height: j.natural.h,
      texts: (j.doc?.texts || []).filter((t) => !t.hidden).map((t) => ({ kind: t.kind, original: t.src || '', translation: t.text, box: { x: Math.round(t.x), y: Math.round(t.y), w: Math.round(t.w), h: Math.round(t.h) } })),
    }));
    return new Blob([JSON.stringify({ source: location.href, exported: new Date().toISOString(), pages: data }, null, 2)], { type: 'application/json' });
  }
  const lines: string[] = [`MangaLens export`, location.href, new Date().toLocaleString(), ''];
  for (const j of jobs) {
    lines.push(`=== Page ${j.index + 1}${j.name ? ` — ${j.name}` : ''} ===`);
    for (const t of j.doc?.texts || []) {
      if (t.hidden) continue;
      const tag = t.kind === 'dialogue' ? '' : `[${t.kind}] `;
      lines.push(`${tag}${t.text.replace(/\n/g, ' ')}`);
      if (t.src) lines.push(`    ${t.src.replace(/\n/g, ' ')}`);
    }
    lines.push('');
  }
  return new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
}

export async function insertImage(job: PageJob, file: Blob, at?: { x: number; y: number }) {
  const bmp = await createImageBitmap(file);
  const W = job.natural.w, H = job.natural.h;
  const maxW = W * 0.5;
  const k = Math.min(1, maxW / bmp.width);
  const w = bmp.width * k, h = bmp.height * k;
  const c = makeCanvas(bmp.width, bmp.height);
  ctx2d(c).drawImage(bmp, 0, 0);
  bmp.close?.();
  const id = uid('img');
  job.patchCanvases.set(id, c);
  job.pushHistory();
  const cx = at?.x ?? W / 2, cy = at?.y ?? H / 2;
  const obj = { id: uid('i'), x: Math.max(0, cx - w / 2), y: Math.max(0, cy - h / 2), w, h, rotation: 0, opacity: 1, blobId: id };
  job.doc!.images.push(obj);
  return obj;
}
