// End-to-end test: real Chromium + the built extension + mock Gemini + local reader pages.
// Usage: node test/e2e/run.mjs [scenario...]   scenarios: chapter outlined missed quiet dropdowns
// EXT=dir tests another build (e.g. an unzipped release).
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = join(dirname(new URL(import.meta.url).pathname), '..', '..');
const out = join(root, 'test', '.out');
mkdirSync(out, { recursive: true });
const want = new Set(process.argv.slice(2));
const run = (name) => !want.size || want.has(name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const procs = [];
function startProc(cmd, args, label) {
  const p = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write(`[${label}] ${d}`));
  p.stderr.on('data', (d) => process.stdout.write(`[${label}!] ${d}`));
  procs.push(p);
  return p;
}
async function waitHttp(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {}
    await sleep(250);
  }
  throw new Error('server did not start: ' + url);
}

rmSync(join(out, 'mock_requests.jsonl'), { force: true });
startProc('python3', ['test/mock/gemini_mock.py', '8787'], 'mock');
startProc('python3', ['test/pages/serve.py'], 'pages');
await waitHttp('http://127.0.0.1:8787/v1beta/models');
await waitHttp('http://127.0.0.1:8801/chapter.html');
await waitHttp('http://127.0.0.1:8802/chap01.png');

