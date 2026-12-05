/** IndexedDB backend for the Store (one object store per table). Used in the WebView; tests use MemoryBackend. */
import { openDB, type IDBPDatabase } from 'idb';
import type { Backend, Table } from './store';
import { bootMark } from './boot-marks';

const TABLES: Table[] = ['kv', 'seeds', 'feedback', 'impressions', 'cache', 'vectors', 'transfer'];

export async function openIdbBackend(name = 'airwave-discovery'): Promise<Backend> {
  const db: IDBPDatabase = await openDB(name, 1, {
    upgrade(d) {
      for (const t of TABLES) if (!d.objectStoreNames.contains(t)) d.createObjectStore(t);
    },
  });
  return {
    async load() {
      const out: Partial<Record<Table, [string, unknown][]>> = {};
      for (const t of TABLES) {
        const keys = await db.getAllKeys(t);
        const vals = await db.getAll(t);
        out[t] = keys.map((k, i) => [String(k), vals[i]]);
        bootMark(`${t}(${keys.length})`);
      }
      return out;
    },
    async put(t, k, v) {
      await db.put(t, v, k);
    },
    async putMany(t, entries) {
      const tx = db.transaction(t, 'readwrite');
      for (const [key, value] of entries) void tx.store.put(value, key);
      await tx.done;
    },
    async del(t, k) {
      await db.delete(t, k);
    },
    async delMany(t, keys) {
      const tx = db.transaction(t, 'readwrite');
      for (const k of keys) void tx.store.delete(k);
      await tx.done;
    },
    async clear(t) {
      await db.clear(t);
    },
  };
}
