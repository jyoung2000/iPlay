import type { Mood } from './mood-queue';
import type { Colour } from './taste-gather';
import type { Track, Reason, Scored } from './engine';
import type { FeedbackRow } from './store';
import type { Dict } from './shape';
import { fold } from './identity';
import { FAMILIES, SUBS } from './genre-table';
import { familyOfGenre, styleOfTag } from './classify';
import { subShortName } from './genre-identity';
import { CATALOG } from './taste-catalog';
import { makeTag, normalize, type Tag } from './genres';
import { currentTags } from './infer';
import type { ArtistSubsMap } from './artist-subs';
import { TASTE_EVENT_WEIGHTS } from './taste';

const styles = new Map(SUBS.map(s => [s.key, s]));
const families = new Map(FAMILIES.map(f => [f.slug, f.name]));
const catalogue = new Map<string, string[]>();
for (const f of CATALOG) for (const sub of f.subs) {
  const def = SUBS.find(s => s.name === sub.name);
  if (def) for (const artist of sub.artists) {
    const key = fold(artist);
    catalogue.set(key, [...(catalogue.get(key) ?? []), def.key]);
  }
}

export function familyOf(name: string): string | undefined {
  const key = normalize(name) ?? name;
  return styles.get(key)?.family ?? familyOfGenre(key) ?? (families.has(key) ? key : undefined);
}
const real = (tags?: Tag[]) => currentTags(Array.isArray(tags) ? tags : []).filter(t => t?.name && !t.inferred);

// Resolve the same recording before consulting artist-level information.
// Never use an inferred seed tag to teach the profile its own predictions.
export function listenerTags(artistSubs: ArtistSubsMap, saved: Record<string, Tag[]>, imported: Record<string, Dict>, queued: Dict[]) {
  const queue = new Map(queued.map(r => [r.track?.key, r.track?.tags as Tag[]]));
  return (track: Dict): Tag[] => {
    const tags = real(track.tags);
    const have = new Set(tags.map(t => t.name));
    const own = new Set(tags.map(t => familyOf(t.name)).filter(Boolean));
    const add = (t: Tag) => {
      const family = familyOf(t.name);
      if (have.has(t.name) || (own.size && (!family || !own.has(family)))) return;
      tags.push(t);
      have.add(t.name);
    };
    for (const more of [saved[track.key], imported[track.key]?.tags, queue.get(track.key)]) {
      if (more && more !== track.tags) for (const t of real(more)) add(t);
    }
    if ([...have].some(k => styles.has(k))) return tags;
    for (const t of tags) { const f = familyOf(t.name); if (f) own.add(f); }
    const artist = fold(String(track.artists?.[0] ?? track.artist ?? ''));
    if (!artist || (track.provider === 'imported' && !track.catalogue_match && !tags.length)) return tags;
    for (const t of real(artistSubs[artist]?.tags)) add(t);
    // The built-in artist catalogue can refine an established family. It
    // cannot change a track's genre or supply evidence for a bare track.
    if (own.size && !tags.some(t => styles.has(t.name))) for (const key of catalogue.get(artist) ?? []) {
      const t = makeTag(key, 'Artist catalogue', 'artist', 0.45);
      if (t) add(t);
    }
    return tags;
  };
}

interface Support { star: number; saved: number; history: number; against: number }
const empty = (): Support => ({ star: 0, saved: 0, history: 0, against: 0 });
const strength = (s: Support) => s.star + s.saved + s.history - s.against;
export type Preference = Reason;
export type ListenerFit = (track: Track) => Preference | null;

