// @vitest-environment happy-dom
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, type ArtistView, type FavArtist, type PlaylistSummary, type Track } from './api';
import { QuickPicks } from './QuickPicks';
import { PickGridFrame, QuickPicksSkeleton } from './QuickPicksSkeleton';
import { favArtistsStore } from './fav-artists-store';
import { outsideGrid, artistReleases, discoveryPool, latestPicks, moodPicks, playlistPool, pickYear } from './engine/quick-picks';

const thisYear = String(new Date().getUTCFullYear());
const song = (title: string, artist = 'River') => ({
  key: title, title, artists: [artist], provider: 'deezer', release: { date: thisYear, precision: 'year' },
} as Track);
const list = (tracks: Track[]) => ({ id: 'road', items: tracks.map(track => ({ key: track.key, track })) } as PlaylistSummary);
const star = { name: 'River', pageId: 'dz:42' } as FavArtist;

afterEach(() => { cleanup(); favArtistsStore.reset(); vi.restoreAllMocks(); });

it('reserves both grids through lazy loading, favorites lookup and pending discovery, then shows genuine empty states', async () => {
  let finish!: (response:{artists:FavArtist[]})=>void;
  vi.spyOn(api,'favArtists').mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  const {container,rerender}=render(<QuickPicksSkeleton/>);
  const view=(pending:boolean)=><QuickPicks lists={[]} saved={null} follow={false} mood={null} pending={pending}
    discoveries={[]} heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null}/>;
  const loading=()=>{
    expect(container.querySelectorAll('.pick-grid[aria-busy=true]')).toHaveLength(2);
    expect(container.querySelectorAll('.pick-grid__refresh:disabled')).toHaveLength(2);
    expect(container.querySelectorAll('.pick-song--skeleton[aria-hidden=true]')).toHaveLength(18);
    expect(screen.queryByRole('button',{name:/^Play /})).toBeNull();
  };
  loading();
  rerender(view(false));
  await waitFor(()=>expect(finish).toBeDefined());
  loading();
  rerender(view(true));
  await act(async()=>finish({artists:[]}));
  loading();
  rerender(view(false));
  expect(container.querySelectorAll('.pick-song--skeleton')).toHaveLength(0);
  expect(screen.getAllByRole('status')).toHaveLength(2);
  expect(container.querySelectorAll('.pick-grid[aria-busy=false]')).toHaveLength(2);
});

it('removes misleading titles from already displayed shelves when the stars arrive', async()=>{
  const favorites=vi.spyOn(api,'favArtists').mockResolvedValue({artists:[]});
  vi.spyOn(api,'artist').mockRejectedValue(new Error('offline'));
  const discoveries=Array.from({length:28},(_,i)=>({track:song('Cut '+i,'Act '+i)}));
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={discoveries as never}
    heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null}/>);
  const displayed=()=>screen.queryAllByRole('button',{name:/^Play /}).map(b=>b.title.split(' · ')[0]!);
  await waitFor(()=>expect(displayed()).toHaveLength(18));
  const names=[displayed()[0]!,displayed()[9]!];
  favorites.mockResolvedValue({artists:names.map(name=>({...star,name,pageId:null}))});
  await act(async()=>favArtistsStore.reload());
  await waitFor(()=>{
    const titles=displayed();
    expect(new Set(titles).size).toBe(18);
    expect(titles.some(t=>names.includes(t))).toBe(false);
  });
});

it('keeps playable picks during a refresh and gives an instant result a complete turn', () => {
  const refresh=vi.fn();
  const view=(busy:boolean)=><PickGridFrame title="Quick picks" count={1} busy={busy} refresh={refresh}>
    <button type="button" className="pick-song">Play fixture</button>
  </PickGridFrame>;
  const {container,rerender}=render(view(true));
  const playable=screen.getByRole('button',{name:'Play fixture'});
  expect(container.querySelectorAll('.pick-song--skeleton')).toHaveLength(8);
  rerender(view(false));
  expect(container.querySelectorAll('.pick-song--skeleton')).toHaveLength(0);
  expect(screen.getByRole('button',{name:'Play fixture'})).toBe(playable);
  const button=screen.getByRole('button',{name:'Refresh Quick picks'});
  const arrow=button.querySelector('svg')!;
  expect(arrow.getAttribute('viewBox')).toBe('0 0 24 24');
  fireEvent.click(button);
  expect(refresh).toHaveBeenCalledOnce();
  expect(arrow.dataset.turning).toBe('true');
  fireEvent.animationIteration(arrow);
  expect(arrow.dataset.turning).toBeUndefined();
});

