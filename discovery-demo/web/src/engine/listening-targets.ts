import { activeAlgorithm } from './algorithms';
import type { Dict } from './shape';

export type ListeningTargets = { spotify?: string[]; youtube?: string[] };
export type ListeningSource = keyof ListeningTargets;
export const importOrigins = {youtube:'import:youtube-music',spotify:'import:spotify'} as const;
export type ImportPauses = Partial<Record<ListeningSource,'history'|'all'>>;
export function importPauses(value:unknown):ImportPauses {
  const pauses:ImportPauses={};
  if(value && typeof value==='object')for(const source of ['youtube','spotify'] as const){
    const scope=(value as Dict)[source];
    if(scope==='history'||scope==='all')pauses[source]=scope;
  }
  return pauses;
}

// Only IDs assigned by the playlist importer are provider-owned. A local
// playlist may have the same name or contain the same recordings.
export function playlistSource(id:string):ListeningSource|undefined {
  if (/^ytm-[a-f0-9]{64}$/.test(id)) return 'youtube';
  if (/^sp-[a-f0-9]{64}$/.test(id)) return 'spotify';
}

export function algorithmPlaylists<T extends {id:string}>(lists:T[], settings:Dict):T[] {
  if (!settings.listening_targets) return lists;
  const targets=listeningTargets(settings.listening_targets);
  const id=activeAlgorithm(settings).id;
  return lists.filter(list=>{
    const source=playlistSource(list.id);
    return !source || !targets[source] || targets[source].includes(id);
  });
}

// Absent = all (including future algorithms). An empty selection keeps history only.
export function listeningTargets(input: unknown): ListeningTargets {
  const out: ListeningTargets = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const source of ['youtube', 'spotify'] as const) {
    const ids = (input as Dict)[source];
    if (Array.isArray(ids)) out[source] = [...new Set(ids.filter((id): id is string =>
      typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)))].slice(0, 51);
  }
  return out;
}

export function algorithmHistory<T extends {origin?: unknown}>(rows: T[], settings: Dict): T[] {
  if (!settings.listening_targets) return rows;
  const {spotify, youtube} = listeningTargets(settings.listening_targets);
  const id = activeAlgorithm(settings).id;
  const useSpotify = !spotify || spotify.includes(id);
  const useYoutube = !youtube || youtube.includes(id);
  return rows.filter(row => (useSpotify || row.origin !== 'import:spotify') &&
    (useYoutube || row.origin !== 'import:youtube-music'));
}
