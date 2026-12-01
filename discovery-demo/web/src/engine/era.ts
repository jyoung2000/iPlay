/**
 * ERA-FIT-001 (owner, 2026-11-30): "ensure the app can recommend music based on user listening algorithm ... finding
 * artist in the similar genre niche, time period and size".
 *
 * A song's time period is its release year — the one fact nearly every record carries. The engine already had two
 * readings of a date and neither matches a period: `freshness` rewards whatever is NEW (so a listener of nineties rap
 * was pushed toward this year's releases), and it ignores a year-only release date altogether, which is exactly the
 * precision old catalogue records come with.
 *
 * This is the era twin of ARTIST-SIZE-001: a band taken from the listener's own songs, a fit that only ever weighs a
 * song DOWN, an unknown year that changes nothing, and a floor so a song that fits everything else can still appear.
 * The band widens with the listener's own spread, so somebody who plays every decade is never told what period to like.
 */

export interface ReleaseLike {
  date: string;
  precision: 'day' | 'month' | 'year';
}

/** Four years either side even for a single-era listener: an album and its reissue are the same period. */
export const ERA_MIN_PAD = 4;
/** How much of the listener's own spread is added as tolerance; a listener of every decade ends up with no period. */
export const ERA_SPREAD_PAD = 0.75;
/** Years beyond the band at which the fit halves. */
export const ERA_HALF_LIFE = 8;
/** Never below this for a year alone (ARTIST-SIZE-001's floor is 0.05; a period is a softer signal than a scene). */
export const ERA_FLOOR = 0.25;
/** Nothing before recorded music, and nothing further ahead than an announced release. */
const FIRST_YEAR = 1900;

export interface EraBand {
  /** Earliest year kept at full weight. */
  from: number;
  /** Latest year kept at full weight. */
  to: number;
  /** Middle of the listener's own years (the median), for the reason text. */
  center: number;
  /** How many of the listener's songs had a readable year. */
  evidence: number;
}

const yearOf = (v: unknown): number | null => {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const y = Math.trunc(n);
  return y >= FIRST_YEAR && y <= new Date().getUTCFullYear() + 1 ? y : null;
};

/**
 * The release year of a track, at ANY precision the services answer with. `ageDays`/`freshness` deliberately read only
 * day and month precision (a year is too coarse to call a song new); a period is exactly what a year does say.
 */
export function releaseYear(rel: ReleaseLike | { date?: unknown; precision?: unknown } | null | undefined): number | null {
  if (!rel || typeof rel !== 'object') return null;
  const s = String((rel as { date?: unknown }).date ?? '');
  const m = /^(\d{4})\b/.exec(s);
  return m ? yearOf(m[1]) : null;
}

const quantile = (sorted: readonly number[], q: number): number => {
  if (!sorted.length) return 0;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at), hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
};

/**
 * The period the listener's own music sits in: the middle half of their years (the quartiles), padded so a single-era
 * listener still has room and a listener of every decade ends up with a band that covers everything. null when not one
 * song had a readable year — then nothing is claimed.
 */
export function eraBand(years: readonly (number | null | undefined)[]): EraBand | null {
  const xs = years.map(yearOf).filter((y): y is number => y !== null).sort((a, b) => a - b);
  if (!xs.length) return null;
  const lo = quantile(xs, 0.25), hi = quantile(xs, 0.75);
  const pad = Math.max(ERA_MIN_PAD, (hi - lo) * ERA_SPREAD_PAD);
  return { from: lo - pad, to: hi + pad, center: quantile(xs, 0.5), evidence: xs.length };
}

/**
 * How much of its score a song keeps for its release year: 1 inside the listener's band, halving every
 * ERA_HALF_LIFE years outside it, never below ERA_FLOOR. null — no effect at all — when either year is unknown.
 */
export function eraFit(year: number | null | undefined, band: EraBand | null | undefined): number | null {
  const y = yearOf(year);
  if (y === null || !band) return null;
  const out = Math.max(band.from - y, y - band.to);
  if (out <= 0) return 1;
  return Math.max(ERA_FLOOR, 2 ** (-out / ERA_HALF_LIFE));
}

/** The era fit of a track from its own release field; null when it carries no readable year. */
export function trackEraFit(
  t: { release?: ReleaseLike | { date?: unknown; precision?: unknown } | null },
  band: EraBand | null | undefined,
): number | null {
  return eraFit(releaseYear(t.release ?? null), band);
}

/** The judgements that say the listener LIKES a song, so its year belongs to their period. */
export const ERA_POSITIVE_KINDS = new Set(['like', 'save', 'keep', 'replay', 'complete', 'qualified']);

type Rowish = { kind?: unknown; track?: { release?: unknown } | null };
type Trackish = { release?: unknown };

/**
 * The period to aim a run at: the years of the listener's own starting songs and of the songs their listening says
 * they like. A skip says nothing about a period (one song is not an era), so only positive judgements count.
 * Starting songs are counted twice, because the listener chose those for this run.
 */
export function listeningEraBand(
  seeds: readonly Trackish[],
  rows: readonly Rowish[],
  max = 400,
): EraBand | null {
  const years: (number | null)[] = [];
  for (const s of seeds) {
    const y = releaseYear((s.release ?? null) as ReleaseLike | null);
    if (y !== null) years.push(y, y);
  }
  // Newest judgements first: a listener who has moved on is not held to the period they left years ago.
  const recent = rows.slice(-Math.max(0, max));
  for (const r of recent) {
    if (!ERA_POSITIVE_KINDS.has(String(r.kind ?? ''))) continue;
    const y = releaseYear((r.track?.release ?? null) as ReleaseLike | null);
    if (y !== null) years.push(y);
  }
  return eraBand(years);
}
