/**
 * Paths, budgets and the recommender's starting configuration. TypeScript port of
 * server/airwave_discovery/config.py. Paths and environment are server concerns and are not ported;
 * the budgets, weights and engine tuning are the values the engine uses.
 */

import { TASTE_WEIGHT } from './taste';

export const MB = 1_000_000;
export const GB = 1_000_000_000;

export const STORAGE = {
  hardCap: 5 * GB,
  target: Math.trunc(4.5 * GB),
  runtime: Math.trunc(1.2 * GB),
  models: Math.trunc(0.8 * GB),
  database: 1 * GB,
  artwork: Math.trunc(0.25 * GB),
  tempAudio: Math.trunc(0.25 * GB),
  logs: Math.trunc(0.1 * GB),
  freeDiskFloor: 512 * MB,
} as const;

export const TRANSFER = {
  daily: 100 * MB,
  perRequest: 20 * MB,
  // One preview clip is ~0.48 MB at 128 kb/s; anything far larger is not a 30-second preview.
  perAudioFile: Math.trunc(1.5 * MB),
} as const;

export const FACTORS = ['audio', 'genre', 'artist', 'provider', 'feedback', 'tempo', 'freshness', 'novelty'] as const;
export type Factor = (typeof FACTORS)[number];
export type Weights = Record<Factor, number>;

// Factors that say something about how well a candidate fits the seeds. Freshness and novelty are
// properties of the candidate alone, so they do not raise the evidence coverage of a match.
export const AFFINITY_FACTORS: Factor[] = ['audio', 'genre', 'artist', 'provider', 'feedback', 'tempo'];

export interface TierShares {
  strong: number;
  related: number;
  emerging: number;
  experimental: number;
}

export interface EngineConfig {
  /** Safe arithmetic override of the final discovery score; absent keeps exact built-in ranking. */
  rankingFormula?: string | null;
  weights: Weights;
  /**
   * Weight of the feedback factor in the evidence coverage (the "seed fit" line). Absent means
   * `weights.feedback`, which is also the feedback weight in the affinity mean. ALGO-MANAGER-001.
   */
  seedFeedbackWeight?: number;
  /** Share of listening taste blended into the affinity (v1); v2 scales its evidence-aware share by tasteWeight / TASTE_WEIGHT. */
  tasteWeight: number;
  tiers: TierShares;
  bestSeedShare: number;
  coverageFloor: number;
  genreProviderOverlap: number;
  maxPerArtist: number;
  queueSize: number;
  perSourceCap: number;
  mergedCap: number;
  audioCandidatesPerRequest: number;
  newReleaseDays: number;
  feedbackHalfLifeDays: number;
  exposurePenalty: number;
  exposurePenaltyMax: number;
  exposureWindowDays: number;
  artistSkipThreshold: number;
}

export const DEFAULT_WEIGHTS: Weights = {
  audio: 0.35, genre: 0.15, artist: 0.15, provider: 0.1, feedback: 0.1, tempo: 0.05, freshness: 0.05, novelty: 0.05,
};

/**
 * What the Familiar–Adventurous slider does to a weight: [multiplier at Familiar, multiplier at Adventurous], 1 in
 * the middle. The scorer and the formula notes both read these, so the notes cannot drift from the scoring.
 */
export const MODE_MULTIPLIERS: Partial<Record<Factor, readonly [number, number]>> = {
  audio: [1.3, 1.0],
  artist: [1.3, 0.7],
  provider: [1.2, 1.0],
  novelty: [0.3, 2.5],
};
/** AGE-SLIDER-001: a full “Newer” lean multiplies the freshness weight by this (the old checkbox's 5×). */
export const FRESH_WEIGHT_MULTIPLIER = 5.0;
/** POP-SLIDER-001: how far a popularity mismatch can pull a score down (floor of the multiplier). */
export const POP_FLOOR = 0.25;
/** AGE-SLIDER-001: how far a release-age mismatch can pull a score down (floor of the multiplier). */
export const AGE_FLOOR = 0.25;
/**
 * DISCOVER-LEAN-001: past half lean the floor falls toward this, so at the end of a dial a mismatched song keeps a
 * tenth of its score, not a quarter. Measured before: at full Underground every mainstream row kept 25%, and since
 * they all did, their order was unchanged and the less-followed rows only ever reached the middle of the list.
 */
export const LEAN_FLOOR_FULL = 0.1;
/**
 * DISCOVER-LEAN-001: how far from the middle a dial must sit (in lean units, 2*slider-1) before it adds gathering
 * lanes or judges songs with no data. Inside the band a run is exactly the run it was before.
 */
