/**
 * NEXT-FAV-COLD-001 (owner, 2026-11-23): "the find my new favorite button should work without a starting song and
 * with no songs in queue. It should use the users listening algorithm, taste map, and favorite artist to find music
 * the user would like".
 *
 * With no starting song and an empty queue, a run still has three things to go on, and this picks the artists it
 * starts from out of them:
 *   1. the starred artists (ARTIST-FAV-001) — the listener said these outright, so they come first;
 *   2. what the listening algorithm has learned — the artists of the songs liked, saved, replayed or played to the
 *      end, weighted by how strong the judgement was and how recent it is;
 *   3. the taste map's colours (COLOR-DISCOVERY-001) — each colour names reference artists, and the strongest
 *      colours fill any room left, so a listener whose history is thin still starts somewhere true to their sound.
 *
 * The result is run-only: these are never written into the listener's starting songs or their starred artists. The
 * taste map also keeps its usual jobs — it scores the candidates and asks for music of its own during gathering.
 */
import { fold } from './identity';
import { colourArtists, type Colour } from './taste-gather';
import { SUBS } from './genre-table';

type Dict = Record<string, unknown>;

/** One artist a seedless run starts from, and why it was picked (shown in the run's reason). */
export interface ColdStarter {
  name: string;
  from: 'starred' | 'listening' | 'taste';
}

export interface ColdRow {
  kind: string;
  ts: number;
  track?: Dict | null;
}

/** How much each kind of event says the listener likes that artist. Everything else says nothing. */
const WEIGHT: Record<string, number> = { like: 6, save: 6, keep: 5, replay: 4, complete: 2, qualified: 1 };
/** A judgement from the last fortnight counts double; older ones fade to a third over a year. */
const HALF_LIFE_DAYS = 45;

const artistsOf = (track: Dict | null | undefined): string[] => {
  if (!track) return [];
  const list = Array.isArray(track['artists']) ? (track['artists'] as unknown[]) : [];
  const names = list.filter((a): a is string => typeof a === 'string' && a.trim().length > 0);
  if (names.length) return names.slice(0, 3);
  const one = track['artist'];
  return typeof one === 'string' && one.trim() ? [one] : [];
};

/**
 * The artists the listening algorithm has learned to like, strongest first. [] when nothing has been
 * judged yet — a fresh install has no listening to read.
 */
export function listeningArtists(rows: readonly ColdRow[], now: number, want = 6): string[] {
  const score = new Map<string, { name: string; score: number; last: number }>();
  for (const r of rows) {
    const w = WEIGHT[r.kind];
    if (!w) continue;
    const ageDays = Math.max(0, (now - r.ts) / 86400);
    const recency = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    for (const name of artistsOf(r.track)) {
      const key = fold(name);
      if (!key) continue;
      const at = score.get(key) ?? { name, score: 0, last: 0 };
      at.score += w * recency;
      at.last = Math.max(at.last, r.ts);
      score.set(key, at);
    }
  }
  return [...score.values()]
    .sort((a, b) => b.score - a.score || b.last - a.last)
    .slice(0, Math.max(0, want))
    .map((a) => a.name);
}

// A broad family has a genre ID for search, but no artist cell of its own.
// For a seedless start, take one artist per subgenre per round so a single
// style cannot fill the first request. The normal genre-ID searches stay intact.
function startingArtists(key: string): string[] {
  const direct = colourArtists(key);
  if (direct.length) return direct;
  const pools = SUBS.filter(s => s.family === key).map(s => colourArtists(s.key));
  const names = new Set<string>();
  const depth = Math.max(0, ...pools.map(p => p.length));
  for (let i = 0; i < depth; i++) for (const pool of pools) if (pool[i]) names.add(pool[i]!);
  return [...names];
}