it('uses the release year from catalog or queue metadata and omits missing or invalid dates',()=>{
  const t={...song('One'),release:undefined};
  expect(pickYear({...t,release_year:2008} as Track)).toBe('2008');
  expect(pickYear({...t,release_date:'2019-06-22'} as Track)).toBe('2019');
  expect(pickYear(t,'2020')).toBe('2020');
  expect(pickYear(t,'2100')).toBeUndefined();
  expect(pickYear(t)).toBeUndefined();
});

// Record each commit, including the ones that render() and waitFor() normally
// collapse. A final count of 18 alone cannot detect one grid painting first.
function watchPicks() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const frames: string[][][] = [];
  const record = () => {
    const pair = Array.from(container.querySelectorAll('.pick-grid'), grid =>
      Array.from(grid.querySelectorAll('button.pick-song'), button => button.getAttribute('title')!));
    if (pair.some(rows => rows.length)) frames.push(pair);
  };
  const view = (count: number, prefix = 'Song') => <Profiler id="grids" onRender={record}>
    <QuickPicks lists={[]} saved={null} follow={false} mood={null}
      discoveries={Array.from({length:count}, (_,i) => ({track:song(prefix + i,'Artist ' + i)})) as never}
      heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null} />
  </Profiler>;
  const {rerender} = render(view(0), {container});
  return {frames, queue: (count:number, prefix?:string) => rerender(view(count, prefix))};
}

it('first paints both full grids in one commit when a queue arrives after empty startup', async () => {
  vi.spyOn(api, 'favArtists').mockResolvedValue({artists:[]});
  vi.spyOn(api, 'artist').mockImplementation(() => new Promise(() => {}));
  const {frames,queue} = watchPicks();
  await waitFor(() => expect(favArtistsStore.status()).toBe('ready'));
  expect(frames).toHaveLength(0);
  queue(24);
  expect(frames[0]?.map(grid => grid.length)).toEqual([9,9]);
  expect(new Set(frames[0]?.flat()).size).toBe(18);
  queue(36, 'Later');
  await act(async () => { await Promise.resolve(); });
  for (const pair of frames) expect(pair).toEqual(frames[0]);
});

it('includes timely favorite releases in the first pair alongside queue picks', async () => {
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[star]});
  vi.spyOn(api,'artist').mockResolvedValue({artist:{name:'River',songs:[song('Single')],albums:[],singles:[]}} as never);
  const {frames,queue}=watchPicks();
  queue(24);
  await waitFor(()=>expect(frames[0]?.map(grid => grid.length)).toEqual([9,9]));
  expect(frames[0]![1]).toContain('Single · River');
  expect(new Set(frames[0]!.flat()).size).toBe(18);
});

it('keeps both grids available and stable when favorites arrive after the queue', async () => {
  let finish!: (result:{artists:FavArtist[]})=>void;
  vi.spyOn(api,'favArtists').mockImplementation(() => new Promise(resolve => {finish=resolve}));
  vi.spyOn(api,'artist').mockResolvedValue({artist:{name:'River',songs:[song('Late')],albums:[],singles:[]}} as never);
  const {frames,queue}=watchPicks();
  queue(18);
  await waitFor(()=>expect(frames[0]?.map(grid => grid.length)).toEqual([9,9]));
  expect(screen.getByRole('button', {name:'Refresh New from favorite artists'}).hasAttribute('disabled')).toBe(false);
  await act(async()=>finish({artists:[star]}));
  for(const pair of frames)expect(pair).toEqual(frames[0]);
});

it('shares sparse results and fills remaining slots without replacing earlier picks', async () => {
  vi.spyOn(api, 'favArtists').mockImplementation(() => new Promise(() => {}));
  const {frames,queue}=watchPicks();
  queue(6);
  await waitFor(()=>expect(frames[0]?.map(grid=>grid.length)).toEqual([3,3]));
  queue(30);
  const final=frames.at(-1)!;
  expect(new Set(final.flat()).size).toBe(18);
  frames[0]!.forEach((grid,i)=>expect(final[i]).toEqual(expect.arrayContaining(grid)));
});

it('publishes a 14-song guest queue as two full grids together using artist page tracks', async()=>{
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[]});
  const pending: Array<()=>void> = [];
  vi.spyOn(api,'artist').mockImplementation(({name})=>new Promise(resolve=>{
    pending.push(()=>resolve({artist:{name,songs:[
      {...song('Song'+name!.split(' ')[1],name),key:'duplicate-'+name},
      {...song('Catalog '+name,name),release:undefined},
    ]}} as never));
  }));
  const {frames,queue}=watchPicks();
  await waitFor(()=>expect(favArtistsStore.status()).toBe('ready'));
  queue(14);
  await waitFor(()=>expect(pending.length).toBeGreaterThanOrEqual(4));
  await act(async()=>{pending[0]!();pending[1]!();pending[2]!()});
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,800))});
  expect(frames).toEqual([]);
  await act(async()=>pending[3]!());
  await waitFor(()=>expect(frames[0]?.map(grid=>grid.length)).toEqual([9,9]));
  expect(new Set(frames[0]!.flat()).size).toBe(18);
  expect(frames[0]!.flat().filter(s=>s.startsWith('Catalog'))).toHaveLength(4);
  queue(25,'Later');
  for (const pair of frames) expect(pair).toEqual(frames[0]);
});

