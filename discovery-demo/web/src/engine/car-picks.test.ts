import { afterEach, expect, it, vi } from 'vitest';
import { api, type Track } from '../api';
import { carPicks } from './car-picks';
import { listeningId } from './session';

const songs = (count:number) => Array.from({length:count},(_,i)=>({
  track:{key:'pick-'+i,title:'Track '+i,artists:['Artist '+i],provider:'deezer'} as Track,
}));

function setup() {
  listeningId(true);
  vi.spyOn(api,'settings').mockResolvedValue({mood_queue:false} as never);
  vi.spyOn(api,'saved').mockResolvedValue({items:[]} as never);
  vi.spyOn(api,'playlists').mockResolvedValue({lists:[]} as never);
  vi.spyOn(api,'favArtists').mockResolvedValue({artists:[{name:'River'}]} as never);
  const feedback = vi.spyOn(api,'feedbackState').mockResolvedValue({state:{}} as never);
  const artist = vi.spyOn(api,'artist').mockRejectedValue(new Error('offline'));
  const queue = vi.spyOn(api,'last').mockResolvedValue({items:songs(28)} as never);
  return {feedback,artist,queue};
}

afterEach(()=>vi.restoreAllMocks());

it('rechecks both Android Auto grids after starring a name previously seen only in a title',async()=>{
  setup();
  const quick = await carPicks('quick',false);
  const starred = await carPicks('starred',false);
  const titles = [quick.songs[0]!.track.title, starred.songs[0]!.track.title];
  vi.mocked(api.favArtists).mockResolvedValue({artists:titles.map(name=>({name}))} as never);
  const repaired = [...(await carPicks('quick',false)).songs, ...(await carPicks('starred',false)).songs];
  expect(repaired).toHaveLength(18);
  expect(repaired.some(row=>titles.includes(row.track.title))).toBe(false);
});

it.each([6,14])('uses a single batch of untimed artist tracks for both Android Auto grids with %i queue rows',async count=>{
  const {artist,queue}=setup();
  vi.mocked(api.favArtists).mockResolvedValue({artists:[]});
  queue.mockResolvedValue({items:songs(count)} as never);
  artist.mockImplementation(async ({name})=>({artist:{name,
    songs:Array.from({length:3},(_,i)=>({key:name+'-'+i,title:'Choice '+i,artists:[name],provider:'deezer'})),
  }} as never));
  const [quick,latest] = await Promise.all([carPicks('quick',false),carPicks('starred',false)]);
  expect(quick.songs).toHaveLength(9);
  expect(latest.songs).toHaveLength(9);
  expect(new Set([...quick.songs,...latest.songs].map(row=>row.id)).size).toBe(18);
  expect(artist.mock.calls.length).toBeLessThanOrEqual(6);
  expect(await carPicks('starred',false)).toEqual(latest);
  expect(await carPicks('quick',false)).toEqual(quick);
});

it('keeps simultaneous Android Auto grid loads disjoint and repairs just a hidden tile',async()=>{
  const {feedback,artist}=setup();
  const [quick,latest] = await Promise.all([carPicks('quick',false),carPicks('starred',false)]);
  const keys=(result:typeof quick)=>result.songs.map(row=>row.id);
  expect(new Set([...keys(quick),...keys(latest)]).size).toBe(18);
  expect(keys(await carPicks('starred',false))).toEqual(keys(latest));
  expect(artist).toHaveBeenCalledTimes(1);
  const hidden=latest.songs[0]!.id;
  feedback.mockResolvedValue({state:{[hidden]:{hide:true}}} as never);
  const repaired = await carPicks('starred',false);
  expect(keys(repaired)).not.toContain(hidden);
  expect(keys(repaired).slice(0,8)).toEqual(keys(latest).slice(1));
  expect(new Set([...keys(quick),...keys(repaired)]).size).toBe(18);
  const updated = await carPicks('quick',true);
  expect(keys(await carPicks('starred',false))).toEqual(keys(repaired));
  expect(new Set([...keys(updated),...keys(repaired)]).size).toBe(18);
});

it('fills partial Android Auto picks after a later queue update and never repeats provider aliases',async()=>{
  const {queue,feedback}=setup();
  queue.mockResolvedValue({items:songs(6)} as never);
  const first = await carPicks('starred',false);
  expect(first.songs).toHaveLength(3);
  const late=songs(30);
  feedback.mockResolvedValue({state:{'pick-9':{complete:true}}} as never);
  queue.mockResolvedValue({items:[...late,{track:{...late[9]!.track,key:'alias',provider:'ytmusic'}}]} as never);
  const later=await carPicks('starred',false);
  expect(later.songs).toHaveLength(9);
  expect(later.songs.slice(0,3)).toEqual(first.songs);
  expect(later.songs.map(s=>s.title)).not.toContain('Track 9');
});
