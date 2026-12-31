import { api, type Track } from '../api';
import { recommendationGuard } from './recommendation-guard';
import { releaseArtists, outsideGrid, artistReleases, discoveryPool, artistGrid, type ArtistGrid, moodPicks, pickLibrary, searchChoices, fillPicks, gridAlternatives, pairReady } from './quick-picks';
import { listeningId } from './session';
import { heardIn, startedOnRecord } from './shuffle-order';
import { songFromTrack } from './media-native';
import { addedRow } from './queue-context';

type Grid = 'quick' | 'starred';
const grids: Record<Grid, ArtistGrid & {round:number}> = {
  quick: {round:0,rows:[],suggestions:new Set()}, starred: {round:0,rows:[],suggestions:new Set()},
};
let session = '';
let alternatives: Track[] = [];
let loading: ReturnType<typeof readPicks> | undefined;
const libraryData = () => Promise.all([
  api.playlists().catch(()=>({lists:[]})), api.saved().catch(()=>({items:[]})),
]);
// Android Auto can browse both lists together. Share the same library read
// across that pair, while still reading the freshest queue for every backfill.
let snapshot: {kind:Grid; at:number; data:ReturnType<typeof libraryData>} | undefined;
function pairedLibrary(kind:Grid) {
  if (snapshot && snapshot.kind!==kind && Date.now()-snapshot.at < 2000) {
    const {data}=snapshot;
    snapshot=undefined;
    return data;
  }
  snapshot = {kind,at:Date.now(),data:libraryData()};
  return snapshot.data;
}

export function carPicks(kind: Grid, refresh: boolean): ReturnType<typeof readPicks> {
  const current = listeningId();
  if (session !== current) {
    session = current;
    snapshot=undefined;
    alternatives=[];
    loading=undefined;
    for (const grid of Object.values(grids)) { grid.rows=[]; grid.round=0; grid.suggestions.clear(); }
  }
  if (kind==='quick') return readPicks(kind,refresh,current);
  if (!refresh && loading) return loading;
  const task = readPicks(kind,refresh,current).finally(()=>{if(loading===task)loading=undefined});
  loading = task;
  return task;
}

async function readPicks(kind:Grid, refresh:boolean, current:string):Promise<{grid:Grid;songs:(ReturnType<typeof songFromTrack> & {track:Track})[]}> {
  const grid = grids[kind];
  const round = refresh ? ++grid.round : grid.round;
  const previous = refresh ? grid.rows : [];
  const [{ state }, {artists:stars}] = await Promise.all([api.feedbackState(), api.favArtists().catch(()=>({artists:[]}))]);
  const blocked = new Set(Object.keys(state).filter(key => state[key]?.hide || state[key]?.dislike));
  const heard = new Set([...heardIn(state), ...startedOnRecord()]);
  const manual = searchChoices.get().filter(t=>!blocked.has(t.key));
  const allowed = recommendationGuard(manual,stars);
  const other = grids[kind === 'quick' ? 'starred' : 'quick'];
  let rows = refresh ? [] : grid.rows.filter(t=>allowed(t)&&!blocked.has(t.key)).filter(outsideGrid(other.rows));
  if (rows.length < 9) {
    const [[lists,saved], queue] = await Promise.all([pairedLibrary(kind), api.last().catch(()=>null)]);
    const library = pickLibrary(lists.lists,saved.items,manual,blocked).filter(allowed);
    const discoveries = (queue?.items ?? []).filter(row=>allowed(row.track));
    if (kind === 'quick') {
      const settings = await api.settings();
      const fresh = discoveryPool(discoveries, saved.items, heard, blocked);
      const ranked = await moodPicks(library, previous, settings.mood_queue !== false, round, fresh,manual).catch(()=>[]);
      // Browse requests can arrive in either order. A short queue can borrow
      // the same artist pages without opening a second set of provider calls.
      if (!refresh && current===session && !alternatives.length &&
          fillPicks([],library,discoveries.map(x=>x.track).filter(t=>!blocked.has(t.key)),[],0).length<9) {
        await carPicks('starred',false).catch(()=>undefined);
      }
      const extras=gridAlternatives({artists:stars,discoveries,library,manual,heard,blocked},alternatives);
      // The other grid may have finished while the mood request was pending.
      const free = outsideGrid(other.rows);
      const picks = [...rows.filter(free),...ranked.filter(free).filter(outsideGrid(rows))];
      const reserve = discoveries.map(x=>x.track).filter(t=>!blocked.has(t.key)&&free(t));
      rows = fillPicks(picks,library.filter(free),[...reserve,...extras.filter(free)],previous,round,manual);
    } else {
      const {artists,source} = releaseArtists(stars,library,discoveries,heard,blocked);
      const input = {artists,discoveries,library,manual,heard,blocked};
      let extras=refresh?[]:gridAlternatives(input,alternatives);
      const choose = (tracks:Track[]) => artistGrid(input,other.rows,round,tracks,refresh?undefined:grid,previous,extras);
      let selection = choose([]);
      const ready=pairReady(input,other.rows,selection,extras);
      if (artists.length && (refresh || !ready || (source==='favorites' && selection.suggestions.size))) {
        const controller = new AbortController();
        // Don't make the car wait on a slow catalog if there are already nine local picks.
        const timeout = ready ? 750 : 8000;
        const timer = setTimeout(() => controller.abort(), timeout);
        let partial: Track[] = [];
        try {
          const tracks = await Promise.race([
            artistReleases(artists, round, controller.signal, (songs,reserves) => {
              partial = songs;
              extras = gridAlternatives(input,reserves);
              if (!refresh && source==='queue' && pairReady(input,other.rows,choose(songs),extras)) controller.abort();
            },manual).catch(()=>partial),
            new Promise<Track[]>(resolve => controller.signal.addEventListener('abort', () => resolve(partial), { once: true })),
          ]);
          selection = choose(tracks);
        } finally { clearTimeout(timer); controller.abort(); }
      }
      rows = selection.rows;
      if (grid.round === round && session===current) {
        grid.suggestions = selection.suggestions;
        alternatives = extras;
      }
    }
  }
  if (grid.round === round && session === current) grid.rows = rows;
  else rows = grid.rows;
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
