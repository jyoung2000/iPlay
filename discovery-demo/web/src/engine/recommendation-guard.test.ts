import { describe, expect, it } from 'vitest';
import { recommendationGuard } from './recommendation-guard';
import { DEFAULT_ENGINE } from './config';
import { normaliseCriteria, runCustomDiscovery } from './custom-discovery';
import { scoreAll, type Context, type Track } from './engine';
import { Job, Pipeline } from './pipeline';
import { cleanTrack } from './shape';
import { SoundCloud } from './soundcloud';
import { makeTrack } from './track';

const star = { name: 'Paper North', deezerId: '42', pageId: 'yt:UC42' };
const seed = { key: 'seed', title: 'Bright Signals', artists: ['The Lanterns'], tags: [{ name: 'hip-hop' }] };
const upload = (title: string, ...artists: string[]) => ({ title, artists: artists.length ? artists : ['Another Band'] });
const eligible = recommendationGuard([seed], [star]);

describe('Recommendation identity', () => {
  it.each([
    'Paper North', 'PÁPER\u200b NORTH [Official Audio]', 'Paper North Official Music Video',
    'Paper North — Almost Home', 'Almost Home|Paper North', 'Almost Home (ft. Paper North)',
    'Paper North type beat', 'The Lanterns', 'Bright Signals (Lyrics)', 'Bright Signals [feat. Someone]',
    'The Lanterns Bright Signals', 'Bright Signals by The Lanterns',
  ])('rejects an unrelated upload claiming %s', title => {
    expect(eligible(upload(title))).toBe(false);
  });

  it('accepts structured guest credits, independent artists and real changes of genre', () => {
    expect(eligible(upload('Almost Home (feat. Paper North)', 'Another Band', 'Paper North'))).toBe(true);
    expect(eligible(upload('Paper Northern Lights'))).toBe(true);
    expect(eligible(upload('Bright Signals', 'The Lanterns - Topic'))).toBe(true);
    expect(eligible({ ...upload('A New Sound', 'Paper North'), tags: [{name:'classical'}] })).toBe(true);
    expect(eligible(upload('Fresh Arrival'))).toBe(true);
    expect(recommendationGuard([])(upload('Paper North'))).toBe(true);
  });

  it('only treats a short shared title as a conflict with independent genre evidence', () => {
    const check = recommendationGuard([{ ...seed, title: 'Home' }]);
    expect(check(upload('Home'))).toBe(true);
    expect(check({ ...upload('Home'), tags: [{name:'rock', inferred:true}] })).toBe(true);
    expect(check({ ...upload('Home'), tags: [{name:'rock'}] })).toBe(false);
    expect(check({ ...upload('Home'), tags: [{name:'hip-hop'}] })).toBe(true);
  });

  it('does not enforce an id guessed by name when the listener never selected that page', () => {
    const guessed = { ...upload(star.name, star.name), fav_artist:true, platform_id:'77' };
    expect(recommendationGuard([guessed])({ ...upload('Latest',star.name), provider:'deezer', artist_ids:{deezer:'42'} })).toBe(true);
  });

  it('distinguishes namesakes using ids within the same catalogue only', () => {
    const t = { ...upload('Another Song', star.name), provider: 'deezer' };
    expect(eligible({ ...t, artist_ids: {deezer:'77'} })).toBe(false);
    expect(eligible({ ...t, artist_ids: {deezer:'42'} })).toBe(true);
    expect(eligible({ ...t, provider:'ytmusic', artist_ids: {ytmusic:'UC77'} })).toBe(false);
    expect(eligible({ ...t, provider:'spotify', artist_ids: {spotify:'77'} })).toBe(true);
    expect(eligible({ ...upload('Still Here', 'Other', star.name), provider:'deezer', artist_ids: {deezer:'77'} })).toBe(true);
  });

  it('retains SoundCloud display metadata for manual use without trusting an uploader title as a credit', () => {
    const sc = new SoundCloud(null as never);
    const raw = {id:1, title:'Paper North - Almost Home', user:{username:'Clicks'}, duration:181000,
      permalink_url:'https://soundcloud.com/clicks/home'};
    const fake = cleanTrack(sc.toTrack(raw));
    expect(fake).toMatchObject({title:'Almost Home', artists:[star.name], artist_from_title:true});
    expect(eligible(fake)).toBe(false);
    expect(eligible(sc.toTrack({...raw, title:'Clicks x Paper North - Almost Home'}))).toBe(false);
    expect(eligible(sc.toTrack({...raw, user:{username:star.name}}))).toBe(true);
    expect(eligible(sc.toTrack({...raw, publisher_metadata:{artist:star.name}}))).toBe(true);
  });

  it('filters both the provisional and final pool before caps so real candidates fill the slots', async () => {
    const songs = [star.name, seed.title, ...Array.from({length:8}, (_, i) => 'Other song ' + i)]
      .map((title, i) => makeTrack({ provider:'ytmusic', platformId:String(i), title, artists:['Performer '+i], url:'', duration:188 }));
    const source = { related: async () => ({songs, artists:[]}), radio: async () => [] };
    const p = new Pipeline(null as never, null as never, null as never, source as never, null as never,
      {search:async()=>[]} as never, null, null);
    const partial: string[][] = [];
    const result = await p.gather(new Job('identity'), [seed], {seed:{ytm_vid:'s',dz:null}},
      {...DEFAULT_ENGINE, perSourceCap:8, mergedCap:8}, false, rows => partial.push(rows.map(t=>t['title'])),
      undefined, undefined, {allowCandidate:eligible, skipCharts:true});
    const expected = songs.slice(2).map(t=>t.title);
    expect(partial).toEqual([expected]);
    expect(result.cands.map(t=>t['title'])).toEqual(expected);
  });

  it('rechecks cached candidates at scoring and requires credit for keyword-only matches', () => {
    const song = (key:string, title:string, artist:string, ...relations:string[]): Track => ({
      key, title, artists:[artist], tags:[], release:null, bpm:null,
      provenance:relations.map(relation=>({relation,seed:'s'})),
    });
    const ctx: Context = {
      seeds:[song('s',seed.title,star.name)], vectors:new Map(), relatedArtists:new Map(),
      feedback:{track:{},artist:{},excluded:new Set(),hidden:new Set(),likedArtists:new Set(),events:0},
      impressions:{}, settings:{adventurous:0.5,fresh:false,vocals:'any'}, now:new Date('2026-06-01'),
    };
    const rows = [
      song('bait',star.name,'Clicks','radio'), song('title',seed.title,'Clicks','related_song'),
      song('keyword','Unrelated','Clicks','search_match'), song('credit','New song',star.name,'search_match'),
      song('radio','New voice','New Artist','search_match','radio'),
    ];
    expect(scoreAll(rows,ctx).map(s=>s.track.key).sort()).toEqual(['credit','radio']);
  });

  it('respects disabled import influence and does not train on rejected feedback', async () => {
    const { LocalApi } = await import('./local-api');
    const { MemoryBackend, Store } = await import('./store');
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({store, port:{ request: async () => {throw Error('offline fixture');} }, encoder:null});
    await store.addFeedback('a',seed.key,'like','The Lanterns',seed,null,1,{origin:'import:spotify'});
    const check = () => api['recommendationFilter']()(upload(seed.title));
    expect(check()).toBe(false);
    await store.put('settings',{listening_targets:{spotify:[]}});
    expect(check()).toBe(true);
    await store.put('settings',{});
    await store.addFeedback('b',seed.key,'dislike','The Lanterns',seed,null,2);
    expect(check()).toBe(true);
  });

  it('custom discovery reads deeper when apparent matches are bait', async () => {
    const crit = normaliseCriteria({count:5, artists:[{name:star.name,own:true,features:false,collaborators:false,similar:false}]});
    const bait = Array.from({length:5},(_,i)=>({...upload(star.name),key:'bad'+i,tags:[]}));
    bait.push({...upload('Paper North biggest hits'),key:'pretender',tags:[]});
    const real = {...upload('New single',star.name),key:'ok',tags:[]};
    const result = await runCustomDiscovery(crit,{
      openArtist:async()=>({name:star.name,songs:bait,features:[]}), everySong:async()=>[real],
      artistTop:async()=>[], search:async()=>[], enrichGenres:async()=>{},
    },{exclude:new Set(),known:new Set(),year:2026,taste:null});
    expect(result.picked.map(p=>p.track.key)).toEqual(['ok']);
  });
});