it('keeps undated and older matches as picks, omitting wrong artists, future and alternate blocked tracks',async()=>{
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[]});
  vi.spyOn(api,'artist').mockImplementation(async ({name})=>({artist:{name,songs:[
    {...song('Older '+name,name),release:{date:'2001'}},
    song('Wrong '+name,'Other artist'),
    {...song('Future '+name,name),release:{date:'2100'}},
    {...song('Hidden','Artist 0'),key:'alternate-'+name},
  ]}} as never));
  const publishLeft=vi.fn(),publishRight=vi.fn();
  const discoveries=Array.from({length:14},(_,i)=>({track:{...song('Track '+i,'Artist '+i),release:undefined}}));
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null}
    discoveries={[...discoveries,{track:song('Hidden','Artist 0')}] as never}
    heard={new Set()} blocked={new Set(['Hidden'])} onPick={vi.fn()} playingKey={null}
    onQuickRows={publishLeft} onArtistRows={publishRight}/>);
  const grid=within(screen.getByRole('region',{name:'New from favorite artists'}));
  await waitFor(()=>expect(grid.getAllByRole('button',{name:/^Play /})).toHaveLength(9));
  expect(grid.queryByText('Pick')).toBeNull();
  expect(grid.getAllByText('2001').length).toBeGreaterThan(0);
  expect(grid.queryByText(thisYear)).toBeNull();
  expect(screen.getAllByRole('button',{name:/^Play /})).toHaveLength(18);
  expect(screen.queryByText(/Hidden|Wrong|Future/)).toBeNull();
  const first=(publish:typeof publishLeft)=>publish.mock.calls.find(([tracks])=>tracks.length)?.[0] as Track[];
  await waitFor(()=>expect(first(publishLeft)).toHaveLength(9));
  await waitFor(()=>expect(first(publishRight)).toHaveLength(9));
  expect(new Set([...first(publishLeft),...first(publishRight)].map(track=>track.key)).size).toBe(18);
});

it('does not halve a complete catalog just because the starting queue has three songs', async () => {
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[]});
  vi.spyOn(api,'artist').mockImplementation(async ({name})=>({artist:{name,
    songs:Array.from({length:3},(_,i)=>song('Release '+name+i,name)),albums:[],singles:[]}} as never));
  const {frames,queue} = watchPicks();
  queue(3);
  await waitFor(()=>expect(frames.at(-1)?.[1]).toHaveLength(9));
  expect(frames.at(-1)?.[0]).toHaveLength(3);
  expect(frames.at(-1)![1]!.every(title=>title.startsWith('Release'))).toBe(true);
});

it('backfills a manually refreshed grid as sync arrives and repairs hidden tiles without another refresh',async()=>{
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[star]});
  const lookup = vi.spyOn(api,'artist').mockImplementation(async ({refresh})=>({artist:{
    name:'River',songs:[song(refresh?'Refreshed':'First')],albums:[],singles:[]}} as never));
  const publish = vi.fn();
  const view = (count:number,blocked:string[]=[]) => <QuickPicks lists={[]} saved={null} follow={false} mood={null}
    discoveries={Array.from({length:count},(_,i)=>({track:song('Track '+i,'Artist '+i)})) as never}
    heard={new Set()} blocked={new Set(blocked)} onPick={vi.fn()} playingKey={null} onArtistRows={publish}/>;
  const {rerender}=render(view(2));
  const right=within(screen.getByRole('region',{name:'New from favorite artists'}));
  const left=within(screen.getByRole('region',{name:'Quick picks'}));
  const labels=(grid:typeof right)=>grid.getAllByRole('button',{name:/^Play /}).map(b=>b.title.split(' · ')[0]!);
  expect(await right.findByText('First')).toBeTruthy();
  fireEvent.click(right.getByRole('button',{name:/Refresh/}));
  expect(await right.findByText('Refreshed')).toBeTruthy();
  const original=labels(right);
  rerender(view(26));
  await waitFor(()=>expect(labels(right)).toHaveLength(9));
  const full=labels(right),quick=labels(left);
  expect(full.slice(0,original.length)).toEqual(original);
  expect(new Set([...full,...quick]).size).toBe(18);
  rerender(view(30,[full[3]!]));
  const repaired=labels(right);
  expect(repaired).toHaveLength(9);
  expect(repaired).not.toContain(full[3]);
  expect(repaired.slice(0,8)).toEqual(full.filter((_,i)=>i!==3));
  expect(labels(left)).toEqual(quick);
  expect(new Set([...repaired,...quick]).size).toBe(18);
  expect(lookup).toHaveBeenCalledTimes(2);
  await waitFor(()=>expect(publish.mock.calls.at(-1)?.[0]?.map((t:Track)=>t.key)).toEqual(repaired));
});

