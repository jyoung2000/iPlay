/**
 * MOOD-SET-001 (owner, 2026-12-05): "on the discover page allow the listener to see and manually set & lock / unlock
 * their listening mood, the user should be able to pick genres and subgernes to define their listening mood for the
 * recommendation algorithim and the user can lock or unlock their listening mood if they dont want it being passively
 * changed as they listen to music. The user should be able to leave it blank to have a blank listening mode if desired".
 *
 * The listener's own say over the listening mood, kept beside the mood the engine works out from listening
 * (mood-queue.ts). Pure: LocalApi stores the object and applies it.
 *
 *   - auto (nothing stored): the mood follows listening, as before.
 *   - set (genres, not locked): the chosen genres replace the mood now, then listening may move it on. Chosen genres
 *     count like a "Find similar" press at the moment they were set; listening from before that moment is left out.
 *   - locked: the mood is exactly what was locked — the chosen genres, the mood as it stood when Lock was pressed, or
 *     blank — and listening does not change it.
 *   - blank: no mood. Locked, it stays blank; not locked, the mood starts again from the next songs heard.
 */
import { genreIdentity, subIdentity, subShortName } from './genre-identity';
import { FAMILIES, SUBS } from './genre-table';
import { MOOD, type Mood, type MoodPlanVersion, type MoodSignal, type MoodTags } from './mood-queue';

export const MOOD_MANUAL_KEY = 'mood_manual';
export const MOOD_MANUAL_MAX = 12;

/** The mood as it stood when Lock was pressed with nothing chosen by hand. */
export interface FrozenMood { mains: [string, number][]; subs: [string, number][]; leading: string[] }

export interface MoodManual {
  /** 'family:<slug>' or 'sub:<key>', as the genre picker names them. */
  genres: string[];
  locked: boolean;
  /** The listener chose "no mood". */
  blank: boolean;
  /** Unix seconds this was set; listening from before it does not count while it stands. */
  since: number;
  frozen: FrozenMood | null;
}

export type MoodMode = 'auto' | 'set' | 'locked';

export interface MoodState {
  mode: MoodMode;
  locked: boolean;
  blank: boolean;
  genres: { key: string; label: string; color: string | null }[];
  /** The genres the mood leans on right now, strongest first (chosen, frozen, or worked out from listening). */
  leading: string[];
  confidence: number;
}

const FAMILY_BY_SLUG = new Map(FAMILIES.map((f) => [f.slug, f] as const));
const SUB_BY_KEY = new Map(SUBS.map((s) => [s.key, s] as const));
const familyLabel = (name: string) => { const p = name.split(/\s*\/\s*/); return p.length < 2 ? name : `${p.slice(0, -1).join(', ')} & ${p[p.length - 1]}`; };

export function knownMoodKey(k: unknown): k is string {
  if (typeof k !== 'string') return false;
  if (k.startsWith('family:')) return FAMILY_BY_SLUG.has(k.slice(7));
  if (k.startsWith('sub:')) return SUB_BY_KEY.has(k.slice(4));
  return false;
}

export function moodKeyLabel(k: string): string {
  if (k.startsWith('family:')) { const f = FAMILY_BY_SLUG.get(k.slice(7)); return f ? familyLabel(f.name) : k; }
  const s = SUB_BY_KEY.get(k.slice(4));
  return s ? subShortName(s) : k;
}

function moodKeyColor(k: string): string | null {
  if (k.startsWith('family:')) { const f = FAMILY_BY_SLUG.get(k.slice(7)); return (f && genreIdentity(f.name.split(/\s*\/\s*/)[0]!)?.color) ?? null; }
  const s = SUB_BY_KEY.get(k.slice(4));
  return (s && subIdentity(s.name)?.color) ?? null;
}

/** A whole family makes its own subgenres redundant; unknown keys and repeats are dropped; at most twelve are kept. */
export function normaliseMoodGenres(raw: unknown): string[] {
  const keys = [...new Set((Array.isArray(raw) ? raw : []).filter(knownMoodKey))];
  const fams = new Set(keys.filter((k) => k.startsWith('family:')).map((k) => k.slice(7)));
  return keys.filter((k) => !k.startsWith('sub:') || !fams.has(SUB_BY_KEY.get(k.slice(4))!.family)).slice(0, MOOD_MANUAL_MAX);
}

/** What was stored, checked; null for anything unusable (the mood is then automatic). */
export function readMoodManual(raw: unknown): MoodManual | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const since = Number(r['since']);
  if (!Number.isFinite(since) || since <= 0) return null;
  const pairs = (v: unknown): [string, number][] => (Array.isArray(v) ? v : [])
    .filter((p): p is [string, number] => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'number' && Number.isFinite(p[1]) && p[1] > 0).slice(0, 40);
  const fz = r['frozen'] as Record<string, unknown> | null | undefined;
  const frozen: FrozenMood | null = fz && typeof fz === 'object'
    ? { mains: pairs(fz['mains']), subs: pairs(fz['subs']), leading: (Array.isArray(fz['leading']) ? fz['leading'] : []).filter((x): x is string => typeof x === 'string').slice(0, 4) }
    : null;
  const genres = normaliseMoodGenres(r['genres']);
  return { genres, locked: r['locked'] === true, blank: r['blank'] === true && !genres.length, since, frozen: frozen && (frozen.mains.length || frozen.subs.length) ? frozen : null };
}

/**
 * Whether the stored choice still stands at `now`. A lock stands until unlocked. A choice that is not locked stands
 * for as long as the mood remembers anything (MOOD.maxAgeS); after that the mood is listening's alone again.
 */
export function standingManual(m: MoodManual | null, now: number): MoodManual | null {
  if (!m) return null;
  if (m.locked) return m;
  return now - m.since <= MOOD.maxAgeS ? m : null;
}

