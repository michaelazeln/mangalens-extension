export interface BridgeError extends Error {
  code?: string;
}

export interface Bridge {
  call<T = unknown>(method: string, params?: unknown, signal?: AbortSignal): Promise<T>;
  stream<T = unknown>(method: string, params: unknown, onEvent: (e: any) => void, signal?: AbortSignal): Promise<T>;
}

export interface PlatformStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  onChanged(cb: (key: string, value: unknown) => void): void;
}

export interface Platform {
  kind: 'extension' | 'userscript';
  bridge: Bridge;
  storage: PlatformStorage;
  /** bytes of a bundled font file (extension) or downloaded from the CDN (userscript) */
  fontData(file: string, cdn: string): Promise<ArrayBuffer>;
  /** source code of the engine worker */
  workerSource(): Promise<string>;
  onCommand(cb: (cmd: string, data: Record<string, unknown>) => void): void;
  canCapture: boolean;
  download(blob: Blob, filename: string): Promise<void>;
  /** this instance runs inside an iframe (the top frame shows the UI) */
  subframe: boolean;
  /** host of the top-level page, used for per-site settings */
  topHost(): Promise<string>;
  /** deliver a command to the other MangaLens instances in this tab */
  relay(target: 'top' | 'frames', cmd: string, data?: Record<string, unknown>): void;
  /** unique id of this instance (relayed commands carry it as `from`) */
  instanceId: string;
}

/** Host of the top-level page as far as the frame itself can tell (no messaging). */
export function guessTopHost(): string {
  try {
    if (window.top === window) return location.hostname;
  } catch {
    /* ignore */
  }
  try {
    const ao = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
    if (ao && ao.length) return new URL(ao[ao.length - 1]).hostname;
  } catch {
    /* ignore */
  }
  try {
    if (document.referrer) return new URL(document.referrer).hostname;
  } catch {
    /* ignore */
  }
  return location.hostname;
}

export function makeBridgeError(e: { message: string; code?: string; name?: string }): BridgeError {
  const err = new Error(e.message) as BridgeError;
  if (e.name) err.name = e.name;
  if (e.code) err.code = e.code;
  return err;
}

export async function anchorDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.documentElement.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 30000);
}
