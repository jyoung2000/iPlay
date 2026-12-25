// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { heardIn, unionHeard, QUEUE_STARTED_KEY, rememberQueueStarts, startedOnRecord } from './shuffle-order';
import { SESSION_STOPPED_KEY, writeStoppedAt } from './session';
import {
  SESSION_PLAYS_KEY,
  beginFreshSession,
  readPlays,
  writePlays,
} from './session-state';

const MIN = 60_000;

function store(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    key: (i: number) => Array.from(m.keys())[i] ?? null,
    removeItem: (k: string) => void m.delete(k),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
  } as Storage;
}

describe('fresh session on open', () => {
  it('a pause of one hour clears the play counts and the stop marker', () => {
    const s = store();
    writePlays(s, { a: 2 });
    writeStoppedAt(s, 0);
    expect(beginFreshSession(s, 60 * MIN)).toBe(true);
    expect(readPlays(s)).toEqual({});
    expect(s.getItem(SESSION_STOPPED_KEY)).toBeNull();
  });

  it('one millisecond short of an hour is still the same session', () => {
    const s = store();
    writePlays(s, { a: 2 });
    writeStoppedAt(s, 0);
    expect(beginFreshSession(s, 60 * MIN - 1)).toBe(false);
    expect(readPlays(s)).toEqual({ a: 2 });
    expect(s.getItem(SESSION_STOPPED_KEY)).toBe('0');
  });

  it('no stop marker means nothing to reset', () => {
    const s = store();
    writePlays(s, { a: 2 });
    expect(beginFreshSession(s, 99 * MIN)).toBe(false);
    expect(readPlays(s)).toEqual({ a: 2 });
  });
});

describe('play counts storage', () => {
  it('ignores junk entries and keeps whole positive counts', () => {
    const s = store();
    s.setItem(SESSION_PLAYS_KEY, JSON.stringify({ a: 2, b: 'x', c: -1, d: 0.5 }));
    expect(readPlays(s)).toEqual({ a: 2 });
  });

  it('round-trips what was written', () => {
    const s = store();
    writePlays(s, { a: 1, b: 3 });
    expect(readPlays(s)).toEqual({ a: 1, b: 3 });
  });
});

describe('queue shuffle eligibility', () => {
  it('retains starts through an idle reset, including older zero-second skips', () => {
    localStorage.clear();
    const keys = Array.from({length:3100}, (_,i) => 't'+i);
    rememberQueueStarts(keys);
    writeStoppedAt(localStorage, 0);
    writePlays(localStorage, { t0: 1 });
    expect(beginFreshSession(localStorage, 60 * MIN)).toBe(true);
    expect(readPlays(localStorage)).toEqual({});
    expect([...startedOnRecord()]).toEqual(keys);
    localStorage.clear();
  });

  it('unions out-of-order car snapshots with the phone and server history', () => {
    localStorage.clear();
    localStorage.setItem(QUEUE_STARTED_KEY, JSON.stringify(['phone']));
    rememberQueueStarts(['a','b','c']);
    rememberQueueStarts(['a','b']);
    expect([...startedOnRecord()]).toEqual(['phone','a','b','c']);
    const heard = unionHeard(heardIn({ x:{partial:true}, z:{skip:true}, y:{complete:true} }), startedOnRecord());
    expect(heard).toEqual(new Set(['phone','a','b','c','x','z','y']));
    localStorage.clear();
  });
});