export const LEAN_DEADBAND = 0.2;
/**
 * DISCOVER-LEAN-001: past the deadband a song with NO listen data (or no release year) is half a match, not a full
 * one: multiplier 1 - |lean| * UNKNOWN_LEAN_SHARE, so 0.9 at the deadband and 0.5 at the end of the dial. Measured
 * before: at full Underground the list was led by songs with no rank at all, because unknown read as neutral 1.0
 * while every judged mainstream row was pulled to the floor.
 */
export const UNKNOWN_LEAN_SHARE = 0.5;
export function unknownLeanFit(lean: number): number | null {
  return Math.abs(lean) >= LEAN_DEADBAND ? 1 - Math.abs(lean) * UNKNOWN_LEAN_SHARE : null;
}
export function leanFloor(base: number, lean: number): number {
  const t = Math.min(1, Math.max(0, (Math.abs(lean) - 0.5) / 0.5));
  return base - (base - LEAN_FLOOR_FULL) * t;
}
/** AGE-SLIDER-001: where “oldest” sits on the Newer↔Older lean; matches custom discovery's era curve. */
export const AGE_OLDEST = 1960;

export const DEFAULT_ENGINE: EngineConfig = {
  weights: DEFAULT_WEIGHTS,
  tasteWeight: TASTE_WEIGHT,
  tiers: { strong: 0.4, related: 0.3, emerging: 0.2, experimental: 0.1 },
  // Multi-seed blend: best single-seed affinity vs the emphasis-weighted mean over seeds.
  bestSeedShare: 0.7,
  // final = affinity * (coverageFloor + (1 - coverageFloor) * coverage).
  coverageFloor: 0.55,
  // Genre and provider evidence overlap; the genre weight is discounted by this fraction.
  genreProviderOverlap: 0.5,
  maxPerArtist: 2,
  queueSize: 30,
  perSourceCap: 40,
  mergedCap: 200,
  audioCandidatesPerRequest: 20,
  newReleaseDays: 60,
  feedbackHalfLifeDays: 45.0,
  exposurePenalty: 0.04,
  exposurePenaltyMax: 0.16,
  exposureWindowDays: 7.0,
  artistSkipThreshold: 3,
};

export const FEEDBACK_WEIGHTS: Record<string, number> = {
  seed: 6.0, // session only, never written as history
  like: 6.0,
  save: 5.0,
  // KEEP-SIGNAL-001: the listener put this song in one of their own playlists, or spent bytes downloading it. A
  // deliberate statement about the song — stronger than one play, below a star, and never shown as a star.
  keep: 3.5,
  replay: 4.0,
  complete: 3.0,
  qualified: 1.5, // imported play: submitted listen is not proof of completion
  // FEEDBACK-HONEST-001: a song heard a good part of before Next. The most common honest outcome of listening, and
  // it used to have no weight at all, so it taught the ranking nothing. Weaker than an imported play, and scaled
  // further by how much was really heard.
  partial: 1.0,
  dislike: -6.0,
  hide: -3.0,
  skip: -1.0,
};

/**
 * FEEDBACK-HONEST-001: the ways a listener reaches a song by their own decision, rather than being handed it by
 * autoplay. `import:*` is deliberately absent: an imported play is somebody else's history.
 */
export const CHOSEN_ORIGINS = new Set(['explicit', 'search', 'playlist']);
/** How much more a behavioural listen counts when the listener chose the song themselves. */
export const CHOSEN_BOOST = 1.25;

/** Throws when a weight is outside 0..1 or all weights are non-positive, so a typo cannot flip a factor. */
export function validateWeights(w: Weights): Weights {
  for (const k of FACTORS) {
    const v = w[k];
    if (!(v >= 0 && v <= 1)) throw new Error(`weight ${k} must be within 0..1, got ${v}`);
  }
  const total = FACTORS.reduce((s, k) => s + w[k], 0);
  if (total <= 0) throw new Error('at least one weight must be positive');
  return w;
}

export function engineWithWeights(overrides: Partial<Record<string, number>> | null | undefined): EngineConfig {
  if (!overrides || Object.keys(overrides).length === 0) return DEFAULT_ENGINE;
  const w: Weights = { ...DEFAULT_WEIGHTS };
  for (const k of FACTORS) if (k in overrides) w[k] = Number(overrides[k]);
  return { ...DEFAULT_ENGINE, weights: validateWeights(w) };
}
