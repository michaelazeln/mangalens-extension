/**
 * Loader that runs in every iframe. When a frame turns out to hold comic pages (readers embedded
 * by aggregator sites), it asks the background to start the full MangaLens content script there.
 * Kept tiny on purpose: most frames are ads and embeds.
 */
import { frameLooksLikeComic, watchForComics } from './frameDetect';

(() => {
  let top = true;
  try {
    top = window.top === window;
  } catch {
    top = false;
  }
  const w = window as unknown as { __mlFrame?: boolean; __mangalens?: unknown; __mlPending?: [string, Record<string, unknown>][] };
  if (top || w.__mlFrame) return;
  w.__mlFrame = true;
  let requested = false;
  let stop: () => void = () => {};
  const start = (pending?: [string, Record<string, unknown>]) => {
    if (requested || w.__mangalens) return;
    requested = true;
    stop();
    try {
      const p = chrome.runtime.sendMessage({ type: 'ml.injectFrame', pending });
      (p as Promise<unknown> | undefined)?.catch?.(() => {
        requested = false;
      });
    } catch {
      requested = false;
    }
  };
  stop = watchForComics(() => start());
  // the panel in the top frame asked every frame to translate: look again, less strictly
  chrome.runtime.onMessage.addListener((msg: any, _sender: unknown, sendResponse: (r: unknown) => void) => {
    if (w.__mangalens) return false;
    if (msg?.type === 'ml.ping') {
      sendResponse({ app: false });
      return false;
    }
    if (msg?.type === 'ml.cmd' && msg.relayed && (msg.cmd === 'translate-all' || msg.cmd === 'translate-visible') && frameLooksLikeComic(true)) {
      start([msg.cmd, { force: !!msg.force }]);
    }
    return false;
  });
})();