/** The mood tags a set of picker keys stands for (the same tag names moodTags() gives songs). */
export function manualTags(genres: readonly string[]): MoodTags {
  const mains = new Set<string>();
  const subs = new Set<string>();
  const labels: Record<string, string> = {};
  for (const k of genres) {
    if (k.startsWith('family:')) { mains.add(k); continue; }
    const s = SUB_BY_KEY.get(k.slice(4));
    if (!s) continue;
    mains.add(`family:${s.family}`);
    const id = subIdentity(s.name);
    if (id && !id.key.startsWith('family:')) { subs.add(id.key); labels[id.key] = id.label; }
  }
  return { mains: [...mains], subs: [...subs], labels };
}

const empty = () => ({ mains: new Map<string, number>(), subs: new Map<string, number>(), protos: [] as { v: ArrayLike<number>; w: number }[], weight: 0 });

/** A mood with nothing in it: the queue keeps discovery's order and shuffle picks evenly. */
export function blankMood(version: MoodPlanVersion): Mood {
  return { pos: empty(), neg: empty(), confidence: 0, leading: [], version, active: 0, passive: 0, activeShare: 0, movedRun: 0 };
}

/**
 * A locked mood: exactly the chosen genres (or the mood as it was frozen), at full confidence and counted as the
 * listener's own act, so it leads the queue. `live` lends only its dislikes: a dislike is said out loud, not passive
 * listening, and still keeps songs like the disliked one down.
 */
export function lockedMood(m: MoodManual, live: Mood, version: MoodPlanVersion): Mood {
  if (m.blank || (!m.genres.length && !m.frozen)) return blankMood(version);
  const pos = empty();
  let leading: string[];
  if (m.genres.length) {
    const tags = manualTags(m.genres);
    for (const k of tags.mains) pos.mains.set(k, 1);
    for (const k of tags.subs) pos.subs.set(k, 1);
    leading = m.genres.slice(0, 2).map(moodKeyLabel);
  } else {
    for (const [k, w] of m.frozen!.mains) pos.mains.set(k, w);
    for (const [k, w] of m.frozen!.subs) pos.subs.set(k, w);
    leading = m.frozen!.leading;
  }
  pos.weight = 6;
  return { pos, neg: live.neg, confidence: 1, leading, version, active: 6, passive: 0, activeShare: 1, movedRun: 0 };
}

/** The mood as it stands, to keep when Lock is pressed with nothing chosen by hand; null when there is no mood. */
export function freezeMood(mood: Mood): FrozenMood | null {
  if (mood.pos.weight <= 0) return null;
  const top = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, w]) => [k, Math.round(w * 1000) / 1000] as [string, number]);
  const mains = top(mood.pos.mains), subs = top(mood.pos.subs);
  return mains.length || subs.length ? { mains, subs, leading: mood.leading.slice(0, 2) } : null;
}

/**
 * The signals a mood that is set but not locked is built from: listening since it was set, plus the chosen genres as
 * one strong press at that moment. Nothing chosen (blank) is just the fresh start.
 */
export function signalsWithManual(signals: MoodSignal[], m: MoodManual): MoodSignal[] {
  const since = signals.filter((s) => s.ts >= m.since);
  if (!m.genres.length) return since;
  return [...since, { key: 'manual:mood', kind: 'similar', ts: m.since, tags: manualTags(m.genres), vector: null }];
}

/** What the Discover page shows. `mood` is the mood in force (already locked, blank or built from listening). */
export function moodState(m: MoodManual | null, mood: Mood): MoodState {
  const genres = (m?.genres ?? []).map((key) => ({ key, label: moodKeyLabel(key), color: moodKeyColor(key) }));
  const mode: MoodMode = !m ? 'auto' : m.locked ? 'locked' : 'set';
  return { mode, locked: m?.locked === true, blank: Boolean(m && (m.blank || (m.locked && !m.genres.length && !m.frozen))), genres, leading: mood.leading, confidence: Math.round(mood.confidence * 100) / 100 };
}

/** The picker keys as colours for the gather step (taste-gather's Colour: a family slug or a subgenre key). */
export function manualColours(genres: readonly string[], above: number): { name: string; label: string; score: number }[] {
  return genres.map((k, i) => ({ name: k.slice(k.indexOf(':') + 1), label: moodKeyLabel(k), score: above + 1 - i * 0.001 }));
}

export type MoodPatch = { genres?: unknown; locked?: unknown; blank?: unknown; auto?: unknown };

/**
 * The stored choice after a request from the page. `live` is the mood listening gives right now (for Lock with
 * nothing chosen). Returns null for "follow my listening".
 */
export function applyMoodPatch(prev: MoodManual | null, patch: MoodPatch, live: Mood, now: number): MoodManual | null {
  if (patch.auto === true) return null;
  let next: MoodManual | null = prev ? { ...prev } : null;
  if ('genres' in patch || patch.blank === true) {
    const genres = patch.blank === true ? [] : normaliseMoodGenres(patch.genres);
    next = { genres, blank: genres.length === 0, locked: next?.locked ?? false, since: now, frozen: null };
  }
  if (typeof patch.locked === 'boolean') {
    if (patch.locked) {
      if (!next) { const frozen = freezeMood(live); next = { genres: [], blank: !frozen, locked: true, since: now, frozen }; }
      else next = { ...next, locked: true };
    } else if (next) {
      // Unlocking a frozen or blank mood hands it back to listening; chosen genres stay as a starting point from now.
      next = next.genres.length ? { ...next, locked: false, since: now, frozen: null } : null;
    }
  }
  // A blank mood that is not locked is only a fresh start: kept so listening from before it does not count.
  return next;
}
