// Lettering drawn over artwork (white with a black edge, black with a white edge, plain) must be
// cleaned and re-lettered readably: never letters with an edge in their own colour.
import { PageEngine } from '../../src/engine/pageEngine';
import { makeTextObj } from '../../src/engine/styles';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { lumaOf } from '../../src/engine/img';
// @ts-ignore
import sharp from 'sharp';
import { readFileSync } from 'node:fs';

const A = 'test/pages/assets/';
const { data, info } = await sharp(A + 'outlined.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const page = { w: info.width, h: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
const regs = JSON.parse(readFileSync(A + 'synthetic_regions.json', 'utf8'))['outlined.png'] as { box: number[]; kind: any; tr: string }[];
const expect = JSON.parse(readFileSync(A + 'outlined_expect.json', 'utf8')) as { name: string; light: boolean }[];
const truth = (await sharp(A + 'outlined_clean.png').ensureAlpha().raw().toBuffer()) as Buffer;
const hexL = (h: string) => lumaOf([parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
let fail = false;
for (const grow of [0, 6]) {
  const eng = new PageEngine({ w: page.w, h: page.h, data: new Uint8ClampedArray(page.data) });
  const boxes = regs.map((r) => ({ x: r.box[0] - grow, y: r.box[1] - grow, w: r.box[2] - r.box[0] + 2 * grow, h: r.box[3] - r.box[1] + 2 * grow }));
  const res = eng.refine(regs.map((r, i) => ({ id: 'r' + i, box: boxes[i], kind: r.kind, vertical: false, avoid: boxes.filter((_, k) => k !== i) })));
  // the original lettering must be gone: edge, insides and letters that touch lines of the art
  const patches = eng.clean(res.map((r) => ({ id: r.id, mask: r.mask, bg: r.bg, fill: r.fill, closed: r.closed })), 8000);
  const out = new Uint8ClampedArray(page.data);
  for (const p of patches) for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
    const sI = (y * p.w + x) * 4, a = p.data[sI + 3] / 255;
    if (!a) continue;
    const d = ((p.y + y) * page.w + p.x + x) * 4;
    out[d] = out[d] * (1 - a) + p.data[sI] * a;
  }
  regs.forEach((r, i) => {
    let text = 0, left = 0;
    for (let y = r.box[1] - 4; y < r.box[3] + 4; y++) for (let x = r.box[0] - 4; x < r.box[2] + 4; x++) {
      const d = (y * page.w + x) * 4;
      if (Math.abs(page.data[d] - truth[d]) <= 60) continue;
      text++;
      if (Math.abs(out[d] - page.data[d]) < 40) left++;
    }
    const frac = left / Math.max(1, text);
    if (frac > 0.04) fail = true;
    console.log(`${frac > 0.04 ? 'FAIL' : 'ok  '} ${expect[i].name} (box +${grow}): ${(frac * 100).toFixed(1)}% of the original lettering left`);
  });
  res.forEach((R, i) => {
    const region: any = { id: 'r' + i, kind: regs[i].kind, closed: R.closed, bg: R.bg, fill: R.fill, ink: R.ink, look: R.look, tr: regs[i].tr, src: '', emphasis: 'normal', angle: 0 };
    const t = makeTextObj(region, { rect: R.area, shape: null, glyphSize: R.glyphSize }, { ...DEFAULT_SETTINGS }, page.w, page.h);
    const st = t.style;
    const cL = hexL(st.color), sL = hexL(st.strokeColor), bgL = lumaOf(R.fill);
    // readable: an edge that contrasts with the letters, or letters that contrast with the art
    const edgeOk = st.strokeWidth > 0 && Math.abs(cL - sL) >= 120;
    const plainOk = st.strokeWidth === 0 && Math.abs(cL - bgL) >= 90;
    const tone = (cL > 128) === expect[i].light;
    const ok = (edgeOk || plainOk) && tone;
    if (!ok) fail = true;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${expect[i].name} (box +${grow}): letters ${st.color}, edge ${st.strokeWidth > 0 ? st.strokeColor + ' ' + st.strokeWidth.toFixed(1) + 'px' : 'none'}, art ${Math.round(bgL)}, bg ${R.bg}${R.look ? ', look' : ''}`);
  });
}
console.log(fail ? 'FAIL' : 'PASS');
if (fail) process.exit(1);
