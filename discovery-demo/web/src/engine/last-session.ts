/**
 * LAST-PLAYS-SEED-001 (owner, 2026-12-06): "maybe the songs the user played last time in the app become the
 * starting songs for next time they open their app to better steer and inform their algorithim."
 *
 * The songs the listener actually PLAYED in their most recent listening session, newest first, as run-only
 * starting points for the open fill (START-QUEUE-100-001). Like NEXT-FAV-COLD-001's starters they are never
 * written into the visible starting songs the listener edits — they steer one run and are gone.
 *
 * A play qualifies when it actually completed or replayed, or a v2 `partial` row says at least half was heard.
 * A like or save alone does not prove the song was played. A song whose last word that session was a skip
 * is left out — a skip is the listener steering AWAY. Sessions are the rows' own `session` ids when the app
 * recorded them (v2), else plays clustered by the listening session timeout.
 */
import type { Dict } from './shape';
import { IDLE_LIMIT_MS } from './session';

export interface PlayRow {
  key: string;
  kind: string;
  ts: number;
  track?: Record<string, unknown> | null;
  coverage?: number | null;
  session?: string | null;
}

/** A gap of at least this long separates plays with no recorded session id. */
const SESSION_GAP_S = IDLE_LIMIT_MS / 1000;
/** How many of last session's plays lead the next open fill. */
export const LAST_SESSION_SEEDS_MAX = 5;

const QUALIFYING = new Set(['complete', 'replay']);
const qualifies = (r: PlayRow): boolean =>
  QUALIFYING.has(r.kind) || (r.kind === 'partial' && typeof r.coverage === 'number' && r.coverage >= 0.5);
/** The kinds that say anything about hearing the song (they place it in a session and can veto it). */
const PLAYLIKE = new Set([...QUALIFYING, 'partial', 'skip']);

/**
 * The tracks of the listener's most recent finished-or-current session, newest play first, deduped by key,
 * capped at [LAST_SESSION_SEEDS_MAX]. Rows without a stored track cannot start a run and are skipped.
 */
export function lastSessionSeeds(rows: readonly PlayRow[], max = LAST_SESSION_SEEDS_MAX): Dict[] {
  const plays = rows.filter((r) => PLAYLIKE.has(r.kind) && r.key).sort((a, b) => b.ts - a.ts);
  if (!plays.length) return [];
  // The newest play anchors the session: same recorded id when there is one, else the one-hour window.
  const anchor = plays[0]!;
  const session: PlayRow[] = [anchor];
  for (let i = 1; i < plays.length; i++) {
    const r = plays[i]!;
    const prev = session[session.length - 1]!;
    const sameById = anchor.session != null && r.session != null ? r.session === anchor.session : null;
    const sameByGap = prev.ts - r.ts < SESSION_GAP_S;
    if (sameById === true || (sameById === null && sameByGap)) session.push(r);
    else if (sameById === false) continue; // another session's row between this one's (ids interleave safely)
    else break; // gap too wide: everything older is an earlier sitting
  }
  // A song's LAST word that session decides: a final skip vetoes it however well it played earlier.
  const verdict = new Map<string, PlayRow>();
  for (const r of session) if (!verdict.has(r.key)) verdict.set(r.key, r); // newest first, so first write wins
  const out: Dict[] = [];
  for (const [, r] of verdict) {
    if (r.kind === 'skip' || !qualifies(r)) continue;
    const t = r.track;
    if (!t || typeof t !== 'object' || !t['key']) continue;
    out.push(t as Dict);
    if (out.length >= max) break;
  }
  return out;
}