/** Reference artists of the strongest colours, strongest colour first, never repeating a name. */
export function tasteArtists(colours: readonly Colour[], want = 6, cursor = 0): string[] {
  const strong = [...colours].filter((c) => c.score > 0).sort((a, b) => b.score - a.score).slice(0, 6);
  const pools = strong.map(c => startingArtists(c.name));
  const out: string[] = [];
  const seen = new Set<string>();
  // One name per colour per lap, so the strongest colour leads but no single colour fills the run.
  for (let lap = 0; out.length < want && lap < 4; lap++) {
    for (const pool of pools) {
      if (out.length >= want) break;
      if (!pool.length) continue;
      const name = pool[(Math.trunc(cursor) + lap) % pool.length] as string;
      if (seen.has(fold(name))) continue;
      seen.add(fold(name));
      out.push(name);
    }
  }
  return out;
}

/** An artist name with the key it is de-duplicated by (fold). */
type Named = { name: string; key: string };

/** The first occurrence of each artist, in order, by fold key. */
const distinct = (names: readonly string[]): Named[] => {
  const seen = new Set<string>();
  const out: Named[] = [];
  for (const name of names) {
    const key = fold(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, key });
  }
  return out;
};

/**
 * The artists a run with no starting song begins from. Stars come first (NEXT-FAV-COLD-001). One slot each is
 * kept for the listening source and for the taste source when they have an artist the stars do not already cover
 * (ARTIST-SPREAD-001), so a long star list cannot crowd them out. Any room left goes to the leftover stars, then to
 * the listening and taste sources alternately.
 */
export function coldStarters(
  input: { starred: readonly string[]; rows: readonly ColdRow[]; colours: readonly Colour[]; now: number; cursor?: number },
  want = 6,
): ColdStarter[] {
  const cap = Math.max(0, Math.trunc(want));
  const starred = distinct(input.starred);
  const starKeys = new Set(starred.map((s) => s.key));
  // A little more than the target from each lane, so leaving out the stars still leaves enough to choose from.
  const pool = cap + starred.length;
  const listening = distinct(listeningArtists(input.rows, input.now, pool)).filter((s) => !starKeys.has(s.key));
  const taste = distinct(tasteArtists(input.colours, pool, input.cursor ?? 0)).filter((s) => !starKeys.has(s.key));

  // One reserved slot each for listening and taste, when they have an artist the stars do not cover.
  const listenPick = listening[0] ?? null;
  const tastePick = taste.find((t) => t.key !== listenPick?.key) ?? null;
  const reserved = (listenPick ? 1 : 0) + (tastePick ? 1 : 0);
  // The stars take what the reserved picks leave. A listener with any star keeps at least one, even at a tiny target.
  const starBudget = Math.max(Math.min(1, starred.length), cap - reserved);

  const out: ColdStarter[] = [];
  const used = new Set<string>();
  const add = (s: Named, from: ColdStarter['from']) => {
    used.add(s.key);
    out.push({ name: s.name, from });
  };
  for (const s of starred.slice(0, starBudget)) add(s, 'starred');
  if (listenPick) add(listenPick, 'listening');
  if (tastePick) add(tastePick, 'taste');

  // Anything still short of the target: the leftover stars, then listening and taste alternately.
  const alternating: { s: Named; from: ColdStarter['from'] }[] = [];
  for (let i = 0; i < Math.max(listening.length, taste.length); i++) {
    const l = listening[i];
    const t = taste[i];
    if (l) alternating.push({ s: l, from: 'listening' });
    if (t) alternating.push({ s: t, from: 'taste' });
  }
  const rest: { s: Named; from: ColdStarter['from'] }[] = [
    ...starred.map((s) => ({ s, from: 'starred' as const })),
    ...alternating,
  ];
  for (const { s, from } of rest) {
    if (out.length >= cap) break;
    if (used.has(s.key)) continue;
    add(s, from);
  }
  return out.slice(0, cap);
}

/** What the run says it started from, for the listener. */
export function coldReason(starters: readonly ColdStarter[]): string {
  if (!starters.length) return '';
  const names = starters.slice(0, 3).map((s) => s.name);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  // ARTIST-SPREAD-001: name each source that was really used, in the order the run took them.
  const label: Record<ColdStarter['from'], string> = {
    starred: 'your starred artists',
    listening: 'your listening',
    taste: 'your sound',
  };
  const parts = [...new Set(starters.map((s) => label[s.from]))];
  const where = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Started from ${where}: ${list}.`;
}
