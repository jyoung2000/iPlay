/**
 * The "Your sound" view model: what the learned taste looks like as families, subgenres and a
 * gradient, and what changed between two states. Pure, so both apps draw the same thing and the
 * rules are unit-tested.
 *
 * Colour follows the Taste Picker: a family owns a hue band (classify.familyHue), and every family and
 * subgenre takes its colour from the one palette the tags and the picker use (genre-palette.ts,
 * TAGS-COLOR-001). Every colour is paired with a label in the UI, never used alone.
 */
import type { TasteGenre, TasteSummary } from './api';
import { classify } from './engine/classify';
import { familyColor as paletteFamily, hueOf, oklchHex, subColorOf } from './engine/genre-palette';
import { familyIdentity } from './engine/genre-identity';
import { FAMILIES } from './engine/genre-table';
import type { Tag } from './engine/genres';

export interface SubView {
  key: string;
  label: string;
  color: string;
  /** Share of the liked taste, 0..1. */
  share: number;
  /** Whole percent for display; every row of the card is rounded together so they add to 100. */
  pct: number;
  plays: number;
}

export interface FamilyView {
  slug: string;
  name: string;
  color: string;
  /** Share of the liked taste, 0..1; the shares of all families sum to 1. */
  share: number;
  /** Whole percent: the sum of this family's rows, so a family never disagrees with what is inside it. */
  pct: number;
  subs: SubView[];
  /** Share that names only the family (a tag like 'hip-hop' without a subgenre). */
  broad: number;
  broadPct: number;
}

/** One row of the breakdown, a subgenre or a family's general share: what the header and the history draw. */
export interface LeafView {
  label: string;
  color: string;
  share: number;
  pct: number;
  family: string;
}

export interface AvoidView {
  label: string;
  family: string | null;
  skips: number;
}

export interface SoundView {
  families: FamilyView[];
  /** Every row of the breakdown, strongest first. The header names the top three. */
  leaves: LeafView[];
  /** What the bar blends: each subgenre (and each family's general share) with its own colour, in legend order. */
  bar: { color: string; share: number }[];
  avoided: AvoidView[];
  bpm: number | null;
  events: number;
  /** Liked genres the 8 families do not cover (shown as text, never dropped silently). */
  unplaced: string[];
}

/** Tag bubbles never carry a slash: 'Southern hip-hop / crunk' reads 'Southern hip-hop & crunk'. */
/** The family's own share in the legend, named the way its tag bubble is (TAGS-CANON-001): "General R&B". */
export const generalLabel = (family: string) => `General ${familyIdentity(family)?.label ?? family}`;

export const plainLabel = (s: string) => s.replace(/\s*\/\s*/g, ' & ');

const FAMILY_NAME = new Map(FAMILIES.map((f) => [f.slug, f.name] as const));
const familyColor = (slug: string) => paletteFamily(slug);

/** A subgenre's colour: the same one its tag bubble and the picker show (genre-palette.ts). */
export function subColor(slug: string, key: string | null): string {
  return (key ? subColorOf(key) : null) ?? familyColor(slug);
}

function tagOf(g: Pick<TasteGenre, 'name' | 'label'>): Tag {
  return { name: g.name, label: g.label || g.name, source: 'taste', scope: 'track', confidence: 1, inferred: false };
}

