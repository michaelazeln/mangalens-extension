/** Tiny IndexedDB key/value store with an LRU-ish size cap. */
import type { CacheStore } from './services';

const STORE = 'kv';

export function createIdbCache(dbName = 'mangalens-cache', maxEntries = 3000): CacheStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const open = () => {
    if (dbp) return dbp;
    dbp = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const st = db.createObjectStore(STORE);
          st.createIndex('ts', 'ts');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  };
  const tx = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode).objectStore(STORE);
  const wrap = <T>(r: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  let puts = 0;
  const prune = async () => {
    const st = await tx('readwrite');
    const count = await wrap(st.count());
    if (count <= maxEntries) return;
    const idx = st.index('ts');
    let remove = count - Math.floor(maxEntries * 0.9);
    await new Promise<void>((resolve) => {
      const cur = idx.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c || remove <= 0) return resolve();
        c.delete();
        remove--;
        c.continue();
      };
      cur.onerror = () => resolve();
    });
  };
  return {
    async get(key) {
      try {
        const st = await tx('readonly');
        const rec = (await wrap(st.get(key))) as { ts: number; v: unknown } | undefined;
        return rec ? rec.v : null;
      } catch {
        return null;
      }
    },
    async put(key, value) {
      const st = await tx('readwrite');
      await wrap(st.put({ ts: Date.now(), v: value }, key));
      if (++puts % 25 === 0) prune().catch(() => {});
    },
    async delete(key) {
      const st = await tx('readwrite');
      await wrap(st.delete(key));
    },
    async clear() {
      const st = await tx('readwrite');
      await wrap(st.clear());
    },
    async stats() {
      const st = await tx('readonly');
      return { count: await wrap(st.count()) };
    },
  };
}