export function listenerPreferences(rows: FeedbackRow[], stars: string[], tagsFor: (t: Dict) => Tag[], now: number, library: Dict[]) {
  const signals = new Map<string, Support>();
  const starredSeeds = new Map(stars.map(name => ['fav-artist|' + fold(name), name]));
  const blocked = new Set(rows.filter(r => r.kind === 'hide' || r.kind === 'dislike').map(r => r.key));
  const add = (key: string, source: keyof Support, amount: number) => {
    const s = signals.get(key) ?? empty();
    s[source] += amount;
    signals.set(key, s);
  };
  function learn(artist: string, tags: Tag[], source: keyof Support, weight: number) {
    if (artist) add('artist:' + artist, source, weight);
    const mains = new Set<string>();
    const subs = new Set<string>();
    for (const t of tags) {
      const style = styleOfTag(t);
      const family = style?.family ?? familyOf(t.name);
      if (family) mains.add(family);
      if (style) subs.add(style.key);
    }
    for (const k of mains) add('family:' + k, source, weight / mains.size);
    for (const k of subs) add('sub:' + k, source, weight / subs.size);
  }

  for (const name of stars) {
    const artist = fold(name);
    const tags = tagsFor({ artists: [name] });
    if (!tags.length) for (const k of catalogue.get(artist) ?? []) {
      const t = makeTag(k, 'Artist catalogue', 'artist', 0.45);
      if (t) tags.push(t);
    }
    learn(artist, tags, 'star', 3);
  }
  const seen = new Set<string>();
  for (const r of rows) {
    const w = TASTE_EVENT_WEIGHTS[r.kind];
    if (!w || !r.track || r.track.kind === 'radio-programme' || (blocked.has(r.key) && w > 0)) continue;
    const saved = ['save', 'keep', 'like'].includes(r.kind);
    const source = w < 0 ? 'against' : saved ? 'saved' : 'history';
    // One library vote per recording. Repeated plays still count on other days.
    const id = saved ? 'saved:' + r.key : r.kind + ':' + r.key + ':' + Math.floor(r.ts / 86400);
    if (seen.has(id)) continue;
    seen.add(id);
    const weight = (saved ? 2 : Math.abs(w) * 2 ** (-Math.max(0, now - r.ts) / (45 * 86400))) * (r.confidence ?? 1);
    learn(fold(String((r.track.artists as string[] | undefined)?.[0] ?? r.artist ?? '')), real(r.track.tags as Tag[]), source, weight);
  }
  // A full album can be saved in a single action, with no individual
  // feedback rows. Avoid multiplying that action by the album length.
  const libraryArtists = new Map<string, number>();
  for (const t of library) {
    if (!t?.key || t.kind === 'radio-programme' || blocked.has(t.key) || seen.has('saved:' + t.key)) continue;
    if (t.provider === 'imported' && !t.catalogue_match) continue;
    const artist = fold(String(t.artists?.[0] ?? t.artist ?? ''));
    const count = libraryArtists.get(artist) ?? 0;
    if (count >= 3) continue;
    seen.add('saved:' + t.key);
    libraryArtists.set(artist, count + 1);
    learn(artist, tagsFor(t), 'saved', 1.5 / (count + 1));
  }

  const fit: ListenerFit = t => {
    let best: Preference | null = null;
    const consider = (key: string, label: string, scale: number) => {
      const s = signals.get(key);
      if (!s || strength(s) <= 0) return;
      const weight = scale * (1 - Math.exp(-strength(s) / 2));
      if (weight <= (best?.weight ?? 0)) return;
      const why = s.star >= Math.max(s.saved, s.history) ? 'your starred artists' : s.saved >= s.history ? 'your saved music' : 'your listening history';
      best = { factor: 'preference', text: label + ' matches ' + why + '.', weight };
    };
    for (const artist of t.artists ?? []) consider('artist:' + fold(artist), artist, 0.26);
    for (const p of t.provenance ?? []) {
      const star = starredSeeds.get(p.seed);
      // DISCOVER-LEAN-001: the dials' lanes are artist relationships too (a less-followed related act, a deep cut).
      if (star && ['artist_radio', 'related_artist_top', 'seed_artist_top', 'ytm_related_artist', 'underground_artist_top', 'deep_cut', 'era_album'].includes(p.relation)) {
        consider('artist:' + fold(star), 'Music related to ' + star, 0.14);
      }
    }
    for (const tag of tagsFor(t)) {
      const style = styleOfTag(tag);
      if (style) consider('sub:' + style.key, subShortName(style), 0.22);
      const f = style?.family ?? familyOf(tag.name);
      if (f) consider('family:' + f, families.get(f)!, 0.06);
    }
    return best;
  };
  const colours = [...signals].flatMap(([k, v]) => {
    if (!k.startsWith('sub:') || strength(v) < 0.4) return [];
    const name = k.slice(4);
    return [{ name, label: subShortName(styles.get(name)!), score: strength(v) }];
  }).sort((a,b) => b.score - a.score);
  return { fit, colours };
}

