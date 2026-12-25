import { clearStoppedAt, isNewSession, readStoppedAt } from './session';

// Session counters are independent of the durable queue shuffle history.
export const SESSION_PLAYS_KEY = 'airwave.session-plays';

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function readJson(s: KV, key: string): unknown {
  try {
    return JSON.parse(s.getItem(key) ?? 'null') as unknown;
  } catch {
    return null;
  }
}

function writeJson(s: KV, key: string, value: unknown): void {
  try {
    s.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the reset is then best effort for this session.
  }
}

export function readPlays(s: KV): Record<string, number> {
  const v = readJson(s, SESSION_PLAYS_KEY);
  const out: Record<string, number> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
      if (typeof n === 'number' && Number.isInteger(n) && n > 0) out[k] = n;
    }
  }
  return out;
}

export function writePlays(s: KV, plays: Readonly<Record<string, number>>): void {
  writeJson(s, SESSION_PLAYS_KEY, plays);
}

/**
 * Runs at launch and on a foreground return. If audio has been stopped for more than the idle limit,
 * this is a new session: play counts clear and the stop marker is cleared. Returns whether it was fresh.
 */
export function beginFreshSession(s: KV, nowMs: number): boolean {
  if (!isNewSession(readStoppedAt(s), nowMs)) return false;
  writePlays(s, {});
  clearStoppedAt(s);
  return true;
}
