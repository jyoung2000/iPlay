/** DISCOVERY-001: a batch adds songs; its limit never truncates the existing list. */
import { matchRecordings } from './identity';

type Track = Record<string, any>;
type Item = { track: Track; rank?: number; [key: string]: any };

/** QUEUE-KEEP-DISCOVER-001: top up at five songs left, so a run (30-60 s) finishes before the queue runs dry. */
export const LISTENING_LOW_WATER = 5;

export function newDiscoveryTracks<T extends Track>(candidates: T[], existing: Track[]): T[] {
  const seen = [...existing];
  return candidates.filter((track) => {
    if (
      seen.some(
        (old) => old['key'] === track['key'] || matchRecordings(old, track).verdict === 'same',
      )
    )
      return false;
    seen.push(track);
    return true;
  });
}

/**
 * PRESS-MIN-50-001 (owner, 2026-12-09): "the find my favorite button should get atleast 50 songs each time".
 * A press is an explicit ask, so it asks for at least this many songs even when the Settings slider ("New songs per
 * discovery") sits lower. A slider set higher still wins, up to its own maximum.
 */
export const PRESS_MIN_SONGS = 50;

/**
 * PRESS-MIN-50-001: how many batches one press may run to reach its target. The cap is deliberately above four because
 * the owner saw nine additions in pass four and the press stopped below fifty; four passes are not evidence the source
 * neighbourhood is dry. Eight passes let a slow provider trickle continue, while the shared data budget and two dry
 * passes stop it sooner when appropriate.
 */
export const PRESS_BATCHES = 8;

/**
 * PRESS-MIN-50-001: the most songs a press asks any one source for, per starting point. A press is the listener asking
 * by hand for fifty, and forty per source (the default the background runs use) clips the pool before the search has
 * begun. Capped so one press cannot walk off with the whole catalogue.
 */
export const PRESS_SOURCE_CAP = 120;

/**
 * PRESS-DATA-001: the most one press may read, every pass together. Each pass used to get its own per-request cap, so
 * a four-pass press could read four times it on mobile data — and each pass was still clipped at that cap, which is
 * how a press on data ended short. One budget for the whole press: enough for fifty songs and their previews, bounded
 * so a press on mobile data costs no more than this.
 */
export const PRESS_DATA_BYTES = 60 * 1024 * 1024;

/**
 * PRESS-PROGRESS-001 (owner, 2026-12-10): "a progress bar that accurately updates and gives the user a real expectation
 * of how long it will take". Songs arrive in whole passes, not smoothly, so the estimate is built from what the
 * finished passes actually took rather than from elapsed time divided by songs: after one pass we know how long a pass
 * costs and how many songs one brings, and the rest is arithmetic. Before a pass has finished there is nothing honest
 * to predict from, so the answer is null and the button says "usually under a minute".
 */
export interface PressFound {
  /** Songs this press has added so far. */
  added: number;
  /** The fifty (or the slider's higher number) it is trying to add. */
  target: number;
  /** The pass being worked on, counting from one. */
  pass: number;
  /** How many passes this press may run at most. */
  passes: number;
  /** Seconds still to go, or null before the first pass has finished. */
  eta_s: number | null;
}

/** PRESS-PROGRESS-001: an estimate below this is noise, and above it is an excuse. */
export const PRESS_ETA_MIN_S = 4;
export const PRESS_ETA_MAX_S = 1800;

export function pressEta(input: { added: number; target: number; passSecs: readonly number[]; passElapsedS?: number; elapsedS?: number }): number | null {
  const found = Math.max(0, Math.round(input.added));
  const left = Math.max(0, Math.round(input.target) - found);
  if (left === 0) return 0;
  // On a live phone, wall time includes provider lookups, pacing, audio work and native retries. Pass duration alone
  // misses all the waiting outside the measured gather call and clamps a slow press into a false four-minute promise.
  // Once at least one song has arrived, use the complete observed press rate; job polling ages this estimate every tick.
  if (input.elapsedS !== undefined && found > 0 && input.elapsedS > 0) {
    return Math.min(PRESS_ETA_MAX_S, Math.max(PRESS_ETA_MIN_S, Math.round((left * input.elapsedS) / found)));
  }
  const done = input.passSecs.length;
  if (done === 0) return null;
  const perPass = found / done;
  if (!(perPass > 0)) return null;
  const passesLeft = Math.ceil(left / perPass);
  const avg = input.passSecs.reduce((a, b) => a + b, 0) / done;
  const spentNow = Math.max(0, Math.min(avg, input.passElapsedS ?? 0));
  const total = Math.max(0, avg * passesLeft - spentNow);
  return Math.min(PRESS_ETA_MAX_S, Math.max(PRESS_ETA_MIN_S, Math.round(total)));
}