export function moodFocus(mood: Mood | null) {
  if (!mood || (mood.pos.weight < 3 && mood.confidence < 0.5)) return null;
  const strongest = Math.max(0, ...mood.pos.mains.values());
  const mains = new Set<string>();
  for (const [k, w] of mood.pos.mains) if (w >= strongest * 0.3) mains.add(k.slice('family:'.length));
  if (!mains.size) return null;
  const subs = [...mood.pos.subs].flatMap(([key, w]) => {
    if (!key.startsWith('sub:')) return [];
    const style = styles.get(key.slice(4));
    const net = w - (mood.neg.subs.get(key) ?? 0) * 0.3;
    if (!style || !mains.has(style.family) || net <= strongest * 0.15) return [];
    return [{ name: style.key, label: subShortName(style), score: net }];
  }).sort((a,b) => b.score - a.score);
  return { mains, subs };
}

type Focus = ReturnType<typeof moodFocus>;

export function discoveryColours(colours: Colour[], learned: Colour[], focus: Focus): Colour[] {
  const pool = new Map<string, Colour>();
  for (const c of [...colours, ...learned]) {
    const family = familyOf(c.name);
    if (focus && (!family || !focus.mains.has(family))) continue;
    const old = pool.get(c.name);
    if (!old || c.score > old.score) pool.set(c.name, c);
  }
  // Keep the family's chart in the mix without letting it use every
  // service request ahead of the more specific styles.
  const top = Math.max(1, ...[...pool.values()].map(c => c.score));
  if (focus) for (const family of focus.mains) {
    if (!pool.has(family)) pool.set(family, { name: family, label: families.get(family) ?? family, score: 1 });
  }
  for (const c of focus?.subs ?? []) pool.set(c.name, { ...c, score: top + c.score + 1 });
  const results = [...pool.values()];
  return results.map(c => {
    const f = familyOf(c.name);
    if (!f || styles.has(c.name)) return c;
    const specific = results.find(other => styles.get(other.name)?.family === f);
    return specific ? { ...c, score: Math.min(c.score, specific.score * 0.65) } : c;
  }).sort((a,b) => b.score - a.score);
}

export function matchFamily(tags: Tag[], focus: NonNullable<Focus>): boolean | null {
  const known = tags.map(t => familyOf(t.name)).filter(Boolean);
  return known.length ? known.some(f => focus.mains.has(f!)) : null;
}

// appendFillPhase keeps everything the user has seen. Do not pin an unverified
// suggestion until enrichment can check it, and never backfill a known conflict.
export function discoveryFilter(focus: Focus, tagsFor: (t: Dict) => Tag[], seeds: Dict[]) {
  if (!focus) return (rows: Scored[]) => rows;
  const compatible = new Set(seeds.filter(s => {
    const known = matchFamily(tagsFor(s), focus);
    if (known !== null) return known;
    const artist = fold(String(s.artists?.[0] ?? ''));
    return catalogue.get(artist)?.some(k => focus.mains.has(styles.get(k)!.family));
  }).map(s => s.key));
  const activeStyles = new Set(focus.subs.map(c => c.name));
  return (rows: Scored[], final = false) => rows.filter(r => {
    const tags = tagsFor(r.track);
    const fits = matchFamily(tags, focus);
    if (fits === false) return false;
    const sources = r.track.provenance ?? [];
    // A chart or title search for a broad family can return unrelated
    // music. Require a matching style or an independent connection.
    const specific = tags.some(t => activeStyles.has(t.name));
    if (activeStyles.size && !specific && sources.length && sources.every(p =>
      p.relation === 'search_match' || p.relation === 'genre_chart' ||
      (p.relation === 'taste_colour' && p.source === 'taste-genre')
    )) return false;
    if (fits) return final || !activeStyles.size || specific;
    if (!final) return false;
    // Missing tags can still be supported by measurements or a direct
    // relationship to a starting track. Unrelated search results cannot.
    if ((r.factors.mood ?? 0) >= 0.7) return true;
    return sources.some(p => {
      // A targeted style search remains evidence even when the provider
      // returns no tags. It never overrides a conflicting recording tag.
      if (p.relation === 'taste_colour' && p.via) {
        const family = familyOf(p.via);
        return !!family && focus.mains.has(family);
      }
      return compatible.has(p.seed) &&
        ['artist_radio', 'related_artist_top', 'seed_artist_top', 'same_album', 'sc_recommended', 'related_song', 'radio', 'ytm_related_artist',
          // DISCOVER-LEAN-001: a song reached through a starting artist's related acts or its own catalogue is as
          // direct a connection as its radio; an untagged deep cut must not be dropped as an unrelated search hit.
          'underground_artist_top', 'deep_cut', 'era_album'].includes(p.relation);
    });
  });
}