it('uses spare unheard library choices only as labeled picks during a catalog outage',async()=>{
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[star]});
  vi.spyOn(api,'artist').mockRejectedValue(new Error('offline'));
  const library = Array.from({length:23},(_,i)=>song('Saved '+i,'Artist '+i));
  render(<QuickPicks lists={[list(library)]} saved={null} follow={false} mood={null} discoveries={[]}
    heard={new Set(['Saved 12'])} blocked={new Set(['Saved 11'])} onPick={vi.fn()} playingKey={null}/>);
  const grid=within(screen.getByRole('region',{name:'New from favorite artists'}));
  await waitFor(()=>expect(grid.getAllByText(thisYear)).toHaveLength(9));
  expect(grid.queryByText('Pick')).toBeNull();
  expect(grid.queryByText('Saved 11')).toBeNull();
  expect(grid.queryByText('Saved 12')).toBeNull();
  expect(grid.getByText(/New to you/)).toBeTruthy();
  expect(new Set(screen.getAllByRole('button',{name:/^Play /}).map(b=>b.title)).size).toBe(18);
});

it('checks a bounded second batch of favorites if the first nine return no releases',async()=>{
  const stars=Array.from({length:24},(_,i)=>({name:'Artist '+i} as FavArtist));
  let calls=0;
  vi.spyOn(api,'artist').mockImplementation(async ({name})=>({artist:{name,
    songs:++calls>9?[song('New '+name,name)]:[],albums:[],singles:[]}} as never));
  const tracks=await artistReleases(stars,0,new AbortController().signal,()=>{});
  expect(tracks).toHaveLength(9);
  expect(calls).toBe(18);
});

it('uses saved artists when the current preset has no explicit favorites and never writes a star',async()=>{
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[]});
  const edit = vi.spyOn(api,'editFavArtists');
  vi.spyOn(api,'artist').mockResolvedValue({artist:{
    name:'River', songs:[song('Fresh single')], singles:[], albums:[],
  } as unknown as ArtistView});
  const quick=vi.fn(), artists=vi.fn();
  render(<QuickPicks onQuickRows={quick} onArtistRows={artists} lists={[]} saved={[{track:song('Saved song')}] as never} follow={false} mood={null}
    heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null} />);
  const grid = within(screen.getByRole('region',{name:'New from favorite artists'}));
  expect(await grid.findByText('Fresh single')).toBeTruthy();
  expect(grid.getByText(/Based on your saved songs/)).toBeTruthy();
  await waitFor(()=>{
    expect(quick).toHaveBeenLastCalledWith([song('Saved song')]);
    expect(artists).toHaveBeenLastCalledWith([expect.objectContaining({key:'Fresh single'})]);
  });
  expect(edit).not.toHaveBeenCalled();
});

it('shows matching local releases while a provider stalls and ignores a stale favorite read',async()=>{
  let finish!:(value:{artists:FavArtist[]})=>void;
  vi.spyOn(api,'favArtists').mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}));
  vi.spyOn(api,'editFavArtists').mockResolvedValue({artists:[star]});
  const read=vi.spyOn(api,'artist').mockImplementation(()=>new Promise(()=>{}));
  const discoveries=[{track:song('Unplayed')},{track:song('Heard')},{track:song('Hidden')},{track:song('Another','Ridge')}];
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={discoveries as never}
    heard={new Set(['Heard'])} blocked={new Set(['Hidden'])} onPick={vi.fn()} playingKey={null} />);
  await waitFor(()=>expect(finish).toBeDefined());
  await favArtistsStore.add(star);
  finish({artists:[]});
  const grid=within(screen.getByRole('region',{name:'New from favorite artists'}));
  expect(await grid.findByText('Unplayed')).toBeTruthy();
  expect(grid.getAllByRole('button',{name:/^Play /})).toHaveLength(1);
  expect(favArtistsStore.has('River')).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
});