/** The taste summary as families and subgenres. Null until the engine has learned anything. */
export function soundView(taste: TasteSummary | null | undefined): SoundView | null {
  if (!taste || !taste.events) return null;
  const all: TasteGenre[] = taste.genres ?? [...taste.likes, ...taste.avoids];
  // Older summaries and album/list mixes carry positive evidence instead of a play ledger.
  const liked = taste.listening?.genres ?? all.filter((g) => g.score > 0.05);
  const weightOf = (g: TasteGenre | { plays: number }) => g.plays || ('score' in g ? g.score : 0);
  const total = liked.reduce((a, g) => a + weightOf(g), 0);

  const fam = new Map<string, FamilyView>();
  const unplaced: string[] = [];
  for (const g of liked) {
    const c = classify([tagOf(g)], null);
    if (!c) {
      unplaced.push(g.label || g.name);
      continue;
    }
    const share = total > 0 ? weightOf(g) / total : 0;
    let f = fam.get(c.familySlug);
    if (!f) {
      f = { slug: c.familySlug, name: c.family, color: familyColor(c.familySlug), share: 0, pct: 0, subs: [], broad: 0, broadPct: 0 };
      fam.set(c.familySlug, f);
    }
    f.share += share;
    if (c.key && c.subgenre) {
      const have = f.subs.find((s) => s.key === c.key);
      if (have) {
        have.share += share;
        have.plays += g.plays ?? 0;
      } else f.subs.push({ key: c.key, label: plainLabel(c.subgenre), color: c.color, share, pct: 0, plays: g.plays ?? 0 });
    } else f.broad += share;
  }
  for (const f of fam.values()) for (const sv of f.subs) sv.color = subColor(f.slug, sv.key);
  // Unplaced genres still carry share; renormalise over what is drawn so the bar fills.
  const drawn = [...fam.values()].reduce((a, f) => a + f.share, 0);
  const norm = drawn > 0 ? 1 / drawn : 1;
  const families = [...fam.values()]
    .map((f) => ({ ...f, share: f.share * norm, broad: f.broad * norm, subs: f.subs.map((s) => ({ ...s, share: s.share * norm })).sort((a, b) => b.share - a.share) }))
    .sort((a, b) => b.share - a.share);

  // Round every row together (largest remainder) so the percents add to exactly 100, and a family's
  // percent is the sum of its own rows. Rounding each one alone gave 102% totals.
  const rows: { share: number; set: (p: number) => void }[] = [];
  for (const f of families) {
    for (const s of f.subs) rows.push({ share: s.share, set: (p) => (s.pct = p) });
    if (f.broad > 0.0005) rows.push({ share: f.broad, set: (p) => (f.broadPct = p) });
  }
  const rowTotal = rows.reduce((a, r) => a + r.share, 0) || 1;
  const exact = rows.map((r) => (r.share / rowTotal) * 100);
  const floors = exact.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  exact
    .map((x, i) => ({ i, rem: x - Math.floor(x) }))
    .sort((a, b) => b.rem - a.rem || a.i - b.i)
    .forEach(({ i }) => {
      if (left > 0) {
        floors[i]!++;
        left--;
      }
    });
  rows.forEach((r, i) => r.set(floors[i]!));
  for (const f of families) f.pct = f.subs.reduce((a, s) => a + s.pct, 0) + f.broadPct;
  families.sort((a, b) => b.pct - a.pct || b.share - a.share);
  const topRows: LeafView[] = families
    .flatMap((f) => [
      ...f.subs.map((s) => ({ label: s.label, color: s.color, share: s.share, pct: s.pct, family: f.name })),
      ...(f.broadPct > 0 ? [{ label: generalLabel(f.name), color: f.color, share: f.broad, pct: f.broadPct, family: f.name }] : []),
    ])
    .sort((a, b) => b.pct - a.pct || b.share - a.share);

  const avoided: AvoidView[] = all
    .filter((g) => g.score < -0.15)
    .sort((a, b) => a.score - b.score)
    .slice(0, 4)
    .map((g) => {
      const c = classify([tagOf(g)], null);
      return { label: plainLabel((c?.subgenre ?? g.label) || g.name), family: c?.family ?? null, skips: g.skips ?? 0 };
    });

  // Same order, rounding and colours as the visible legend. Do not drop tail genres.
  const bar = topRows.filter((l) => l.pct > 0).map((l) => ({ color: l.color, share: l.pct / 100 }));
  return { families, leaves: topRows, bar, avoided, bpm: taste.bpm, events: taste.events, unplaced };
}

/**
 * Plain-words list for the header and assistive tech: the top genres with their percents, e.g.
 * "Trap 38%, General hip-hop 38%, Rage 12%". These are the same rounded rows the breakdown draws, so the
 * header never disagrees with the rows below it.
 */
export function describeSound(v: SoundView | null, max = 3): string {
  if (!v || !v.leaves.length) return 'Still learning your sound';
  return v.leaves
    .slice(0, max)
    .map((l) => `${l.label} ${l.pct}%`)
    .join(', ');
}

// The spectrum is continuous. Start after the largest gap on the hue wheel
// and give each distinct colour a single anchor. Square-root weights keep
// quieter genres visible without creating hard stripes at the small end.
export function spectrumOf(rows: { color: string; share: number }[]): string {
  const weights = new Map<string, number>();
  for (const { color, share } of rows) {
    if (share > 0 && Number.isFinite(share)) weights.set(color, (weights.get(color) ?? 0) + share);
  }
  const colors = Array.from(weights, ([color, share]) => ({ color, share, hue: hueOf(color) }))
    .sort((a, b) => a.hue - b.hue);
  if (colors.length < 2) return gradientOf(colors);
  let start = 0;
  let gap = colors[0]!.hue + 360 - colors[colors.length - 1]!.hue;
  for (let i = 1; i < colors.length; i++) {
    const delta = colors[i]!.hue - colors[i - 1]!.hue;
    if (delta > gap) { gap = delta; start = i; }
  }
  const ordered = colors.slice(start).concat(colors.slice(0, start));
  let distance = 0;
  // Genre dots use deliberately different shades for identification. For the
  // spectrum, retain their hues but keep neighbouring shades on one smooth
  // lightness curve. Interpolate in OKLCH before exporting ordinary sRGB stops
  // so older WebViews also avoid grey seams and dark olive bands.
  const stops: { color: string; at: number }[] = [];
  const add = (hue: number, at: number) => {
    const lightness = 0.77 + 0.095 * Math.cos((hue - 116) * Math.PI / 180);
    stops.push({ color: oklchHex(lightness, 0.175, hue), at });
  };
  add(ordered[0]!.hue, 0);
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1]!, b = ordered[i]!;
    const span = Math.sqrt(a.share) + Math.sqrt(b.share);
    const turn = (b.hue - a.hue + 360) % 360;
    const steps = Math.max(1, Math.ceil(turn / 8));
    for (let n = 1; n <= steps; n++) add(a.hue + turn * n / steps, distance + span * n / steps);
    distance += span;
  }
  return 'linear-gradient(90deg, ' + stops.map(({ color, at }) =>
    color + ' ' + +(at * 100 / distance).toFixed(4) + '%').join(', ') + ')';
}

