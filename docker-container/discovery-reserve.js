// Shared by Docker, the foreground player and the Android Auto service.
// This is a supply of Discover candidates, independent of the audio cache.
export const UNHEARD_MINIMUM = 50;
// Allow for a 180s search and 20s to prepare the first song at 10s per skip.
export const REFILL_AT = UNHEARD_MINIMUM + Math.ceil((180 + 20) / 10);

export function recording(t) {
  const fold = s => typeof s === 'string' ? s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '';
  const first = Array.isArray(t?.artists) && t.artists.find(a => typeof a === 'string' && a.trim());
  const artist = fold(first) || fold(t?.artist), title = fold(t?.title);
  return artist && title ? artist + '\0' + title : '';
}

// A start may only have a key (e.g. a rapid Next). Match its other copies
// even when the played row comes AFTER them in the latest synced order.
export function countUnheard(rows, heard, eligible, trackOf = row => row) {
  const played = new Set(), keys = new Set(), names = new Set();
  for (const row of rows) {
    const t = trackOf(row);
    if (!t?.key || t.radio_station || t.kind === 'radio-programme') continue;
    if (heard(t)) {
      const name = recording(t);
      if (name) played.add(name);
    } else if (!keys.has(t.key) && eligible(t, row)) {
      keys.add(t.key);
      names.add(recording(t) || t.key);
    }
  }
  for (const name of played) names.delete(name);
  return names.size;
}