it('resolves a stale favorite page id by name and uses the album date when track dates are blank',async()=>{
  const read=vi.spyOn(api,'artist').mockRejectedValueOnce(Error('gone')).mockResolvedValue({artist:{
    name:'River', songs:[], singles:[{id:'current',year:thisYear}], albums:[],
  } as unknown as ArtistView});
  vi.spyOn(api,'album').mockResolvedValue({album:{tracks:[{...song('Recent'),release:{date:''}}]}} as never);
  const rows=await artistReleases([star],0,new AbortController().signal,()=>{});
  expect(read).toHaveBeenLastCalledWith({name:'River'},expect.any(AbortSignal));
  expect(rows[0]?.release?.date).toBe(thisYear);
});

it('shows nine distinct choices before a slow mood request resolves with only two saved tracks', async () => {
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists: [] });
  const score = vi.spyOn(api, 'mood').mockImplementation(() => new Promise(() => {}));
  const queue = Array.from({ length: 20 }, (_, n) => ({ track: song('Choice ' + n) }));
  render(<QuickPicks lists={[list([song('One'), song('Two')])]} saved={null} follow mood={null}
    discoveries={queue as never} heard={new Set()} blocked={new Set(['Choice 1'])} onPick={vi.fn()} playingKey={null} />);
  const grid = screen.getByRole('region', { name: 'Quick picks' });
  const labels = () => within(grid).getAllByRole('button', { name: /^Play / }).map(b => b.title);
  expect(new Set(labels()).size).toBe(9);
  expect(labels()).not.toContain('Choice 1 · River');
  await waitFor(() => expect(score).toHaveBeenCalled());
  expect(grid.getAttribute('aria-busy')).toBe('true');
  expect(labels()).toHaveLength(9);
});

it('gives searched artists more exposure among existing stars without inserting unrelated artists', () => {
  const releases = Array.from({ length: 20 }, (_, n) => song('Track ' + n, 'Artist ' + n));
  const manual = [song('Chosen song', 'Artist 17'), song('Other', 'Not starred')];
  const positions = (choices: Track[]) => Array.from({ length: 60 }, (_, i) =>
    latestPicks(releases, [], new Set(), 20, 'session' + i, choices).map(t => t.key)).flat();
  const baseline = positions([]), preferred = positions(manual);
  const appearances = (keys: string[]) => keys.filter(key => key === 'Track 17').length;
  expect(appearances(preferred)).toBeGreaterThan(appearances(baseline));
  expect(preferred.every(key => key.startsWith('Track '))).toBe(true);
});

it('spreads releases across artists even if one album has every newest date', () => {
  const pool = ['A', 'B', 'C'].flatMap((artist, i) => Array.from({ length: 10 }, (_, n) => ({
    ...song(artist + n, artist), release: { ...song('').release!, date: String(2025 - i) },
  })));
  const picks = latestPicks(pool, [], new Set(), 3);
  expect(picks.map(t => t.artists![0])).toEqual(['A','B','C','A','B','C','A','B','C']);
  expect(latestPicks(pool.slice(0, 10), [], new Set(), 3)).toHaveLength(3);
});

it('mixes two new matches into seven playlist picks and omits heard, blocked, saved and mismatched songs', async () => {
  const saved = Array.from({ length: 10 }, (_, n) => song('Saved ' + n));
  const suggestions = ['Like', 'Like2', 'WrongMood', 'DislikedStyle', 'Heard', 'Blocked', 'Favorite', 'Saved 1']
    .map(title => ({ track: song(title) }));
  const fresh = discoveryPool(suggestions as never, [{ track: song('Favorite') }] as never, new Set(['Heard']), new Set(['Blocked']));
  expect(fresh.map(t => t.key)).toEqual(['Like','Like2','WrongMood','DislikedStyle','Saved 1']);
  vi.spyOn(api, 'mood').mockResolvedValue({ confidence: .9,
    fit: { Like: .95, Like2: .8, WrongMood: .1, DislikedStyle: 1 },
    tasteFit: { Like: .95, Like2: .8, WrongMood: 1, DislikedStyle: .1 },
  } as never);
  const rows = await moodPicks(saved, [], true, 0, fresh);
  expect(rows).toHaveLength(9);
  expect(rows[2]?.key).toBe('Like');
  expect(rows[6]?.key).toBe('Like2');
  expect(rows.filter(t => t.key.startsWith('Saved'))).toHaveLength(7);
  expect((await moodPicks(saved, [], true, 0, fresh.slice(1))).filter(t => !t.key.startsWith('Saved')).map(t => t.key)).toEqual(['Like2']);
});