// Timeline only. Centre each short crossfade on the exact cumulative boundary. Even a
// small segment keeps at least 75% solid colour. Stop count is unbounded.
export function gradientStops(entries: { color: string; share: number }[]) {
  const rows = entries.filter((e) => Number.isFinite(e.share) && e.share > 0);
  const total = rows.reduce((n, r) => n + r.share, 0);
  const stops: { color: string; at: number }[] = [];
  let edge = 0;
  rows.forEach((row, i) => {
    const next = rows[i + 1];
    if (!i) stops.push({ color: row.color, at: 0 });
    edge += row.share;
    if (!next) {
      stops.push({ color: row.color, at: 100 });
      return;
    }
    const x = edge * 100 / total;
    const fade = Math.min(0.35, Math.min(row.share, next.share) * 12.5 / total);
    stops.push({ color: row.color, at: x - fade }, { color: next.color, at: x + fade });
  });
  return stops;
}

export function gradientOf(rows: { color: string; share: number }[]): string {
  const stops = gradientStops(rows).map(({ color, at }) => color + ' ' + +at.toFixed(4) + '%');
  return 'linear-gradient(90deg, ' + (stops.join(', ') || 'transparent, transparent') + ')';
}

export interface Change {
  label: string;
  dir: 'up' | 'down' | 'new';
}

/** What moved between two states: families and subgenres whose share changed by at least `min`. */
export function soundChanges(prev: SoundView | null, next: SoundView | null, min = 0.04): Change[] {
  if (!next || !prev) return [];
  const flat = (v: SoundView | null) => {
    const m = new Map<string, number>();
    if (!v) return m;
    for (const f of v.families) {
      m.set(f.name, f.share);
      for (const s of f.subs) m.set(s.label, s.share);
    }
    return m;
  };
  const a = flat(prev);
  const b = flat(next);
  const out: (Change & { d: number })[] = [];
  for (const [label, share] of b) {
    const was = a.get(label) ?? 0;
    const d = share - was;
    if (was === 0 && share >= min / 2) out.push({ label, dir: 'new', d: share });
    else if (d >= min) out.push({ label, dir: 'up', d });
    else if (d <= -min) out.push({ label, dir: 'down', d });
  }
  for (const [label, was] of a) if (!b.has(label) && was >= min) out.push({ label, dir: 'down', d: -was });
  return out.sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 4).map(({ label, dir }) => ({ label, dir }));
}

export interface Snapshot {
  t: number;
  events: number;
  /** Family-only entries are older saves; new ones carry the genre row's own label and colour. */
  segs: { slug: string; share: number; label?: string; color?: string }[];
}

export const SNAPSHOT_MAX = 16;

/** Adds the current state to the history when it differs from the newest one; keeps the last SNAPSHOT_MAX. */
export function pushSnapshot(list: Snapshot[], v: SoundView | null, now: number): Snapshot[] {
  if (!v || !v.families.length) return list;
  const segs = v.leaves.map((l) => ({ slug: l.family, share: Math.round(l.share * 1000) / 1000, label: l.label, color: l.color }));
  const last = list[list.length - 1];
  if (last && last.events === v.events && JSON.stringify(last.segs) === JSON.stringify(segs)) return list;
  return [...list, { t: now, events: v.events, segs }].slice(-SNAPSHOT_MAX);
}

export const snapshotColor = familyColor;
export const familyLabel = (slug: string) => FAMILY_NAME.get(slug) ?? slug;

/** The same recent plays reconstruct the same timeline on a newly linked device. */
export function listeningTimeline(mix: NonNullable<TasteSummary['listening']>): Snapshot[] {
  return mix.recent.map(({ ts, genres }, i) => ({
    t: ts * 1000,
    events: i + 1,
    segs: genres.flatMap((id) => {
      const genre = mix.genres[id];
      const c = genre && classify([tagOf(genre)], null);
      return c ? [{ slug: c.familySlug, label: c.subgenre ? plainLabel(c.subgenre) : generalLabel(c.family),
        color: subColor(c.familySlug, c.key), share: 1 / genres.length }] : [];
    }),
  })).filter((s) => s.segs.length);
}
