/**
 * Image-model passes: repainting art under sound effects (hybrid / AI mode) and colorizing.
 */
import { compositeAi, findShift, hasNewLettering, nearestAspect, warpImage, findAlignment } from '../../engine/aiComposite';
import { clampRect, dilate, expandRect, rectUnion, type RGBAImage } from '../../engine/img';
import { colorizePrompt, letteringPrompt, sfxRemovalPrompt } from '../../core/prompts';
import type { Rect, Region } from '../../shared/types';
import { AbortError, isAbort } from '../../shared/util';
import { b64ToCanvas, canvasToB64, canvasToRgba, ctx2d, makeCanvas } from './canvasUtil';
import type { PageJob, Svc } from './pageJob';

interface Cluster {
  regions: Region[];
  rect: Rect;
}

function clusterRegions(regions: Region[], w: number, h: number): Cluster[] {
  const clusters: Cluster[] = [];
  for (const r of regions) {
    const grow = Math.max(r.rawBox.w, r.rawBox.h) * 0.25 + 12;
    const rr = expandRect(r.rawBox, grow);
    let merged: Cluster | null = null;
    for (const c of clusters) {
      const ix = Math.max(c.rect.x, rr.x) < Math.min(c.rect.x + c.rect.w, rr.x + rr.w);
      const iy = Math.max(c.rect.y, rr.y) < Math.min(c.rect.y + c.rect.h, rr.y + rr.h);
      if (ix && iy) {
        merged = c;
        break;
      }
    }
    if (merged) {
      merged.regions.push(r);
      merged.rect = rectUnion(merged.rect, rr);
    } else clusters.push({ regions: [r], rect: rr });
  }
  return clusters.map((c) => ({ ...c, rect: clampRect(c.rect, w, h) }));
}

/** Grow `r` to the aspect ratio `ratio` inside the image; returns the crop and any padding. */
function fitAspect(r: Rect, ratio: number, W: number, H: number): { crop: Rect; padW: number; padH: number } {
  let { x, y, w, h } = r;
  if (w / h < ratio) {
    const nw = h * ratio;
    x -= (nw - w) / 2;
    w = nw;
  } else {
    const nh = w / ratio;
    y -= (nh - h) / 2;
    h = nh;
  }
  // shift inside the image, then clamp
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x + w > W) x = Math.max(0, W - w);
  if (y + h > H) y = Math.max(0, H - h);
  const crop = clampRect({ x, y, w, h }, W, H);
  // padding needed when the image is too small in one dimension
  const padW = Math.max(0, Math.round(crop.h * ratio - crop.w));
  const padH = Math.max(0, Math.round(crop.w / ratio - crop.h));
  return { crop, padW, padH };
}