/** PRESS-DATA-001: below this a pass has too little left to ask wide, so it asks what a single run would ask. */
export const PRESS_DATA_MIN_BYTES = 12 * 1024 * 1024;

export function appendDiscovery<T extends Item>(existing: T[], incoming: T[], limit: number): T[] {
  const fresh = new Set(
    newDiscoveryTracks(
      incoming.map((x) => x.track),
      existing.map((x) => x.track),
    ),
  );
  return [...existing, ...incoming.filter((x) => fresh.has(x.track)).slice(0, limit)].map(
    (x, i) => ({ ...x, rank: i + 1 }),
  );
}

/**
 * QUEUE-FILL-KEEP-001 (owner, 2026-12-13): "the queue changes on android apk when i scroll down and come back up,
 * ensure the now playing discover queue keeps continuity". One run shows its rows in phases (a provisional first
 * wave, then the ranked list, then the final one), and each phase chooses afresh; appending that choice onto the
 * stored queue replaced the rows the earlier phase had already put on screen (measured: 4 rows gone after the first
 * wave, 23 swapped at the end). A row a run has shown stays where it is: `shown` is the run's own last answer, and the
 * rows it ADDED (not in `before`, the queue when the run started) that are not in the stored queue are kept, in their
 * order, refreshed by key from this phase's `batch` (its genres, scores and reasons), before the batch's genuinely new
 * rows. The whole run still adds at most `limit`. `stored` is the truth for everything else: a row the listener
 * removed meanwhile (Clear, X, a playlist load) is not brought back, and `drop` says which kept rows must go too
 * (one the listener cleared or heard since it was shown).
 */
export function appendFillPhase<T extends Item>(stored: T[], shown: T[], batch: T[], limit: number, o: { before?: T[]; drop?: (x: T) => boolean; refresh?: T[] } = {}): T[] {
  const inStore = new Set(stored.map((x) => x.track.key));
  const wasThere = new Set((o.before ?? []).map((x) => x.track.key));
  const byKey = new Map(batch.map((x) => [x.track.key, x] as const));
  // DISCOVER-LEAN-001: a kept row the phase did not choose again still takes this phase's reading of it (its release
  // date, genres, factors), from `refresh`: the phase's scoring of every candidate. Before, a row shown by the first
  // ranking kept that ranking's blank copy for good, so nine rows in ten reached the queue without a year or a genre.
  const fallback = new Map((o.refresh ?? []).map((x) => [x.track.key, x] as const));
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const x of shown) {
    const k = x.track.key;
    if (inStore.has(k) || wasThere.has(k) || seen.has(k) || o.drop?.(x)) continue;
    seen.add(k);
    const fresh = byKey.get(k) ?? fallback.get(k);
    kept.push(fresh ? { ...x, ...fresh } : x);
  }
  return appendDiscovery([...stored, ...kept], batch.filter((x) => !seen.has(x.track.key)), Math.max(0, limit - kept.length));
}

/** Explicit completion only: no provider work on skips, previews outside the list, loops or seeks. */
export function needsListeningDiscovery(
  enabled: boolean,
  kind: string,
  inList: boolean,
  remaining: number,
  // QUEUE-RUNWAY-001: the caller's runway (runwayLowWater); the old five when not given.
  lowWater: number = LISTENING_LOW_WATER,
): boolean {
  // QUEUE-KEEP-DISCOVER-001: a skip is listening too; skipping through a queue must not leave it to run dry.
  // WP3 (A3): a Next press mid-song (partial) is listening as well.
  return enabled && (kind === 'complete' || kind === 'skip' || kind === 'partial') && inList && remaining <= lowWater;
}
