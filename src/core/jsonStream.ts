/**
 * Incrementally extracts complete objects from the "regions" array of a streaming JSON
 * response so bubbles can be rendered while the model is still writing. Also reports the
 * page language as soon as it appears and the moment the regions array is complete (the
 * trailing names / summary are not needed to finish the page).
 */
export class RegionStreamParser {
  private text = '';
  private i = 0;
  private arrayStart = -1;
  private depth = 0; // depth relative to the regions array (1 = inside array)
  private inString = false;
  private escape = false;
  private objStart = -1;
  private done = false;
  /** language code reported before the regions ("lang"), once seen */
  lang = '';
  /** true once the regions array has been closed */
  regionsClosed = false;

  push(chunk: string): unknown[] {
    this.text += chunk;
    const out: unknown[] = [];
    if (this.done) return out;
    if (this.arrayStart < 0) {
      const t = this.text;
      if (!this.lang) {
        const lm = /"lang"\s*:\s*"([^"]{1,16})"/.exec(t);
        if (lm) this.lang = lm[1];
      }
      // either {"regions": [ ... or a bare top-level array
      const m = /"regions"\s*:\s*\[/.exec(t);
      if (m) {
        this.arrayStart = m.index + m[0].length;
      } else {
        const lead = t.replace(/^```(?:json)?\s*/i, '').trimStart();
        if (lead.startsWith('[')) this.arrayStart = t.indexOf('[') + 1;
        else return out;
      }
      this.i = this.arrayStart;
      this.depth = 1;
    }
    const t = this.text;
    for (; this.i < t.length; this.i++) {
      const c = t[this.i];
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (c === '\\') this.escape = true;
        else if (c === '"') this.inString = false;
        continue;
      }
      if (c === '"') {
        this.inString = true;
        continue;
      }
      if (c === '{' || c === '[') {
        if (this.depth === 1 && c === '{') this.objStart = this.i;
        this.depth++;
      } else if (c === '}' || c === ']') {
        this.depth--;
        if (this.depth === 1 && c === '}' && this.objStart >= 0) {
          const slice = t.slice(this.objStart, this.i + 1);
          this.objStart = -1;
          try {
            out.push(JSON.parse(slice));
          } catch {
            /* ignore malformed fragment; final parse will catch it */
          }
        } else if (this.depth === 0) {
          this.done = true;
          this.regionsClosed = true;
          this.i++;
          break;
        }
      }
    }
    return out;
  }

  /** Number of characters received so far (for runaway-output guards). */
  get length() {
    return this.text.length;
  }

  get fullText() {
    return this.text;
  }
}

/** Parse a complete JSON response tolerantly (code fences, trailing commas). */
export function parseJsonLoose(text: string): unknown {
  let t = text.trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(t);
  } catch {
    /* fallthrough */
  }
  const first = Math.min(...['{', '['].map((ch) => (t.indexOf(ch) < 0 ? Infinity : t.indexOf(ch))));
  if (isFinite(first)) {
    const lastObj = t.lastIndexOf('}');
    const lastArr = t.lastIndexOf(']');
    const last = Math.max(lastObj, lastArr);
    if (last > first) {
      const sub = t.slice(first, last + 1).replace(/,\s*([}\]])/g, '$1');
      try {
        return JSON.parse(sub);
      } catch {
        /* fallthrough */
      }
    }
    // cut short (runaway output stopped by us): close what we can
    const cut = t.lastIndexOf('}');
    if (cut > first) {
      const sub = t.slice(first, cut + 1);
      for (const tail of [']}', '}', ']']) {
        try {
          return JSON.parse(sub + tail);
        } catch {
          /* try the next ending */
        }
      }
    }
  }
  return null;
}