it('ranks saved playlists by listening mood and avoids repeated recordings across lists', async () => {
  const pool = playlistPool([list([song('One'), song('Two')]), list([song('Two'), song('Three'), { ...song('Three'), key: 'other-source' }])], null);
  const score = vi.spyOn(api, 'mood').mockResolvedValue({ fit: { Two: .1, Three: .9, One: .6 } } as never);
  expect((await moodPicks(pool, [], true, 0)).map(t => t.title)).toEqual(['Three', 'One', 'Two']);
  expect(score).toHaveBeenCalledWith(expect.objectContaining({ scoreOnly: true, upcoming: [] }));
  await moodPicks(pool, [], false, 1);
  expect(score).toHaveBeenCalledTimes(1);
});

it('checks actual releases, skips unrelated credits, old and future songs, and survives a failed artist source', async () => {
  vi.spyOn(api, 'artist').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({ artist: {
    id: 'dz:42', name: 'River', songs: [song('Other', 'River Club'), { ...song('Archive'), release: { date: '2001' } },
      { ...song('Later'), release: { date: '2099' } }], albums: [{ id: 'a', kind: 'album', year: thisYear }], singles: [],
  } as unknown as ArtistView });
  vi.spyOn(api, 'album').mockResolvedValue({ album: { year: thisYear, artwork: 'art', tracks: [song('Latest')] } } as never);
  const results = await artistReleases([{ name: 'Missing' } as FavArtist, star], 0, new AbortController().signal, () => {});
  expect(results.map(t => t.title)).toEqual(['Latest']);
  expect(results[0]?.artwork).toBe('art');
});

it('renders the mood discoveries as New and gives later stars a turn without moving the queue', async () => {
  const artists = ['River', 'Valley', 'Ridge', 'Brook'].map(name => ({ name } as FavArtist));
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists });
  vi.spyOn(api, 'artist').mockImplementation(async ({ name }) => ({ artist: {
    name, songs: Array.from({ length: 10 }, (_, i) => song(name + ' single ' + i, name)), albums: [], singles: [],
  } as unknown as ArtistView }));
  const score = vi.spyOn(api, 'mood').mockResolvedValue({ fit: { Nova: .9, Night: .8 }, confidence: .9 } as never);
  const onPick = vi.fn();
  const discoveries = ['Nova', 'Night'].map(title => ({ track: song(title) }));
  render(<QuickPicks lists={[list(Array.from({ length: 12 }, (_, i) => song('Song ' + i)))]}
    saved={null} discoveries={discoveries as never} follow mood={null} heard={new Set()} blocked={new Set()}
    onPick={onPick} playingKey={null} />);
  const picks = within(screen.getByRole('region', { name: 'Quick picks' }));
  const releases = within(screen.getByRole('region', { name: 'New from favorite artists' }));
  await waitFor(() => expect(picks.getAllByText('New')).toHaveLength(2));
  expect(picks.getAllByRole('button', { name: /^Play / })).toHaveLength(9);
  expect(releases.getAllByRole('button', { name: /^Play / })).toHaveLength(9);
  for (const { name } of artists) expect(releases.getAllByText(name).length).toBeGreaterThanOrEqual(2);
  expect(score).toHaveBeenCalledWith(expect.objectContaining({ scoreOnly: true, upcoming: [] }));
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.click(picks.getByRole('button', { name: /^Play Nova/ }));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ key: 'Nova' }));
});

it('publishes a full release batch without painting partial provider responses',async()=>{
  const artists=['A','B','C'].map(name=>({name} as FavArtist));
  vi.spyOn(api,'favArtists').mockResolvedValue({artists});
  const pending:Record<string,()=>void>={};
  vi.spyOn(api,'artist').mockImplementation(({name})=>new Promise(resolve=>{
    pending[name!]=()=>resolve({artist:{name,songs:Array.from({length:3},(_,i)=>song(name!+i,name)),albums:[],singles:[]} as unknown as ArtistView});
  }));
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null}/>);
  const grid=within(screen.getByRole('region',{name:'New from favorite artists'}));
  await waitFor(()=>expect(Object.keys(pending)).toHaveLength(3));
  pending.A!();pending.B!();
  await new Promise(r=>setTimeout(r,5));
  expect(grid.queryAllByRole('button',{name:/^Play /})).toHaveLength(0);
  pending.C!();
  await waitFor(()=>expect(grid.getAllByRole('button',{name:/^Play /})).toHaveLength(9));
});

it('rejects a recording with a different provider key in the other grid',()=>{
  const t=song('Cathedral','Jade Bird');
  const eligible=outsideGrid([t]);
  expect(eligible({...t,key:'other',provider:'ytmusic'})).toBe(false);
  expect(eligible(song('Different song','Jade Bird'))).toBe(true);
});

