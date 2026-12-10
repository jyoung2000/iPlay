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
 * PRESS-MIN-50-001: how many batches one press may run to reach its target. Each batch is a full pass over the
 * services, excluding what the queue already holds, so a press over a neighbourhood the listener has heard through
 * costs more than one pass. Four passes reach the target from a pool of roughly a fifth, and a dry pool stops on the
 * first batch that adds nothing long before this cap.
 */
export const PRESS_BATCHES = 4;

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

/** PRESS-DATA-001: below this a pass has too little left to ask wide, so it asks what a single run would. */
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

/** Explicit completion only: no provider work on skips, previews outside the list, loops or seeks. */
export function needsListeningDiscovery(
  enabled: boolean,
  kind: string,
  inList: boolean,
  remaining: number,
): boolean {
  // QUEUE-KEEP-DISCOVER-001: a skip is listening too; skipping through a queue must not leave it to run dry.
  // WP3 (A3): a Next press mid-song (partial) is listening as well.
  return enabled && (kind === 'complete' || kind === 'skip' || kind === 'partial') && inList && remaining <= LISTENING_LOW_WATER;
}
