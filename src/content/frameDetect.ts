/**
 * Cheap check for comic pages inside a frame. Runs in every iframe (ads included), so it must stay
 * tiny: no framework, a throttled observer, and it gives up after a while.
 */
export function frameLooksLikeComic(relaxed = false): boolean {
  if (window.innerWidth < 200 || window.innerHeight < 150) return false;
  const minN = relaxed ? 300 : 400;
  const imgs = document.images;
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    if (!img.naturalWidth) continue;
    const big = (img.naturalWidth >= minN && img.naturalHeight >= minN) || (img.naturalWidth >= 300 && img.naturalHeight >= 1200);
    if (!big) continue;
    const r = img.getBoundingClientRect();
    if (r.width >= 200 && r.height >= 150) return true;
  }
  const cs = document.getElementsByTagName('canvas');
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (c.width < minN || c.height < minN) continue;
    const r = c.getBoundingClientRect();
    if (r.width >= 200 && r.height >= 200) return true;
  }
  const styled = document.querySelectorAll<HTMLElement>('[style*="background"]');
  for (let i = 0; i < styled.length && i < 300; i++) {
    const el = styled[i];
    if (!/url\(/.test(el.style.backgroundImage)) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= 250 && r.height >= 300) return true;
  }
  return false;
}

/** Call `onFound` once the frame shows comic pages (checks on DOM changes, loads and resizes). */
export function watchForComics(onFound: () => void, timeoutMs = 10 * 60_000): () => void {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    timer = null;
    if (done) return;
    if (frameLooksLikeComic()) {
      stop();
      onFound();
    }
  };
  const soon = () => {
    if (!timer && !done) timer = setTimeout(check, 700);
  };
  const mo = new MutationObserver(soon);
  const stop = () => {
    done = true;
    mo.disconnect();
    document.removeEventListener('load', soon, true);
    window.removeEventListener('resize', soon);
    if (timer) clearTimeout(timer);
    clearTimeout(giveUp);
  };
  mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'style'] });
  document.addEventListener('load', soon, true);
  window.addEventListener('resize', soon);
  const giveUp = setTimeout(stop, timeoutMs);
  check();
  return stop;
}
