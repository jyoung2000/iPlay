import { accountScope } from './account-storage';

// A browser cannot reopen a file input. Keep the selected bytes in IndexedDB, separate
// from the evictable queue cache and from the metadata that can sync to another device.
const prefix = 'imported:browser:';
export const isBrowserSong = (url: string) => url.startsWith(prefix);
const files = 'songs';
let database: Promise<IDBDatabase> | undefined;

function openMusic(): Promise<IDBDatabase> {
  const n = window.AirwaveNative;
  if (n?.changingSession || (n?.docker && n.linked && !n.localMusicScope))
    throw new Error('Reopen My Music after signing in.');
  const scope = n?.docker ? n.localMusicScope ?? 'guest' : accountScope || 'device';
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('jplay.music.v1.' + scope, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(files);
      r.onerror = () => reject(new Error('Browser storage is unavailable. Allow site storage and try again.'));
      r.onsuccess = () => {
        r.result.onversionchange = () => { r.result.close(); database = undefined; };
        resolve(r.result);
      };
    });
    void database.catch(() => { database = undefined; });
  }
  return database;
}

async function access<T>(write: boolean, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openMusic();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(files, write ? 'readwrite' : 'readonly');
    const request = action(tx.objectStore(files));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new Error('Could not access local music.'));
  });
}

export async function browserSong(url: string): Promise<Blob> {
  const record = await access(false, store => store.get(url));
  if (!(record?.data instanceof ArrayBuffer) || !record.data.byteLength)
    throw new Error('Import this file again on this device to play it.');
  return new Blob([record.data], { type: record.type });
}

export function removeBrowserSong(url: string): Promise<undefined> {
  return access(true, store => store.delete(url));
}

export async function storedBrowserSongs(): Promise<Set<IDBValidKey>> {
  return new Set(await access(false, store => store.getAllKeys()));
}

const types: Record<string,string> = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus', webm: 'audio/webm',
};
export const audioAccept = ['audio/*', ...Object.keys(types).map(ext => '.' + ext)].join(',');

export async function describeSong(file: File) {
  const type = types[file.name.split('.').pop()?.toLowerCase() ?? ''];
  if (!file.size || !type || !document.createElement('audio').canPlayType(type)) return null;
  // A stable file identity even on plain HTTP LAN servers. Sample a bounded amount
  // so large albums do not have to be read in full twice during import.
  const start = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const end = new Uint8Array(await file.slice(-4096).arrayBuffer());
  let id = 2166136261;
  for (const bytes of [new TextEncoder().encode(file.name), start, end])
    for (const b of bytes) id = Math.imul(id ^ b, 16777619);
  const path = (id >>> 0).toString(36) + '-' + file.size.toString(36);
  const name = file.name.replace(/\.[^.]+$/, '').trim();
  const parts = /^(.+?)\s+[-–—]\s+(.+)$/.exec(name);
  return { path, name: file.name, url: prefix + path, title: (parts?.[2] || name || file.name).slice(0,200),
    artist: (parts?.[1] ?? '').slice(0,200), bytes: file.size, type };
}

export async function storeSong(url: string, file: File, type: string): Promise<void> {
  // Materialise one file at a time so moving the original after import is safe.
  // WebKit private browsing can reject Blob values in an otherwise usable database.
  const data = await file.arrayBuffer();
  await access(true, store => store.put({ data, type }, url));
}