export async function redrawPage(job: PageJob, svc: Svc, signal?: AbortSignal): Promise<number> {
  const doc = job.doc;
  if (!doc) return 0;
  const s = svc.settings();
  const todo = doc.regions.filter((r) => r.redraw === 'pending' && !r.ignored);
  if (!todo.length) return 0;
  const { w: W, h: H } = job.natural;
  const clusters = clusterRegions(todo, W, H)
    .sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h)
    .slice(0, 5);
  // regions not covered by the first clusters get the best local inpainting instead (they were
  // filled with a quick placeholder while waiting for the redraw)
  const skipped = todo.filter((r) => !clusters.some((c) => c.regions.includes(r)));
  for (const r of skipped) r.redraw = 'skipped';
  if (skipped.length) void job.upgradeLocal(skipped.map((r) => r.id)).catch(() => {});
  let done = 0;
  let warned = false;
  job.redrawPending = clusters.length;
  job.setStatus('redrawing', `Redrawing art (0/${clusters.length})`, 0);
  const aspects = await svc.platform.bridge.call<string[]>('gemini.aspects', {}).catch(() => ['1:1', '3:4', '4:3', '9:16', '16:9']);
  await Promise.all(
    clusters.map(async (cl) => {
      const release = await svc.imageSem.acquire(svc.priority(job), signal);
      try {
        if (signal?.aborted) throw new AbortError();
        cl.regions.forEach((r) => (r.redraw = 'running'));
        await redrawCluster(job, svc, cl, aspects, s.sfxLettering === 'ai', signal);
        cl.regions.forEach((r) => (r.redraw = 'done'));
      } catch (e) {
        cl.regions.forEach((r) => (r.redraw = 'failed'));
        if (isAbort(e)) return;
        const code = (e as { code?: string }).code;
        // answers the checks turned down and API refusals are handled right here (local cleanup,
        // our own lettering, a message where it matters): only real bugs are warnings
        if (code) console.info(`[MangaLens] AI redraw not used (${code}): ${(e as Error).message}`);
        else console.warn('[MangaLens] redraw failed', e);
        // fall back to the best local inpainting for these regions
        await job.upgradeLocal(cl.regions.map((r) => r.id)).catch(() => {});
        if (code === 'quota' || code === 'invalid_key') svc.reportError(job, e);
        // our own matched lettering stays: nothing for the reader to worry about
        else if (code === 'not_lettered') return;
        else if (!warned) {
          warned = true;
          svc.toast('warn', `Art redraw on ${job.name || 'a page'} used local cleanup instead: ${(e as Error).message}.`);
        }
      } finally {
        release();
        done++;
        job.redrawPending = clusters.length - done;
        job.setStatus(done < clusters.length ? 'redrawing' : 'done', done < clusters.length ? `Redrawing art (${done}/${clusters.length})` : `${doc.texts.length} text blocks`, done / clusters.length);
      }
    }),
  );
  await job.render(true);
  job.scheduleSave(300);
  return done;
}

