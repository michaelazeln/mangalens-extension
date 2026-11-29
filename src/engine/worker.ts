/// Web Worker entry: heavy pixel work off the page's main thread.
import { engineHandle, type EngineRequest } from './host';

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
};

ctx.onmessage = (e: MessageEvent) => {
  const { id, msg } = e.data as { id: number; msg: EngineRequest };
  if (msg.op === 'encode') {
    // encode a rendered page off the main thread
    (async () => {
      const oc = new OffscreenCanvas(msg.bitmap.width, msg.bitmap.height);
      const g = oc.getContext('2d');
      if (!g) throw new Error('no 2d context');
      g.drawImage(msg.bitmap, 0, 0);
      msg.bitmap.close();
      return oc.convertToBlob({ type: msg.type, quality: msg.quality });
    })().then(
      (blob) => ctx.postMessage({ id, ok: true, result: blob }),
      (err) => ctx.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return;
  }
  try {
    const t0 = performance.timeOrigin + performance.now();
    const { result, transfer } = engineHandle(msg);
    ctx.postMessage({ id, ok: true, result, t: [t0, performance.timeOrigin + performance.now()] }, transfer);
  } catch (err) {
    ctx.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
