/**
 * A song the listener picks from search must be fetched when it is not on the phone yet, so the
 * native queue has a file to play instead of waiting forever for one nobody asked for.
 *
 * Only asks when this app can download here (an installed shell); a plain browser has nothing to fetch with.
 */
import type { Track } from './api';

export function searchPlayNeedsDownload(
  track: Pick<Track, 'key'>,
  o: { downloadsOn: boolean; isReady: (t: Track) => boolean },
): boolean {
  return o.downloadsOn && !o.isReady(track as Track);
}
