import type { Characteristics, PlaylistSummary, SavedItem, Track } from '../api';
import { fold } from './identity';
import { genreIdentity } from './genre-identity';
import { ancestors, normalize } from './genres';

function terms(value: string): string[] {
  const id = genreIdentity(value);
  const slug = normalize(value);
  return [value, slug, ...(slug ? ancestors(slug) : []), id?.label, id?.family].filter((s): s is string => !!s).map(fold);
}

/** Index the same track, list and saved-library evidence used on the song cards. */
export function playlistSearch(lists: PlaylistSummary[], saved: SavedItem[], allName: string) {
  const byKey = new Map<string, Set<string>>();
  const aliases = new Map<string, string[]>();
  const add = (key: string, track?: Track | null, info?: Characteristics) => {
    const words = byKey.get(key) ?? new Set<string>();
    const labels = (track?.tags ?? []).flatMap(t => [t.name, t.label]);
    for (const c of [info, track?.characteristics]) {
      if (!c) continue;
      labels.push(...(c.genres ?? []), ...(c.styles ?? []), c.family ?? '', c.subgenre ?? '');
      for (const f of c.families ?? []) labels.push(f.family, f.subgenre ?? '');
    }
    for (const label of labels) {
      if (!label) continue;
      if (!aliases.has(label)) aliases.set(label, terms(label));
      for (const word of aliases.get(label)!) words.add(word);
    }
    byKey.set(key, words);
  };
  for (const s of saved) add(s.track.key, s.track, s.characteristics);
  for (const l of lists) for (const i of l.items) add(i.key, i.track, i.characteristics);
  const index = new Map<string, string>();
  function put(id: string, name: string, keys: string[]) {
    const words = new Set([fold(name)]);
    for (const k of keys) for (const word of byKey.get(k) ?? []) words.add(word);
    index.set(id, [...words].join(' '));
  }
  put('all', allName, saved.map(s => s.track.key));
  for (const l of lists) put(l.id, l.name, l.items.map(i => i.key));
  return (query: string) => {
    const words = fold(query).split(' ').filter(Boolean);
    const canonical = normalize(query);
    const alias = canonical && fold(canonical);
    return (id: string) => {
      const text = index.get(id) ?? '';
      return words.every(word => text.includes(word)) || Boolean(alias && text.includes(alias));
    };
  };
}