async function redrawCluster(job: PageJob, svc: Svc, cl: Cluster, aspects: string[], letter: boolean, signal?: AbortSignal) {
  const bmp = await job.ensureBitmap();
  // text masks tell the merge which pixels are lettering (restored pages need them again)
  await job.ensureRefined(cl.regions.map((r) => r.id));
  const { w: W, h: H } = job.natural;
  const pad = Math.max(24, Math.max(cl.rect.w, cl.rect.h) * 0.12);
  const want = clampRect(expandRect(cl.rect, pad), W, H);
  const asp = nearestAspect(want.w, want.h, aspects);
  const { crop, padW, padH } = fitAspect(want, asp.ratio, W, H);
  // model input: crop (+padding) scaled so the long side is ~1024 (or 2048 for big crops)
  const fullW = crop.w + padW, fullH = crop.h + padH;
  const large = Math.max(fullW, fullH) > 1150;
  const target = large ? 2048 : 1024;
  const sc = target / Math.max(fullW, fullH);
  const inW = Math.round(fullW * sc), inH = Math.round(fullH * sc);
  const inp = makeCanvas(inW, inH);
  const ictx = ctx2d(inp);
  ictx.fillStyle = '#ffffff';
  ictx.fillRect(0, 0, inW, inH);
  ictx.imageSmoothingQuality = 'high';
  const ox = Math.round((padW / 2) * sc), oy = Math.round((padH / 2) * sc);
  ictx.drawImage(bmp, crop.x, crop.y, crop.w, crop.h, ox, oy, Math.round(crop.w * sc), Math.round(crop.h * sc));
  const enc = await canvasToB64(inp, 'image/jpeg', 0.95);
  inp.width = inp.height = 0;
  // what the model letters in English: custom lettering (styled titles, captions), and sound
  // effects when the reader asked for AI-drawn SFX; the rest is only erased
  const s = svc.settings();
  const letterRegs = cl.regions.filter((r) => (r.kind === 'sfx' ? letter : job.customLettering(r, s)));
  const items = letterRegs.map((r) => ({ src: r.src, tr: r.tr }));
  const prompt = items.length ? letteringPrompt(items, letterRegs.length < cl.regions.length) : sfxRemovalPrompt('remove', []);
  const res = await svc.platform.bridge.call<{ b64: string; mime: string }>('gemini.edit', { b64: enc.b64, mime: enc.mime, prompt, aspect: asp.label, large }, signal);
  if (signal?.aborted) throw new AbortError();
  const outC = await b64ToCanvas(res.b64, res.mime);
  // map model output back onto the crop
  const k = outC.width / fullW;
  const aiC = makeCanvas(crop.w, crop.h);
  const actx = ctx2d(aiC, { willReadFrequently: true });
  actx.imageSmoothingQuality = 'high';
  actx.drawImage(outC, (padW / 2) * k, (padH / 2) * (outC.height / fullH), crop.w * k, crop.h * (outC.height / fullH), 0, 0, crop.w, crop.h);
  outC.width = outC.height = 0;
  const ai = canvasToRgba(aiC);
  const orC = makeCanvas(crop.w, crop.h);
  ctx2d(orC, { willReadFrequently: true }).drawImage(bmp, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
  const orig = canvasToRgba(orC);
  // allowed area: generous boxes around the regions; must: their local text masks
  const N = crop.w * crop.h;
  const allowed = new Uint8Array(N);
  const must = new Uint8Array(N);
  // where the lettering was: the rest of the crop must come back unchanged
  const zone = new Uint8Array(N);
  for (const r of cl.regions) {
    const z = clampRect(expandRect(r.rawBox, Math.max(8, Math.max(r.rawBox.w, r.rawBox.h) * 0.08, (r.look?.glowR || 0) * 1.5)), W, H);
    for (let y = Math.max(z.y, crop.y); y < Math.min(z.y + z.h, crop.y + crop.h); y++)
      for (let x = Math.max(z.x, crop.x); x < Math.min(z.x + z.w, crop.x + crop.w); x++) zone[(y - crop.y) * crop.w + (x - crop.x)] = 1;
  }
  for (const r of cl.regions) {
    // re-lettered text may come out a little wider, and a glow reaches beyond the letters
    // (English usually runs longer than the original: room on both sides, and for an extra line)
    const lettered = letterRegs.includes(r);
    const g = lettered ? Math.max(16, Math.max(r.rawBox.w, r.rawBox.h) * 0.1, (r.look?.glowR || 0) * 2.5) : Math.max(8, Math.max(r.rawBox.w, r.rawBox.h) * 0.08);
    const a = clampRect(lettered ? expandRect(r.rawBox, Math.max(g, r.rawBox.w * 0.5), Math.max(g, r.rawBox.h * 0.35)) : expandRect(r.rawBox, g), W, H);
    for (let y = Math.max(a.y, crop.y); y < Math.min(a.y + a.h, crop.y + crop.h); y++)
      for (let x = Math.max(a.x, crop.x); x < Math.min(a.x + a.w, crop.x + crop.w); x++) allowed[(y - crop.y) * crop.w + (x - crop.x)] = 1;
    const ref = job.refineCache.get(r.id);
    if (ref) {
      const m = ref.mask;
      for (let y = 0; y < m.h; y++) {
        const py = m.y + y - crop.y;
        if (py < 0 || py >= crop.h) continue;
        for (let x = 0; x < m.w; x++) {
          const px = m.x + x - crop.x;
          if (px < 0 || px >= crop.w) continue;
          if (m.data[y * m.w + x]) {
            must[py * crop.w + px] = 1;
            allowed[py * crop.w + px] = 1;
          }
        }
      }
    }
  }
  // never let a redraw touch speech bubbles or other text blocks next to the SFX
  const prot = new Uint8Array(N);
  let anyProt = false;
  for (const o of job.doc!.regions) {
    if (cl.regions.includes(o) || o.ignored) continue;
    const interior = o.closed ? job.interiors.get(o.id) : null;
    if (interior) {
      for (let y = 0; y < interior.h; y++) {
        const py = interior.y + y - crop.y;
        if (py < 0 || py >= crop.h) continue;
        for (let x = 0; x < interior.w; x++) {
          const px = interior.x + x - crop.x;
          if (px < 0 || px >= crop.w) continue;
          if (interior.data[y * interior.w + x]) {
            prot[py * crop.w + px] = 1;
            anyProt = true;
          }
        }
      }
    } else if (o.kind !== 'sfx') {
      const b = clampRect(expandRect(o.rawBox, 3), W, H);
      for (let y = Math.max(b.y, crop.y); y < Math.min(b.y + b.h, crop.y + crop.h); y++)
        for (let x = Math.max(b.x, crop.x); x < Math.min(b.x + b.w, crop.x + crop.w); x++) {
          prot[(y - crop.y) * crop.w + (x - crop.x)] = 1;
          anyProt = true;
        }
    }
  }
  if (anyProt) {
    const grown = dilate(prot, crop.w, crop.h, Math.max(4, Math.round(Math.min(W, H) * 0.007)));
    for (let i = 0; i < N; i++) if (grown[i]) {
      allowed[i] = 0;
      must[i] = 0;
    }
  }
  // image models smear or pad the borders of their answer: never take pixels from there
  const edge = Math.max(2, Math.round(Math.max(crop.w, crop.h) * 0.006));
  for (let y = 0; y < crop.h; y++)
    for (let x = 0; x < crop.w; x++)
      if (x < edge || y < edge || x >= crop.w - edge || y >= crop.h - edge) {
        allowed[y * crop.w + x] = 0;
        must[y * crop.w + x] = 0;
      }
  for (let i = 0; i < N; i++) if (must[i]) zone[i] = 1;
  // AI-drawn lettering only counts if the model really drew new letters; otherwise the original
  // is just erased and our own font lettering has to stay visible
  let aiLettered = false;
  if (items.length) {
    const boxes = letterRegs.map((r) => ({ x: r.rawBox.x - crop.x, y: r.rawBox.y - crop.y, w: r.rawBox.w, h: r.rawBox.h }));
    const aligned = warpImage(ai, findAlignment(orig, ai, zone));
    // a big drop in line density means the lettering was only erased; otherwise ask the text
    // model to read it, because busy artwork looks just as "detailed" as letters do
    if (hasNewLettering(orig, aligned, boxes)) {
      const chk = makeCanvas(crop.w, crop.h);
      ctx2d(chk).putImageData(new ImageData(new Uint8ClampedArray(aligned.data), crop.w, crop.h), 0, 0);
      const enc2 = await canvasToB64(chk, 'image/jpeg', 0.9);
      chk.width = chk.height = 0;
      const found = await svc.platform.bridge.call<boolean[]>('gemini.checkText', { b64: enc2.b64, mime: enc2.mime, words: items.map((i) => i.tr) }, signal).catch(() => [] as boolean[]);
      aiLettered = found.length > 0 && found.filter(Boolean).length >= Math.ceil(items.length * 0.6);
    }
  }
  // lettering the model did not really letter: keep our own lettering over the local cleanup
  // (pasting the answer would let half-drawn English letters show through it)
  if (items.length && !aiLettered) {
    aiC.width = aiC.height = 0;
    orC.width = orC.height = 0;
    throw Object.assign(new Error('the image model did not re-letter the text'), { code: 'not_lettered' });
  }
  const comp = compositeAi(orig, ai, allowed, must, { mode: aiLettered ? 'letter' : 'remove', ignore: zone });
  aiC.width = aiC.height = 0;
  orC.width = orC.height = 0;
  if (comp.problem) {
    console.info('[MangaLens] redraw answer refused', { problem: comp.problem, ncc: +comp.ncc.toFixed(2), shift: comp.shift, scale: +comp.scale.toFixed(3) });
    throw Object.assign(new Error(comp.problem), { code: 'rejected' });
  }
  const ids = cl.regions.map((r) => r.id);
  job.pushHistory();
  for (const p of job.doc!.patches) if ((p.kind === 'inpaint' || p.kind === 'clean') && p.regionIds?.some((id) => ids.includes(id))) p.off = true;
  job.addPatch({ regionIds: ids, x: crop.x, y: crop.y, w: crop.w, h: crop.h, data: comp.patch.data, method: 'ai' }, 'ai');
  for (const r of cl.regions) r.upgrade = false;
  if (aiLettered) {
    const lettered = new Set(letterRegs.map((r) => r.id));
    for (const r of letterRegs) r.aiLettered = true;
    for (const t of job.doc!.texts) if (t.regionId && lettered.has(t.regionId) && !t.userEdited) t.hidden = true;
  }
  job.scheduleRender(50);
}

export async function colorizePage(job: PageJob, svc: Svc, signal?: AbortSignal) {
  if (!job.doc) throw new Error('Translate or clean the page first.');
  const { w: W, h: H } = job.natural;
  job.setStatus('redrawing', 'Colorizing', 0.2);
  const release = await svc.imageSem.acquire(svc.priority(job), signal);
  try {
    // cleaned page without text, previous colour layers hidden
    const prevColor = job.doc.patches.filter((p) => p.kind === 'colorize' && !p.off);
    prevColor.forEach((p) => (p.off = true));
    const base = await job.compose(1, false);
    prevColor.forEach((p) => (p.off = false));
    const aspects = await svc.platform.bridge.call<string[]>('gemini.aspects', {}).catch(() => ['3:4', '1:1', '4:3', '9:16']);
    const asp = nearestAspect(W, H, aspects);
    const fullW = Math.max(W, Math.round(H * asp.ratio)), fullH = Math.max(H, Math.round(W / asp.ratio));
    const sc = Math.min(1, 2048 / Math.max(fullW, fullH));
    const inp = makeCanvas(fullW * sc, fullH * sc);
    const ictx = ctx2d(inp);
    ictx.fillStyle = '#fff';
    ictx.fillRect(0, 0, inp.width, inp.height);
    ictx.imageSmoothingQuality = 'high';
    const ox = ((fullW - W) / 2) * sc, oy = ((fullH - H) / 2) * sc;
    ictx.drawImage(base, ox, oy, W * sc, H * sc);
    base.width = base.height = 0;
    const enc = await canvasToB64(inp, 'image/jpeg', 0.93);
    inp.width = inp.height = 0;
    const res = await svc.platform.bridge.call<{ b64: string; mime: string }>('gemini.edit', { b64: enc.b64, mime: enc.mime, prompt: colorizePrompt(), aspect: asp.label, large: true }, signal);
    const out = await b64ToCanvas(res.b64, res.mime);
    const kx = out.width / fullW, ky = out.height / fullH;
    const col = makeCanvas(W, H);
    const cctx = ctx2d(col, { willReadFrequently: true });
    cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(out, ((fullW - W) / 2) * kx, ((fullH - H) / 2) * ky, W * kx, H * ky, 0, 0, W, H);
    out.width = out.height = 0;
    // align on a downscaled copy
    const small = 400 / Math.max(W, H);
    const sw = Math.max(8, Math.round(W * small)), sh = Math.max(8, Math.round(H * small));
    const a = makeCanvas(sw, sh), b = makeCanvas(sw, sh);
    const bmp = await job.ensureBitmap();
    ctx2d(a).drawImage(bmp, 0, 0, sw, sh);
    ctx2d(b).drawImage(col, 0, 0, sw, sh);
    const sh1 = findShift(canvasToRgba(a), canvasToRgba(b), null, 6);
    let final = col;
    if (sh1.dx || sh1.dy) {
      final = makeCanvas(W, H);
      ctx2d(final).drawImage(col, (sh1.dx / small) * -1 || 0, (sh1.dy / small) * -1 || 0);
    }
    job.pushHistory();
    for (const p of job.doc.patches) if (p.kind === 'colorize') p.off = true;
    const id = `p_col_${Date.now().toString(36)}`;
    job.patchCanvases.set(id, final);
    job.doc.patches.push({ id, kind: 'colorize', x: 0, y: 0, w: W, h: H, blend: 'color' });
    job.doc.colorized = true;
    await job.render(true);
    job.scheduleSave(300);
    job.setStatus('done', 'Colorized', 1);
  } finally {
    release();
  }
}

export type { RGBAImage };
