// Time of the local cleaning engine per page (refine + clean), warm. Prints a table.
import { PageEngine } from '../../src/engine/pageEngine';
// @ts-ignore
import sharp from 'sharp';
import { readFileSync, existsSync } from 'node:fs';
const A = 'test/pages/assets/';
const syn = JSON.parse(readFileSync(A + 'synthetic_regions.json', 'utf8'));
let total = 0;
for (const name of (process.env.PAGES || 'chap01.png,chap03.png,missed.png,outlined.png').split(',')) {
  const { data, info } = await sharp(A + name).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const img = { w: info.width, h: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
  const regs = syn[name] as { box: number[]; kind: any; vertical?: boolean }[];
  const boxes = regs.map((r) => ({ x: r.box[0], y: r.box[1], w: r.box[2] - r.box[0], h: r.box[3] - r.box[1] }));
  const tI: number[] = [], tR: number[] = [], tC: number[] = [];
  let err = '';
  for (let it = 0; it < 7; it++) {
    const t0 = performance.now();
    const eng = new PageEngine({ w: img.w, h: img.h, data: new Uint8ClampedArray(img.data) });
    const t1 = performance.now();
    const res = eng.refine(regs.map((r, i) => ({ id: 'r' + i, box: boxes[i], kind: r.kind, vertical: !!r.vertical, avoid: boxes.filter((_, k) => k !== i) })));
    const t2 = performance.now();
    const patches = eng.clean(res.map((r) => ({ id: r.id, mask: r.mask, bg: r.bg, fill: r.fill, closed: r.closed })), 8000);
    const t3 = performance.now();
    const truthPath = A + name.replace('.png', '_clean.png');
    if (it === 6 && existsSync(truthPath)) {
      // how far the inpainted pixels are from the real art, and how smooth (blurry) they are
      const t = await sharp(truthPath).ensureAlpha().raw().toBuffer();
      let e = 0, n = 0, gradO = 0, gradT = 0;
      const out = new Uint8ClampedArray(img.data);
      for (const p of patches) for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
        const sI = (y * p.w + x) * 4, a = p.data[sI + 3] / 255;
        if (!a) continue;
        const d = ((p.y + y) * img.w + p.x + x) * 4;
        for (let c = 0; c < 3; c++) out[d + c] = out[d + c] * (1 - a) + p.data[sI + c] * a;
      }
      for (const p of patches) for (let y = 1; y < p.h; y++) for (let x = 1; x < p.w; x++) {
        if (p.data[(y * p.w + x) * 4 + 3] < 255) continue;
        const d = ((p.y + y) * img.w + p.x + x) * 4;
        e += Math.abs(out[d] - t[d]);
        gradO += Math.abs(out[d] - out[d - 4]) + Math.abs(out[d] - out[d - img.w * 4]);
        gradT += Math.abs(t[d] - t[d - 4]) + Math.abs(t[d] - t[d - img.w * 4]);
        n++;
      }
      err = `  inpaint error ${(e / n).toFixed(1)}, detail ${((gradO / gradT) * 100).toFixed(0)}% of the real art`;
      await sharp(Buffer.from(out.buffer), { raw: { width: img.w, height: img.h, channels: 4 } }).png().toFile(`test/.out/perf_${name}`);
    }
    if (it >= 2) { tI.push(t1 - t0); tR.push(t2 - t1); tC.push(t3 - t2); }
  }
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  total += avg(tI) + avg(tR) + avg(tC);
  console.log(`${name.padEnd(14)} ${img.w}x${img.h} regions ${String(regs.length).padStart(2)}  init ${avg(tI).toFixed(0)} ms  refine ${avg(tR).toFixed(0)} ms  clean ${avg(tC).toFixed(0)} ms${err}`);
}
console.log(`total ${total.toFixed(0)} ms`);
