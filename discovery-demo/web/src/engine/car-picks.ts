import { api, type Track } from '../api';
import { releaseArtists, knownReleases, artistReleases, discoveryPool, latestPicks, moodPicks, pickLibrary, searchChoices, fillPicks } from './quick-picks';
import { listeningId } from './session';
import { heardIn, startedOnRecord } from './shuffle-order';
import { songFromTrack } from './media-native';
import { addedRow } from './queue-context';

type Grid = 'quick' | 'starred';
const grids: Record<Grid, { round: number; rows: Track[] }> = {
  quick: { round: 0, rows: [] }, starred: { round: 0, rows: [] },
};

export async function carPicks(kind: Grid, refresh: boolean) {
  const grid = grids[kind];
  const round = refresh ? ++grid.round : grid.round;
  const previous = refresh ? grid.rows : [];
  const { state } = await api.feedbackState();
  const blocked = new Set(Object.keys(state).filter(key => state[key]?.hide || state[key]?.dislike));
  const heard = new Set([...heardIn(state), ...startedOnRecord()]);
  const manual=searchChoices.get().filter(t=>!blocked.has(t.key));
  let rows: Track[];
  if (kind === 'quick') {
    const [lists, saved, queue, settings] = await Promise.all([
      api.playlists(), api.saved(), api.last().catch(() => null), api.settings(),
    ]);
    const pool = pickLibrary(lists.lists,saved.items,manual,blocked);
    const fresh = discoveryPool(queue?.items ?? [], saved.items, heard, blocked);
    rows = await moodPicks(pool, previous, settings.mood_queue !== false, round, fresh,manual);
    rows = fillPicks(rows,[],(queue?.items??[]).map(x=>x.track).filter(t=>!blocked.has(t.key)),previous,round,manual);
  } else {
    const [{artists: stars}, queue] = await Promise.all([
      api.favArtists().catch(()=>({artists:[]})), api.last().catch(()=>null),
    ]);
    const items = queue?.items ?? [];
    const choices = stars.length ? manual : await Promise.all([api.playlists().catch(()=>({lists:[]})), api.saved().catch(()=>({items:[]}))])
      .then(([lists,saved])=>pickLibrary(lists.lists,saved.items,manual,blocked));
    const {artists} = releaseArtists(stars,choices,items,heard,blocked);
    const known = knownReleases(artists,items);
    const omit = new Set([...heard, ...blocked]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    let partial: Track[] = [];
    try {
      const tracks = await Promise.race([
        artistReleases(artists, round, controller.signal, songs => { partial = songs; },manual).catch(()=>partial),
        new Promise<Track[]>(resolve => controller.signal.addEventListener('abort', () => resolve(partial), { once: true })),
      ]);
      rows = latestPicks([...tracks,...known], previous, omit, artists.length,listeningId()+round,manual);
    } finally { clearTimeout(timer); }
  }
  if (grid.round === round) grid.rows = rows;
  // Keep the exact catalogue record with the row. The phone may become the
  // playback owner after the background service answered this browse request.
  return { grid: kind, songs: rows.map(t => ({ ...songFromTrack(t, false), track: t })) };
}

let pending = Promise.resolve();
export function saveCarPick(key: string, after: string | null, track: Track | undefined,
  resolve?: (key: string) => Promise<Track | null>, prepare?: (t: Track) => void) {
  const write = pending.then(async () => {
    const t = track ?? await resolve?.(key);
    if (!t || t.key !== key || !t.title) throw new Error('Unknown selection');
    prepare?.(t);
    await api.queueAdd({ ...addedRow(t), pickedFirst: !after, queuedAfter: after ?? undefined }, after);
  });
  pending = write.catch(() => {});
  return write;
}
