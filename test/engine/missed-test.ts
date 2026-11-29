// Text the model's box only partly covers (a second column, the last characters of a sign or
// caption) must still be erased completely, so the English is never lettered over leftover
// originals; art, other bubbles' text and drawings next to the text must stay untouched.
import { PageEngine } from '../../src/engine/pageEngine';
import type { RGBAImage } from '../../src/engine/img';
// @ts-ignore
import sharp from 'sharp';
import { readFileSync, mkdirSync } from 'node:fs';

const A = 'test/pages/assets/';
async function load(p: string): Promise<RGBAImage> {
  const { data, info } = await sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}
const page = await load(A + 'missed.png');
const clean = await load(A + 'missed_clean.png');
const regs = JSON.parse(readFileSync(A + 'synthetic_regions.json', 'utf8'))['missed.png'] as { box: number[]; kind: any; vertical: boolean }[];
const expect = JSON.parse(readFileSync(A + 'missed_expect.json', 'utf8')) as { erase: { name: string; rect: number[] }[]; keep: { name: string; rect: number[] }[] };
const W = page.w, H = page.h;
const L = (img: RGBAImage, k: number) => (img.data[k * 4] * 77 + img.data[k * 4 + 1] * 150 + img.data[k * 4 + 2] * 29) >> 8;
mkdirSync('test/.out', { recursive: true });

let fail = false;
for (const [vname, grow] of [['as given', 0], ['loose', 6]] as [string, number][]) {
  const eng = new PageEngine({ w: W, h: H, data: new Uint8ClampedArray(page.data) });
  const boxes = regs.map((r) => ({ x: r.box[0] - grow, y: r.box[1] - grow, w: r.box[2] - r.box[0] + 2 * grow, h: r.box[3] - r.box[1] + 2 * grow }));
  const t0 = performance.now();
  const res = eng.refine(regs.map((r, i) => ({ id: 'r' + i, box: boxes[i], kind: r.kind, vertical: r.vertical, avoid: boxes.filter((_, k) => k !== i) })));
  const t1 = performance.now();
  const patches = eng.clean(res.map((r) => ({ id: r.id, mask: r.mask, bg: r.bg, fill: r.fill, closed: r.closed })), 8000);
  const t2 = performance.now();
  const out: RGBAImage = { w: W, h: H, data: new Uint8ClampedArray(page.data) };
  for (const p of patches)
    for (let y = 0; y < p.h; y++)
      for (let x = 0; x < p.w; x++) {
        const s = (y * p.w + x) * 4, a = p.data[s + 3] / 255;
        if (!a) continue;
        const dd = ((p.y + y) * W + p.x + x) * 4;
        for (let c = 0; c < 3; c++) out.data[dd + c] = out.data[dd + c] * (1 - a) + p.data[s + c] * a;
      }
  console.log(`--- ${vname}: refine ${(t1 - t0).toFixed(0)} ms, clean ${(t2 - t1).toFixed(0)} ms; ` + res.map((r) => `${r.id} ${r.closed ? 'bubble' : 'open'}/${r.bg}`).join(', '));
  // every original glyph in these areas must be gone
  for (const e of expect.erase) {
    const [x0, y0, x1, y1] = e.rect;
    let text = 0, left = 0;
    for (let y = Math.max(0, y0 - 3); y < Math.min(H, y1 + 3); y++)
      for (let x = Math.max(0, x0 - 3); x < Math.min(W, x1 + 3); x++) {
        const k = y * W + x;
        if (Math.abs(L(page, k) - L(clean, k)) <= 60) continue;
        text++;
        if (Math.abs(L(out, k) - L(clean, k)) > 60) left++;
      }
    const frac = left / Math.max(1, text);
    const bad = frac > 0.02;
    if (bad) fail = true;
    console.log(`${bad ? 'FAIL' : 'ok  '} ${e.name}: ${(frac * 100).toFixed(1)}% of the original lettering left`);
  }
  // text that isn't ours, drawings and art next to the text: unchanged
  for (const e of expect.keep) {
    const [x0, y0, x1, y1] = e.rect;
    let n = 0, changed = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const k = y * W + x;
        n++;
        if (Math.abs(L(out, k) - L(page, k)) > 40) changed++;
      }
    const frac = changed / Math.max(1, n);
    const bad = frac > 0.005;
    if (bad) fail = true;
    console.log(`${bad ? 'FAIL' : 'ok  '} ${e.name}: ${(frac * 100).toFixed(2)}% changed`);
  }
  // nothing else on the page changes
  let n = 0, changed = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (expect.erase.some((e) => x >= e.rect[0] - 14 && x < e.rect[2] + 14 && y >= e.rect[1] - 14 && y < e.rect[3] + 14)) continue;
      n++;
      if (Math.abs(L(out, y * W + x) - L(page, y * W + x)) > 60) changed++;
    }
  const dmg = changed / Math.max(1, n);
  if (dmg > 0.0005) fail = true;
  console.log(`${dmg > 0.0005 ? 'FAIL' : 'ok  '} art changed away from the lettering: ${(dmg * 100).toFixed(3)}%`);
  if (vname === 'as given') {
    await sharp(Buffer.from(out.data.buffer, out.data.byteOffset, out.data.length), { raw: { width: W, height: H, channels: 4 } }).png().toFile('test/.out/missed_cleaned.png');
  }
}
console.log(fail ? 'FAIL' : 'PASS');
if (fail) process.exit(1);