it('keeps cold-start grids disjoint across providers and independent refreshes',async()=>{
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[]});
  vi.spyOn(api,'artist').mockResolvedValue({artist:{name:'River',songs:[],albums:[],singles:[]}} as never);
  vi.spyOn(api,'mood').mockResolvedValue({fit:{}} as never);
  const discoveries=Array.from({length:45},(_,i)=>({track:song('Track '+i,'River '+i)}));
  const quick=vi.fn(),artist=vi.fn();
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={discoveries as never}
    heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null} onQuickRows={quick} onArtistRows={artist}/>);
  const grid=(n:string)=>within(screen.getByRole('region',{name:n}));
  const first=grid('Quick picks'),second=grid('New from favorite artists');
  const titles=(g:typeof first)=>g.queryAllByRole('button',{name:/^Play /}).map(b=>b.getAttribute('aria-label'));
  await waitFor(()=>expect(new Set([...titles(first),...titles(second)]).size).toBe(18));
  await waitFor(()=>expect(first.getByRole('button',{name:/Refresh/}).hasAttribute('disabled')).toBe(false));
  const right=titles(second);
  fireEvent.click(first.getByRole('button',{name:/Refresh/}));
  await waitFor(()=>expect(first.getByRole('button',{name:/Refresh/}).hasAttribute('disabled')).toBe(false));
  expect(titles(second)).toEqual(right);
  const left=titles(first);
  await waitFor(()=>expect(second.getByRole('button',{name:/Refresh/}).hasAttribute('disabled')).toBe(false));
  fireEvent.click(second.getByRole('button',{name:/Refresh/}));
  await waitFor(()=>expect(titles(second)).not.toEqual(right));
  expect(titles(first)).toEqual(left);
  await waitFor(()=>{
    const tiles=[...(quick.mock.calls.at(-1)?.[0]??[]),...(artist.mock.calls.at(-1)?.[0]??[])];
    expect(new Set(tiles.map(t=>t.title)).size).toBe(18);
  });
});

it('shows two independent nine-song grids and refreshes only the requested source', async () => {
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists: [star] });
  const saved = Array.from({ length: 20 }, (_, i) => song('Saved ' + i));
  const releases = Array.from({ length: 20 }, (_, i) => song('Release ' + i));
  const artist = vi.spyOn(api, 'artist').mockResolvedValue({ artist: { name: 'River', songs: releases, albums: [], singles: [] } as unknown as ArtistView });
  const score = vi.spyOn(api, 'mood').mockResolvedValue({ fit: {} } as never);
  const onPick = vi.fn();
  render(<QuickPicks lists={[list(saved)]} saved={null} follow mood={null}
    heard={new Set(['Release 0'])} blocked={new Set(['Saved 0', 'Release 1'])} onPick={onPick} playingKey={null} />);
  const picks = within(screen.getByRole('region', { name: 'Quick picks' }));
  const latest = within(screen.getByRole('region', { name: 'New from favorite artists' }));
  const tiles = (grid: typeof picks) => grid.queryAllByRole('button', { name: /^Play / });
  const labels = (grid: typeof picks) => tiles(grid).map(b => b.title);
  await waitFor(() => { expect(tiles(picks)).toHaveLength(9); expect(tiles(latest)).toHaveLength(3); });
  expect(tiles(picks)[0]?.textContent).toContain('Saved 1');
  expect(tiles(latest)[0]?.textContent).toContain('Release 2');
  const left = labels(picks), right = labels(latest);
  fireEvent.click(picks.getByRole('button', { name: /Refresh/ }));
  await waitFor(() => expect(labels(picks).every(t => !left.includes(t))).toBe(true));
  expect(labels(latest)).toEqual(right);
  expect(artist).toHaveBeenCalledTimes(1);
  const updated = labels(picks);
  fireEvent.click(latest.getByRole('button', { name: /Refresh/ }));
  await waitFor(() => expect(labels(latest).every(t => !right.includes(t))).toBe(true));
  expect(artist).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true, id: 'dz:42' }), expect.any(AbortSignal));
  expect(labels(picks)).toEqual(updated);
  expect(score).toHaveBeenCalledTimes(2);
  fireEvent.click(tiles(picks)[0]!);
  fireEvent.click(tiles(latest)[0]!);
  expect(onPick.mock.calls.map(([t]) => t.title)).toEqual([expect.stringMatching(/^Saved/), expect.stringMatching(/^Release/)]);
});

