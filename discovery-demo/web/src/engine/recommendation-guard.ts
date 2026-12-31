import { artistKey, featuredArtists, splitArtists } from './identity';
import { familyOfGenre } from './classify';

type Reference = {
  key?: string; title?: string; artist?: string; artists?: readonly string[];
  provider?: string; artist_ids?: Record<string, string>;
  fav_artist?: boolean; unofficial?: boolean; artist_from_title?: boolean;
  tags?: readonly {name: string; inferred?: boolean}[] | null;
};
type Favorite = {name: string; deezerId?: string | null; pageId?: string | null};
const normalize = (s: string) => artistKey(String(s ?? '').replace(/[\u200b-\u200f\u2060\ufeff]/g, ''));
const credits = (t: Reference) => {
  const names = Array.isArray(t.artists) && t.artists.length ? t.artists : t.artist ? [t.artist] : [];
  const people = names.filter(n => typeof n === 'string').flatMap(n => [normalize(n), ...splitArtists(n).map(normalize)]);
  return new Set(people.filter(n => n && n !== 'unknown artist' && n !== 'various artists'));
};
/** Direct artist-page sources must actually credit the artist, even on fallback. */
export function creditsArtist(t: Reference, name: string): boolean {
  return !t.artist_from_title && credits(t).has(normalize(name));
}

const families = (t: Reference) => new Set((Array.isArray(t.tags) ? t.tags : []).filter(tag => typeof tag?.name === 'string' && !tag.inferred)
  .map(tag => familyOfGenre(tag.name)).filter(g => g !== null));
const cleanTitle = (s: string) => normalize(String(s).replace(/[(\[]\s*(?:official\s+)?(?:music video|video|audio|lyrics?|visuali[sz]er|explicit|clean|hd|4k)\s*[)\]]|\bofficial\s+(?:music\s+)?(?:video|audio|visuali[sz]er)\s*$/gi, ' '));
const promotion = /\b(?:type beat|in the style of|ai cover|reaction to|reacts to|karaoke version)\b/;

/** Build once per recommendation pass, without using search text as a credit.
 * A track may still be searched for, saved or played explicitly. */
export function recommendationGuard(references: readonly Reference[], favorites: readonly Favorite[] = []) {
  const names = new Set<string>();
  const ids = new Map<string, Set<string>>();
  const combined = new Map<string, Set<string>>();
  const songs = new Map<string, {credits: Set<string>; genres: Set<string>}[]>();
  function artist(name: string, provider?: string, id?: string | null) {
    const key = normalize(name);
    if (!key || key === 'unknown artist' || key === 'various artists') return;
    names.add(key);
    if (!id || !provider) return;
    const slot = provider + ':' + key;
    if (!ids.has(slot)) ids.set(slot, new Set());
    ids.get(slot)!.add(String(id));
  }
  for (const a of favorites) {
    artist(a.name, 'deezer', a.deezerId ?? a.pageId?.match(/^dz:(\d+)$/)?.[1]);
    if (a.pageId?.startsWith('yt:')) artist(a.name, 'ytmusic', a.pageId.slice(3));
  }
  const explicitPages = new Set(ids.keys());
  for (const t of references) {
    if (t.artist_from_title) continue;
    const lead = t.artists?.[0] ?? t.artist ?? '';
    const people = credits(t);
    for (const name of people) artist(name);
    // A favorite seed's platform_id may be a lookup guess for a name-only
    // star. Only use explicit page ids and the catalog's own artist credits.
    for (const [provider, id] of Object.entries(t.artist_ids ?? {})) {
      if (!explicitPages.has(provider + ':' + normalize(lead))) artist(lead, provider, id);
    }
    if (!t.title || !people.size || t.fav_artist) continue;
    const title = cleanTitle(t.title);
    if (!title) continue;
    // Uploads sometimes drop punctuation entirely, e.g. "Artist Song".
    for (const name of people) {
      combined.set(name + ' ' + title, people);
      combined.set(title + ' by ' + name, people);
    }
    if (!songs.has(title)) songs.set(title, []);
    songs.get(title)!.push({credits: people, genres: families(t)});
  }

  return (t: Reference): boolean => {
    if (typeof t.title !== 'string' || !t.title.trim() || t.artist_from_title) return false;
    const lead = normalize(t.artists?.[0] ?? t.artist ?? '');
    const id = t.provider && t.artist_ids?.[t.provider];
    const expected = ids.get(t.provider + ':' + lead);
    if (id && expected && !expected.has(String(id))) return false;
    const title = cleanTitle(t.title);
    if (promotion.test(title)) return false;
    // The opt-in variant sources have their own recording and marker checks.
    if (t.unofficial && !names.has(title) && !songs.has(title)) return true;
    const parts = t.title.split(/\s+-\s+|[–—|/×()[\]#:]|\b(?:feat\.?|ft\.?|featuring)\s+/i);
    const claims = parts.length > 1 ? [title, ...parts.map(normalize), ...featuredArtists(t.title).map(normalize)] : [title];
    const base = parts.length > 1 && !songs.has(title) ? normalize(parts[0]!) : title;
    const sameTitle = songs.get(base);
    const pair = combined.get(title);
    const named = claims.filter(part => names.has(part));
    if (!sameTitle && !pair && !named.length) return true;
    const people = credits(t);
    if (named.some(name => !people.has(name))) return false;
    if (pair && ![...people].some(a => pair.has(a))) return false;
    if (!sameTitle || sameTitle.some(s => [...people].some(a => s.credits.has(a)))) return true;
    // A single common word is weak evidence. Require an actual genre conflict
    // for short titles. Genre alone never disqualifies an unfamiliar artist.
    if (base.includes(' ') || base.length >= 9) return false;
    const genres = families(t);
    return !genres.size || !sameTitle.every(s => s.genres.size && ![...genres].some(g => s.genres.has(g)));
  };
}

/** An artist/title keyword query is not evidence of relatedness by itself.
 * An independent radio, collaboration or similar-artist result still counts. */
export function searchCredit(seeds: readonly Reference[]) {
  const byKey = new Map(seeds.map(s => [s.key, credits(s)]));
  return (t: Reference & {provenance?: readonly {seed: string; relation: string}[]}) => {
    const sources = t.provenance;
    if (!sources?.length || sources.some(p => p.relation !== 'search_match')) return true;
    const people = credits(t);
    return sources.some(p => [...people].some(a => byKey.get(p.seed)?.has(a)));
  };
}
