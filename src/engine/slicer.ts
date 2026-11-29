/**
 * Splits tall webtoon images into analysable chunks, preferring cut lines through blank
 * gutters so no speech bubble is cut in half.
 */
export interface Chunk {
  y: number;
  h: number;
  /** overlap with the previous chunk (px) — regions there may be duplicated */
  overlapTop: number;
}

function rowStats(luma: Uint8Array, w: number, y: number): { std: number; mean: number } {
  let s = 0, ss = 0;
  const step = w > 1200 ? 2 : 1;
  let n = 0;
  for (let x = 0; x < w; x += step) {
    const v = luma[y * w + x];
    s += v;
    ss += v * v;
    n++;
  }
  const mean = s / n;
  return { std: Math.sqrt(Math.max(0, ss / n - mean * mean)), mean };
}

export function planChunks(w: number, h: number, luma: Uint8Array | null, maxAspect = 2.1, targetAspect = 1.45): Chunk[] {
  if (h <= w * maxAspect) return [{ y: 0, h, overlapTop: 0 }];
  const T = Math.round(w * targetAspect);
  const chunks: Chunk[] = [];
  let start = 0;
  let overlapTop = 0;
  while (h - start > T * 1.3) {
    const ideal = start + T;
    let cut = -1;
    if (luma) {
      // find a band of >= 3 consecutive near-uniform rows near the ideal cut
      const lo = Math.max(start + Math.round(T * 0.55), 0);
      const hi = Math.min(h - Math.round(T * 0.3), ideal + Math.round(T * 0.3));
      let bestScore = Infinity;
      let run = 0;
      for (let y = lo; y < hi; y++) {
        const st = rowStats(luma, w, y);
        if (st.std < 4) {
          run++;
          if (run >= 3) {
            const yc = y - 1;
            const score = Math.abs(yc - ideal);
            if (score < bestScore) {
              bestScore = score;
              cut = yc;
            }
          }
        } else run = 0;
      }
    }
    if (cut > 0) {
      chunks.push({ y: start, h: cut - start, overlapTop });
      start = cut;
      overlapTop = 0;
    } else {
      const ov = Math.round(T * 0.14);
      chunks.push({ y: start, h: ideal + ov - start, overlapTop });
      start = ideal - ov;
      overlapTop = ov * 2;
    }
  }
  chunks.push({ y: start, h: h - start, overlapTop });
  return chunks;
}