it('splits a queue of repeated artists between both cold-start grids without repeating a song', async () => {
  // The reported container dashboard showed the same nine queue songs in Quick picks and
  // New from favorite artists when the whole queue came from a handful of artists.
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists: [] });
  vi.spyOn(api, 'artist').mockResolvedValue({ artist: { name: 'Ninho', songs: [], albums: [], singles: [] } } as never);
  vi.spyOn(api, 'mood').mockResolvedValue({ fit: {} } as never);
  const names = ['Ninho', 'Jade Bird', 'Ir Sais', 'Dua Lipa', 'Justice', '50 Cent', 'Sia', 'Villagers'];
  const discoveries = Array.from({ length: 45 }, (_, i) => ({
    track: { ...song('Queue song ' + i, names[i % names.length]), key: 'q' + i, provider: 'ytmusic' },
  }));
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={discoveries as never}
    heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null} />);
  const grid = (name: string) => within(screen.getByRole('region', { name }));
  const first = grid('Quick picks'), second = grid('New from favorite artists');
  const titles = (g: typeof first) => g.queryAllByRole('button', { name: /^Play / }).map(b => b.getAttribute('aria-label'));
  await waitFor(() => { expect(titles(first)).toHaveLength(9); expect(titles(second)).toHaveLength(9); });
  await new Promise(r => setTimeout(r, 300));
  expect(new Set([...titles(first), ...titles(second)]).size).toBe(18);
});

it('fills New from favorite artists to all nine songs at once when releases are sparse', async () => {
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists: [star] });
  const recent = ['New one', 'New two'].map(title => song(title, 'River'));
  vi.spyOn(api, 'artist').mockResolvedValue({ artist: { name: 'River', songs: recent, albums: [], singles: [] } as unknown as ArtistView });
  vi.spyOn(api, 'mood').mockResolvedValue({ fit: {} } as never);
  const discoveries = Array.from({ length: 20 }, (_, i) => ({ track: song('Queue pick ' + i, 'Artist ' + i) }));
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={discoveries as never}
    heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null} />);
  const releases = within(screen.getByRole('region', { name: 'New from favorite artists' }));
  const quick = within(screen.getByRole('region', { name: 'Quick picks' }));
  await waitFor(() => expect(releases.getAllByRole('button', { name: /^Play / })).toHaveLength(9));
  expect(releases.getByText(/New to you/)).toBeTruthy();
  expect(quick.getAllByRole('button', { name: /^Play / })).toHaveLength(9);
  const titles = [...releases.getAllByRole('button', { name: /^Play / }), ...quick.getAllByRole('button', { name: /^Play / })]
    .map(button => button.getAttribute('aria-label'));
  expect(new Set(titles).size).toBe(18);
});

it('keeps New from favorite artists from filling all nine tiles with one artist', async () => {
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists: [star] });
  const many = Array.from({ length: 20 }, (_, i) => song('River track ' + i, 'River'));
  vi.spyOn(api, 'artist').mockResolvedValue({ artist: { name: 'River', songs: many, albums: [], singles: [] } as unknown as ArtistView });
  const discoveries = Array.from({ length: 20 }, (_, i) => ({ track: song('Other ' + i, 'Artist ' + i) }));
  render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} discoveries={discoveries as never}
    heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null} />);
  const releases = within(screen.getByRole('region', { name: 'New from favorite artists' }));
  const quick = within(screen.getByRole('region', { name: 'Quick picks' }));
  await waitFor(() => expect(releases.getAllByRole('button', { name: /^Play / })).toHaveLength(9));
  const labelsOf = (grid: typeof releases) => grid.getAllByRole('button', { name: /^Play / })
    .map((button: HTMLElement) => button.getAttribute('aria-label') ?? '');
  const artistsOf = (grid: typeof releases) => labelsOf(grid)
    .map((label: string) => / by (.*?) first in /.exec(label)?.[1] ?? '');
  const river = artistsOf(releases).filter((a: string) => a === 'River');
  expect(river.length).toBeLessThanOrEqual(3);
  expect(new Set(artistsOf(releases)).size).toBeGreaterThan(3);
  expect(quick.getAllByRole('button', { name: /^Play / })).toHaveLength(9);
  expect(new Set([...labelsOf(releases), ...labelsOf(quick)]).size).toBe(18);
});

it('keeps both guest skeleton grids while the queue is restoring', () => {
  vi.stubGlobal('AirwaveNative', {docker:true, hubMode:'guest', linked:false});
  try {
    const { container } = render(<QuickPicks lists={[]} saved={null} follow={false} mood={null} pending
      discoveries={[]} heard={new Set()} blocked={new Set()} onPick={vi.fn()} playingKey={null}/>);
    expect(container.querySelectorAll('.pick-grid[aria-busy=true]')).toHaveLength(2);
    expect(container.querySelectorAll('.pick-song--skeleton[aria-hidden=true]')).toHaveLength(18);
  } finally { vi.unstubAllGlobals(); }
});
