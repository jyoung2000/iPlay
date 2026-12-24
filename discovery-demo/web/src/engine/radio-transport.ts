import type { RadioSnapshot } from './radio-client';
import { hubRequest } from './downloads';

// Separate tabs can share the cookie without taking over one another's player.
let listener: string | undefined;
export function dockerRadio<T>(command: Record<string, unknown>): Promise<T> {
  listener ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  // The Android car UI needs the station list. Docker only needs the selected
  // entry, even when a search has returned thousands of stations.
  const { stations: _list, station, ...fields } = command;
  const iheartId = (station as { iheartId?: string } | undefined)?.iheartId;
  return hubRequest<T>('radio', { ...fields, listener, ...(iheartId ? { iheartId } : {}) });
}

/** RADIO-FIRST-START-001: the first start after an install waits while the phone unpacks its bundled decoder. */
export const radioNativeTimeout = (op: unknown): number => (op === 'start' ? 60000 : op === 'metadata' || op === 'request' ? 20000 : 15000);
export async function radioNative<T = RadioSnapshot>(q: Record<string, unknown>): Promise<T> {
  if (typeof window !== 'undefined' && window.AirwaveNative?.docker) return dockerRadio<T>(q);
  const c = new AbortController(), timeout = setTimeout(() => c.abort(), radioNativeTimeout(q.op));
  try { const r = await fetch('/radio-native?q=' + encodeURIComponent(JSON.stringify(q)), { cache: 'no-store', signal: c.signal }); const v = await r.json() as T & { error?: string }; if (!r.ok || v.error && !('state' in v)) throw Error(v.error || 'Radio request failed'); return v; } finally { clearTimeout(timeout); }
}
