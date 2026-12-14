/**
 * SIMILAR-SOUND-001: a measured sound match, not a genre/artist/metadata guess. A percentage is the
 * app's calibrated DCLAP cosine score (calibrateAudio); it is NOT a probability that two listeners
 * would call the songs alike. Missing vectors never pass, however well metadata matches.
 */
import { calibrateAudio, RELATION, tempoFit } from './engine';
import { similarity, type Tag } from './genres';
import { cosine, DIM } from './audio';
import { matchRecordings } from './identity';

export const SIMILAR_MIN = 40;
export const SIMILAR_MAX = 95;
export const SIMILAR_DEFAULT = 70;
export const SIMILAR_LIMIT = 10;
/** SIMILAR-MIN-001 (owner, 2026-11-19): "find similar song should at bare minimum find 3 similar songs". */
export const SIMILAR_FLOOR = 3;
export const isSimilarityPercent = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= SIMILAR_MIN && n <= SIMILAR_MAX;

export type SoundTrack = { key: string; title: string; artists: string[]; [key: string]: unknown };
export interface SoundHit<T extends SoundTrack> { track: T; match: number; cosine?: number; /** Below the chosen percentage: one of the closest, added to reach SIMILAR_FLOOR. */ below?: boolean }
/** Both vectors must be real, same-model 512-dimensional vectors; the caller retrieves them by model + preprocessing id. */
export function measureSound(a: ArrayLike<number> | null, b: ArrayLike<number> | null): { match: number; cosine: number } | null {
  if (!a || !b || a.length !== DIM || b.length !== DIM) return null;
  const sim = cosine(a, b);
  if (!Number.isFinite(sim)) return null;
  // An empty embedding is not a measurement. Orthogonal unit vectors are.
  if (sim === 0 && (!Array.prototype.some.call(a, Boolean) || !Array.prototype.some.call(b, Boolean))) return null;
  return { match: Math.round(calibrateAudio(sim) * 100), cosine: sim };
}

export function soundMatch(a: ArrayLike<number> | null, b: ArrayLike<number> | null): number | null {
  return measureSound(a, b)?.match ?? null;
}

/** Prioritize scarce preview work and sort unmeasured fallbacks. This never supplies a sound percentage. */
export function relatedEvidence(seed: SoundTrack, t: SoundTrack): number {
  const tags = (x: SoundTrack) => ((x['tags'] ?? []) as Tag[]).filter(g => !g.inferred);
  const genre = similarity(tags(seed), tags(t)) ?? 0;
  const tempo = tempoFit(seed['bpm'] as number | null, t['bpm'] as number | null) ?? 0;
  const artist = t.artists.some(a => seed.artists.includes(a)) ? 1 : 0;
  let link = 0;
  for (const p of (t['provenance'] ?? []) as { seed: string; relation: string; rank?: number }[]) {
    const rel = RELATION[p.relation];
    if (p.seed === seed.key && rel?.[2]) link = Math.max(link, rel[0] / (1 + 0.03 * Math.max(0, p.rank ?? 0)));
  }
  return 0.4 * genre + 0.35 * link + 0.15 * tempo + 0.1 * artist;
}

/** Keep the best sound match for a recording, not the same song on six providers. Keep an existing list untouched. */
export function selectSimilar<T extends SoundTrack>(seed: T, existing: T[], candidates: SoundHit<T>[], minimum: number, limit = SIMILAR_LIMIT, floor = SIMILAR_FLOOR): SoundHit<T>[] {
  if (!isSimilarityPercent(minimum)) throw new RangeError(`Sound match must be ${SIMILAR_MIN}–${SIMILAR_MAX}%.`);
  if (limit <= 0) return [];
  const picked: SoundHit<T>[] = [];
  const fresh = (hit: SoundHit<T>) => ![seed, ...existing, ...picked.map((x) => x.track)].some((t) => t.key === hit.track.key || matchRecordings(t, hit.track).verdict === 'same');
  const ranked = [...candidates].filter((h) => Number.isFinite(h.match)).sort((a, b) =>
    b.match - a.match || (b.cosine ?? 0) - (a.cosine ?? 0));
  for (const hit of ranked.filter((h) => h.match >= minimum)) {
    if (!fresh(hit)) continue;
    picked.push(hit);
    if (picked.length >= limit) break;
  }
  // SIMILAR-MIN-001: fewer than three reached the percentage, so the next closest measured songs make up
  // three, each marked as below it. Still measured sound, never a guess.
  for (const hit of ranked.filter((h) => h.match < minimum)) {
    if (picked.length >= Math.min(floor, limit)) break;
    if (fresh(hit)) picked.push({ ...hit, below: true });
  }
  return picked;
}
