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
  // START-FAST-002: tables read side by side, so a start can take the small ones without the big ones.
  const loadTables = async (tables: Table[]) => {
    const out: Partial<Record<Table, [string, unknown][]>> = {};
    await Promise.all(tables.map(async (t) => {
      try {
        // Read both lists from one snapshot, even when another tab is updating.
        const tx = db.transaction(t, 'readonly');
        const [keys, vals] = await Promise.all([tx.store.getAllKeys(), tx.store.getAll(), tx.done]);
        out[t] = keys.map((k, i) => [String(k), vals[i]]);
        bootMark(`${t}(${keys.length})`);
      } catch (e) {
        if (t !== 'cache' && t !== 'vectors') throw e;
        // Corrupt disposable data should never prevent a saved library opening.
        out[t] = [];
        bootMark(`${t}(unavailable)`);
      }
    }));
    return out;
  };
  return {
    load: () => loadTables(TABLES),
    loadTables,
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
