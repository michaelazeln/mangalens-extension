/**
 * Lightweight hyphenation for Latin-script targets. Not dictionary-perfect, but it produces
 * break points that look natural in narrow speech bubbles (bet-ter, protec-tion, un-believable).
 */
const VOWELS = new Set('aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüýœ'.split(''));
const DIGRAPHS = ['th', 'sh', 'ch', 'ph', 'wh', 'ck', 'ng', 'qu', 'gh', 'kn', 'wr', 'sc'];
const SUFFIXES = ['tion', 'sion', 'ment', 'ness', 'less', 'able', 'ible', 'ing', 'ful', 'ous', 'ive', 'ize', 'ise', 'ally', 'ers', 'est'];
const PREFIXES = ['un', 're', 'dis', 'pre', 'over', 'under', 'inter', 'super', 'mis', 'non', 'out', 'sub', 'trans', 'counter'];

const isVowel = (c: string) => VOWELS.has(c.toLowerCase());
const isLetter = (c: string) => /\p{L}/u.test(c);

/** Returns break indices (break before word[i]) ordered by preference. */
export function hyphenationPoints(word: string, minLeft = 3, minRight = 3): number[] {
  const w = word;
  const n = w.length;
  if (n < minLeft + minRight) return [];
  // only hyphenate the alphabetic core (keep punctuation attached)
  let start = 0, end = n;
  while (start < n && !isLetter(w[start])) start++;
  while (end > start && !isLetter(w[end - 1])) end--;
  if (end - start < minLeft + minRight) return [];
  const lower = w.toLowerCase();
  const scored: { i: number; s: number }[] = [];
  for (let i = start + minLeft; i <= end - minRight; i++) {
    const a = lower[i - 1], b = lower[i];
    if (!isLetter(a) || !isLetter(b)) continue;
    if (DIGRAPHS.includes(a + b)) continue;
    let s = 0;
    const va = isVowel(a), vb = isVowel(b);
    if (!va && !vb) s += a === b ? 3 : 2; // bet-ter, hun-dred
    else if (va && !vb) {
      // vowel | consonant + vowel  (o-pen, ta-ble) — break after vowel if next-next is vowel
      const c = lower[i + 1];
      s += c && isVowel(c) ? 1.5 : 0.5;
    } else if (!va && vb) s += 0.2;
    else s += 0.1;
    for (const suf of SUFFIXES) if (lower.slice(i, end) === suf) s += 2.5;
    for (const pre of PREFIXES) if (lower.slice(start, i) === pre) s += 2.5;
    // prefer central splits a little
    const mid = (start + end) / 2;
    s -= Math.abs(i - mid) / (end - start) * 0.8;
    if (s > 0.3) scored.push({ i, s });
  }
  scored.sort((p, q) => q.s - p.s);
  return scored.map((p) => p.i);
}

/** Split a word into syllable-like pieces at the best non-overlapping hyphenation points. */
export function hyphenatePieces(word: string, maxPieces = 3): string[] {
  const pts = hyphenationPoints(word);
  if (!pts.length) return [word];
  const chosen: number[] = [];
  for (const p of pts) {
    if (chosen.length >= maxPieces - 1) break;
    if (chosen.every((c) => Math.abs(c - p) >= 3)) chosen.push(p);
  }
  chosen.sort((a, b) => a - b);
  const pieces: string[] = [];
  let last = 0;
  for (const c of chosen) {
    pieces.push(word.slice(last, c));
    last = c;
  }
  pieces.push(word.slice(last));
  return pieces.filter((p) => p.length);
}