const ext = process.env.EXT || join(root, 'dist', 'chrome');
const userData = join(out, 'profile');
rmSync(userData, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(userData, {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1360, height: 900 },
  deviceScaleFactor: 1,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP localhost 127.0.0.1'],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = sw.url().split('/')[2];
console.log('extension id', extId);

const baseSettings = {
  apiKey: 'TEST-KEY',
  apiBase: 'http://127.0.0.1:8787',
  liveSites: ['127.0.0.1'],
  liveEverywhere: false,
  liveOffSites: [],
  showTab: 'always',
  sfxMode: 'local',
  cacheResults: false,
};
async function setSettings(extra = {}) {
  await sw.evaluate(async (s) => {
    const cur = (await chrome.storage.local.get('ml.settings'))['ml.settings'] || {};
    await chrome.storage.local.set({ 'ml.settings': { ...cur, ...s } });
  }, { ...baseSettings, ...extra });
}
await setSettings();
await ctx.addInitScript(() => {
  window.__violations = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.effectiveDirective} ${e.blockedURI}`));
});

const logs = [];
function attach(page, label) {
  page.on('console', (m) => {
    const t = `[${label}:${m.type()}] ${m.text()}`;
    logs.push(t);
    if (m.type() === 'error' || m.type() === 'warning' || /MangaLens/.test(m.text())) console.log(t);
  });
  page.on('pageerror', (e) => {
    logs.push(`[${label}:pageerror] ${e.message}`);
    console.log(`[${label}:pageerror] ${e.message}`);
  });
}

// evaluate inside the extension's isolated world (where window.__mangalens lives)
// `target` is a Page, or a Frame (out-of-process iframes get their own CDP session)
export async function isolatedEval(target, expression) {
  const isFrame = typeof target.parentFrame === 'function';
  const page = isFrame ? target.page() : target;
  let cdp;
  try {
    cdp = await page.context().newCDPSession(target);
  } catch {
    cdp = await page.context().newCDPSession(page);
  }
  const contexts = [];
  cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
  await cdp.send('Runtime.enable');
  await sleep(150);
  let frameId = null;
  if (isFrame && target.parentFrame()) {
    const tree = await cdp.send('Page.getFrameTree').catch(() => null);
    const want = target.url();
    const find = (n) => (n.frame.url === want ? n.frame.id : (n.childFrames || []).map(find).find(Boolean));
    frameId = tree ? find(tree.frameTree) : null;
  }
  const c = contexts.find((x) => x.auxData?.type === 'isolated' && /MangaLens/.test(x.name) && (!frameId || x.auxData.frameId === frameId));
  if (!c) throw new Error('isolated world not found');
  const r = await cdp.send('Runtime.evaluate', { expression, contextId: c.id, awaitPromise: true, returnByValue: true });
  await cdp.detach();
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

const DUMP = `(() => { const m = window.__mangalens; if (!m) return 'no app'; return m.ctl.order.map(j => ({ name: j.name, status: j.status, stage: j.stage, err: j.error,
  regions: (j.doc?.regions||[]).map(r => [r.kind, r.src, r.closed ? 'closed' : 'open', r.bg, r.redraw || '-', r.cleanMethod, r.ignored ? 'IGNORED' : '', r.link ? 'link' : '', JSON.stringify([r.rawBox.x|0, r.rawBox.y|0, r.rawBox.w|0, r.rawBox.h|0]), r.edge].join(' | ')),
  texts: (j.doc?.texts||[]).map(t => [t.kind, JSON.stringify(t.text), t.hidden ? 'HIDDEN' : '', Math.round(t.x)+','+Math.round(t.y)+' '+Math.round(t.w)+'x'+Math.round(t.h), 'size '+t.style.size.toFixed(1), t.style.font].join(' ')),
  patches: (j.doc?.patches||[]).map(p => p.kind + (p.off ? '(off)' : '') + ' ' + (p.regionIds||[]).length) })); })()`;

async function waitTranslated(page, n, timeout = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const c = await page.evaluate(() => document.querySelectorAll('img[data-ml-state="translated"]').length);
    if (c >= n) return c;
    await sleep(500);
  }
  throw new Error(`timeout waiting for ${n} translated images`);
}

async function waitIdle(page, timeout = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const st = await isolatedEval(page, `window.__mangalens.ctl.order.map(j => j.status).join(',')`);
    if (st && !/queued|loading|analyzing|cleaning|redrawing/.test(st)) return st;
    await sleep(700);
  }
  throw new Error('timeout waiting for idle');
}

// how many pages show our output (works for img, canvas, backgrounds, shadow DOM, overlays)
const APPLIED = `(() => { const m = window.__mangalens; if (!m) return -1; return m.ctl.order.filter(j => j.outputUrl && m.ctl.display.isApplied(j.el)).length; })()`;
async function waitApplied(target, n, timeout = 90000) {
  const t0 = Date.now();
  let last = -1;
  while (Date.now() - t0 < timeout) {
    try {
      last = await isolatedEval(target, APPLIED);
    } catch {
      last = -2;
    }
    if (last >= n) return last;
    await sleep(600);
  }
  throw new Error(`timeout waiting for ${n} applied pages (last ${last})`);
}
const JOBS = `(() => { const m = window.__mangalens; if (!m) return 'no app'; return m.ctl.order.map(j => ({ tag: j.el.tagName, url: (j.url||'').slice(-40), status: j.status, err: j.error, texts: (j.doc?.texts||[]).length, applied: m.ctl.display.isApplied(j.el), sig: j.sig.slice(0, 80) })); })()`;

async function shotImages(page, prefix) {
  const imgs = page.locator('.reader img, .viewer img');
  const count = await imgs.count();
  for (let i = 0; i < count; i++) {
    const el = imgs.nth(i);
    await el.scrollIntoViewIfNeeded();
    await sleep(150);
    await el.screenshot({ path: join(out, `${prefix}_img${i + 1}.png`) });
  }
}

async function exportOutputs(page, prefix) {
  // save the rendered blob of every translated image at full resolution
  const data = await page.evaluate(async () => {
    const res = [];
    for (const img of document.querySelectorAll('img[data-ml-state="translated"]')) {
      const url = (img.getAttribute('srcset') || '').split(' ')[0];
      if (!url) continue;
      const b = await (await fetch(url)).blob();
      const buf = new Uint8Array(await b.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      res.push({ type: b.type, b64: btoa(s), w: img.naturalWidth, h: img.naturalHeight });
    }
    return res;
  });
  data.forEach((d, i) => writeFileSync(join(out, `${prefix}_full${i + 1}.${d.type.split('/')[1]}`), Buffer.from(d.b64, 'base64')));
  return data.length;
}

// translated texts laid out over each other (two blocks of one bubble, a caption and a bubble)
const OVERLAPS = `(() => window.__mangalens.ctl.order.flatMap((j) => { const ts = (j.doc?.texts || []).filter((t) => !t.hidden && t.kind !== 'sfx'); const out = [];
  if (!j.lineBoxes) return out;
  const boxes = ts.map((t) => j.lineBoxes(t));
  for (let a = 0; a < ts.length; a++) for (let b = a + 1; b < ts.length; b++) for (const A of boxes[a]) for (const B of boxes[b]) {
    const ix = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x), iy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
    if (ix > 0 && iy > 0 && ix * iy > 0.15 * Math.min(A.w * A.h, B.w * B.h)) { out.push(ts[a].text.slice(0, 24) + ' / ' + ts[b].text.slice(0, 24)); a = b = ts.length; break; } }
  return out; }))()`;
async function assertNoOverlaps(page, label) {
  const o = await isolatedEval(page, OVERLAPS);
  if (o.length) throw new Error(`${label}: translations laid out over each other: ${JSON.stringify(o)}`);
}
const mock = async (mode) => (await fetch('http://127.0.0.1:8787/__mock/mode', { method: 'POST', body: JSON.stringify(mode) })).json();
const mockStats = async () => (await fetch('http://127.0.0.1:8787/__mock/stats')).json();
const sharpLoad = async (p, size) => {
  const { default: sharp } = await import('sharp');
  let im = sharp(p).removeAlpha();
  if (size) im = im.resize(size.w, size.h, { kernel: 'lanczos3' });
  const { data, info } = await im.raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, d: data };
};
const results = {};

/**
 * A reader going through a 10-page chapter: looks at each page for `dwell` ms once it is
 * translated, then scrolls to the next. Reports how long each page kept the reader waiting.
 */
async function readChapter(label, dwell, settings = {}, viewport = null) {
  await setSettings({ liveSites: ['127.0.0.1'], sfxMode: 'local', cacheResults: false, speed: 'balanced', prefetchAll: false, ...settings });
  await mock({ reset: true, limit: 0 });
  const page = await ctx.newPage();
  if (viewport) await page.setViewportSize(viewport);
  attach(page, label);
  const t0 = Date.now();
  await page.goto('http://127.0.0.1:8801/chapter.html');
  const waits = [];
  const n = await page.locator('.reader img').count();
  const shown = (i) => page.evaluate((k) => document.querySelectorAll('.reader img')[k].getAttribute('data-ml-state') === 'translated', i);
  for (let i = 0; i < n; i++) {
    const tA = Date.now();
    if (i) await page.evaluate((k) => document.querySelectorAll('.reader img')[k].scrollIntoView({ block: 'start' }), i);
    while (!(await shown(i))) {
      if (Date.now() - tA > 60000) throw new Error(`${label}: page ${i + 1} never translated`);
      await sleep(50);
    }
    waits.push(Date.now() - tA);
    await sleep(dwell);
  }
  const total = Date.now() - t0;
  const st = await waitIdle(page);
  await assertNoOverlaps(page, label);
  const stats = await mockStats();
  const eng = await isolatedEval(page, `window.__mangalens.ctl.order.map((j) => Object.values(j.engineStats || {}).reduce((a, b) => a + b, 0))`).catch(() => []);
  const failed = st.split(',').filter((s) => s !== 'done').length;
  // stage times of the first page (ms since the page was found) and when every page was complete
  const marks = await isolatedEval(page, `(() => { const o = window.__mangalens.ctl.order; return { first: o[0].timing, done: o.map((x) => (x.timing.done || 0) - (x.timing.request || 0)) }; })()`);
  console.log(`${label}: first page stages ${JSON.stringify(marks.first)}; request-to-done per page ${JSON.stringify(marks.done)}`);
  const r = { first: waits[0], later: waits.slice(1), avgLater: Math.round(waits.slice(1).reduce((a, b) => a + b, 0) / (n - 1)), maxLater: Math.max(...waits.slice(1)), total, requests: stats.analyze, peak: stats.peak, rejected: stats.rejected, outTokens: stats.out_tokens, engineMs: eng.reduce((a, b) => a + b, 0), thinking: [...new Set(stats.thinking)].join('/') };
  console.log(`${label}: first page ${r.first} ms; later pages waited avg ${r.avgLater} ms, worst ${r.maxLater} ms [${r.later.join(', ')}]; ${r.requests} requests, ${r.peak} at once, ${r.rejected} rate-limited; answer tokens ${r.outTokens}; local engine ${r.engineMs} ms; thinking "${r.thinking}"`);
  if (failed) throw new Error(`${label}: ${failed} pages not done (${st})`);
  await page.close();
  results[label] = r;
  return r;
}

try {
  if (run('chapter')) {
    // an ordinary pace, a fast skim, and a key that allows only 2 requests at a time
    await readChapter('chapter (6 s per page)', 6000);
    await readChapter('chapter (2 s per page)', 2000);
    await readChapter('phone, skimming (1 s per page)', 1000, {}, { width: 390, height: 760 });
    if (!process.env.EXT) {
      const fast = await readChapter('Fast mode (2 s per page)', 2000, { speed: 'fast' });
      const st = await mockStats();
      if (st.src_fields) throw new Error('Fast mode still asked for the original text');
      await readChapter('phone, whole chapter ahead (1 s per page)', 1000, { prefetchAll: true }, { width: 390, height: 760 });
      await setSettings({ speed: 'balanced', prefetchAll: false });
      void fast;
    }
  }
  if (run('ratelimit')) {
    await setSettings({ liveSites: ['127.0.0.1'] });
    await mock({ reset: true });
    const p = (async () => {
      // the limit must apply from the first request
      await mock({ limit: 2 });
    })();
    await p;
    const page = await ctx.newPage();
    attach(page, 'ratelimit');
    await page.goto('http://127.0.0.1:8801/chapter.html');
    await waitTranslated(page, 1);
    for (let i = 1; i < 10; i++) {
      await page.evaluate((k) => document.querySelectorAll('.reader img')[k].scrollIntoView({ block: 'start' }), i);
      await waitTranslated(page, i + 1, 60000);
    }
    const st = await waitIdle(page);
    const stats = await mockStats();
    console.log(`ratelimit: all pages ${st.split(',').every((s) => s === 'done') ? 'done' : st}; ${stats.analyze} answered, ${stats.rejected} refused by the limit`);
    if (!st.split(',').every((s) => s === 'done')) throw new Error('ratelimit: pages failed under a rate limit');
    await mock({ limit: 0 });
    await page.close();
  }
  if (run('outlined')) {
    await setSettings({ liveSites: ['127.0.0.1'], sfxMode: 'local', renderScale: '1' });
    const page = await ctx.newPage();
    attach(page, 'outlined');
    await page.goto('http://127.0.0.1:8801/outlined.html');
    await waitTranslated(page, 1);
    await waitIdle(page);
    await sleep(1200);
    await exportOutputs(page, 'outlined');
    const styles = await isolatedEval(page, `window.__mangalens.ctl.order[0].doc.texts.map((t) => ({ text: t.text, color: t.style.color, stroke: t.style.strokeWidth > 0 ? t.style.strokeColor : '' }))`);
    const lum = (h) => { const n = parseInt(h.slice(1), 16); return ((n >> 16) * 77 + ((n >> 8) & 255) * 150 + (n & 255) * 29) >> 8; };
    const bad = styles.filter((s) => s.stroke && Math.abs(lum(s.color) - lum(s.stroke)) < 100);
    console.log('outlined:', JSON.stringify(styles));
    await page.close();
    await setSettings({ renderScale: 'auto' });
    if (styles.length < 4) throw new Error('outlined: texts missing');
    if (bad.length) throw new Error(`outlined: letters with an edge in their own colour: ${JSON.stringify(bad)}`);
  }
  if (run('missed')) {
    await setSettings({ cacheResults: false, sfxMode: 'local', liveSites: [], renderScale: '1' });
    const page = await ctx.newPage();
    attach(page, 'missed');
    await page.goto('http://127.0.0.1:8801/missed.html');
    for (let i = 0; i < 40; i++) {
      const n = await isolatedEval(page, 'window.__mangalens ? window.__mangalens.ctl.order.length : 0').catch(() => 0);
      if (n >= 1) break;
      await sleep(250);
    }
    await isolatedEval(page, `window.__mangalens.ctl.inpaintTargets('all')`);
    await waitApplied(page, 1);
    await waitIdle(page);
    await sleep(1500);
    await exportOutputs(page, 'missed');
    const A = join(root, 'test', 'pages', 'assets');
    const src = await sharpLoad(join(A, 'missed.png')), truth = await sharpLoad(join(A, 'missed_clean.png'));
    const outPath = ['png', 'webp', 'jpeg'].map((e) => join(out, `missed_full1.${e}`)).find((p) => existsSync(p));
    const got = await sharpLoad(outPath, src);
    const L = (im, k) => (im.d[k * 3] * 77 + im.d[k * 3 + 1] * 150 + im.d[k * 3 + 2] * 29) >> 8;
    const exp = JSON.parse(readFileSync(join(A, 'missed_expect.json'), 'utf8'));
    let bad = false;
    const report = [];
    for (const e of exp.erase) {
      const [x0, y0, x1, y1] = e.rect;
      let text = 0, left = 0;
      for (let y = y0 - 3; y < y1 + 3; y++) for (let x = x0 - 3; x < x1 + 3; x++) {
        const k = y * src.w + x;
        if (Math.abs(L(src, k) - L(truth, k)) <= 60) continue;
        text++;
        if (Math.abs(L(got, k) - L(truth, k)) > 60) left++;
      }
      report.push(`${e.name}: ${((left / Math.max(1, text)) * 100).toFixed(1)}% left`);
      if (left / Math.max(1, text) > 0.03) bad = true;
    }
    for (const e of exp.keep) {
      const [x0, y0, x1, y1] = e.rect;
      let n = 0, changed = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        n++;
        if (Math.abs(L(got, y * src.w + x) - L(src, y * src.w + x)) > 40) changed++;
      }
      if (changed / n > 0.01) { bad = true; report.push(`${e.name}: ${((changed / n) * 100).toFixed(2)}% changed`); }
    }
    console.log('missed:', report.join('; '));
    await isolatedEval(page, `(() => { const c = window.__mangalens.ctl; for (const j of c.order) j.hideText = false; c.translateTargets('all', true); })()`);
    await sleep(800);
    await waitIdle(page);
    await assertNoOverlaps(page, 'missed');
    await page.close();
    await setSettings({ liveSites: ['127.0.0.1'], renderScale: 'auto' });
    if (bad) throw new Error('missed: original lettering left behind (or art changed)');
  }
  if (run('quiet')) {
    // an ordinary page with a strict policy: nothing heavy starts, no errors, the panel still works
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', (m) => {
      if ((m.type() === 'error' || m.type() === 'warning') && !/favicon\.ico/.test(m.location()?.url || '')) errs.push(`${m.type()}: ${m.text()}`);
    });
    await page.goto('http://127.0.0.1:8801/plain.html');
    await sleep(3000);
    const st = await isolatedEval(page, `(() => { const m = window.__mangalens; return m ? { mode: m.ctl.engine.mode, pages: m.ctl.order.length } : null; })()`);
    const viol = await page.evaluate(() => window.__violations || []);
    console.log('quiet:', JSON.stringify({ st, viol, errs }));
    if (!st) throw new Error('quiet: MangaLens did not start on the page');
    if (st.mode !== 'idle') throw new Error(`quiet: the engine started on a page without comics (${st.mode})`);
    if (viol.length || errs.length) throw new Error('quiet: errors on a page without comics');
    await page.close();
  }
  if (run('dropdowns')) {
    // every dropdown in the panel opens on screen and can be used, with the panel on either side
    for (const side of ['right', 'left']) {
      await setSettings({ liveSites: [], tabSide: side, targetLang: 'en' });
      const page = await ctx.newPage();
      await page.setViewportSize({ width: 1600, height: 900 });
      attach(page, `dropdowns-${side}`);
      await page.goto('http://127.0.0.1:8801/chapter.html');
      await page.locator('.tab').click();
      await page.locator('.panel.open').waitFor();
      await page.getByText('Advanced options').click();
      await sleep(400);
      const shadow = `[...document.documentElement.children].find((e) => e.shadowRoot && e.shadowRoot.querySelector('.panel')).shadowRoot`;
      const btns = page.locator('.panel .sel-btn');
      const n = await btns.count();
      const bad = [];
      let opened = 0;
      for (let i = 0; i < n; i++) {
        const b = btns.nth(i);
        if (!(await b.isVisible())) continue;
        await b.scrollIntoViewIfNeeded();
        const label = (await b.getAttribute('aria-label')) || (await b.innerText());
        await b.click();
        await sleep(150);
        const st = await page.evaluate(`(() => { const m = ${shadow}.querySelector('.menu'); if (!m) return null; const r = m.getBoundingClientRect();
          const hit = ${shadow}.elementFromPoint(r.left + Math.min(40, r.width / 2), r.top + 16);
          return { on: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.width > 50, hit: !!hit && m.contains(hit) }; })()`);
        if (!st || !st.on || !st.hit) bad.push(`${label}: ${JSON.stringify(st)}`);
        else opened++;
        await page.keyboard.press('Escape');
        await b.click({ force: true });
        await sleep(100);
        if (await page.evaluate(`!!${shadow}.querySelector('.menu')`)) await b.click({ force: true });
      }
      // picking from a list changes the setting
      await page.locator('.panel .body').evaluate((el) => el.scrollTo(0, 0));
      await page.locator('.panel .sel-btn[aria-label="Target language"]').click();
      await page.locator('.menu .menu-item', { hasText: 'Spanish' }).first().click();
      await sleep(400);
      const lang = await sw.evaluate(async () => (await chrome.storage.local.get('ml.settings'))['ml.settings'].targetLang);
      console.log(`dropdowns (${side}): ${opened} opened on screen, target language now ${lang}${bad.length ? ', broken: ' + bad.join('; ') : ''}`);
      await page.screenshot({ path: join(out, `dropdowns_${side}.png`) });
      await page.close();
      if (bad.length || opened < 5) throw new Error(`dropdowns (${side}): lists not usable: ${bad.join('; ')}`);
      if (lang !== 'es') throw new Error(`dropdowns (${side}): picking Spanish did not change the target language (${lang})`);
    }
    await setSettings({ liveSites: ['127.0.0.1'], tabSide: 'right', targetLang: 'en' });
  }
  console.log('RESULTS ' + JSON.stringify(results));
  console.log('E2E OK');
} catch (e) {
  console.log('E2E FAILED:', e?.message || e);
  process.exitCode = 1;
} finally {
  await ctx.close().catch(() => {});
  procs.forEach((p) => p.kill());
}
