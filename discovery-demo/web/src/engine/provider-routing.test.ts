import {afterEach,expect,it,vi} from 'vitest';
import {LocalApi} from './local-api';
import {Store,MemoryBackend} from './store';
import {makeTrack} from './track';
import {playbackFor} from './shape';
import {providerPlayer,withSpotifyOrigin} from './provider-player';
import {looksLikeUrl,playbackOfTrack} from '../util';
import type {Track} from '../api';

const id='A123456789012345678901';
const spotify='https://open.spotify.com/track/'+id;
const url='https://soundcloud.com/fixture/track';
const song={title:'Downstream',artists:['River'],duration:149};
const sc=makeTrack({...song,provider:'soundcloud',platformId:'101',url});
const sp=makeTrack({...song,provider:'spotify',platformId:id,url:spotify});
const dz=makeTrack({...song,provider:'deezer',platformId:'202',url:'https://www.deezer.com/track/202'});

async function setup(){
 const api=new LocalApi({store:await Store.open(new MemoryBackend()),encoder:null,
   port:{request:async()=>{throw Error('Unexpected transport')},delay:async()=>{}}});
 vi.spyOn(api.sp,'resolveLink').mockResolvedValue({...sp,artists:[],incomplete:true});
 vi.spyOn(api.dz,'search').mockRejectedValue(Error('HTTP 503'));
 vi.spyOn(api.sc,'search').mockResolvedValue([sc]);
 vi.spyOn(api.ytm,'search').mockRejectedValue(Error('HTTP 403'));
 return api;
}
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers()});

it('keeps useful Spotify choices despite a failed catalog and avoids a YouTube query for a matching result',async()=>{
 const api=await setup();
 const data=(await api.handle('POST','/api/resolve',{url:'spotify:track:'+id})).body as any;
 expect(data).toMatchObject({kind:'choice',track:{url:spotify},tracks:[{url}]});
 expect(api.ytm.search).not.toHaveBeenCalled();
 const chosen=withSpotifyOrigin(data.track,data.tracks)[0]!;
 expect(playbackOfTrack(chosen).open.map(o=>o.url)).toEqual([url,spotify]);
 expect(withSpotifyOrigin(data.track,[{...chosen,title:'Other',also_on:[]}])[0]?.also_on).toEqual([]);
 const result=(await api.handle('POST','/api/complete-spotify',{artist:'River',title:'Downstream'})).body;
 expect(result).toMatchObject({tracks:[{url}]});
 expect(api.ytm.search).not.toHaveBeenCalled();
});

it('a stalled alternative cannot block a Spotify artist choice indefinitely',async()=>{
 const api=await setup();
 vi.useFakeTimers();
 const stall=vi.spyOn(api.dz,'search').mockImplementation(()=>new Promise(()=>{}));
 const reply=api.handle('POST','/api/complete-spotify',{artist:'River',title:'Downstream'});
 await vi.advanceTimersByTimeAsync(3100);
 expect((await reply).body).toMatchObject({tracks:[{url}]});
 expect(stall.mock.calls[0]?.[2]?.token?.cancelled).toBe(true);
});

it('revalidates merged SoundCloud links before a new recording search',async()=>{
 const api=await setup();
 const direct=vi.spyOn(api.sc,'resolveLink').mockResolvedValue(sc);
 const track={...dz,also_on:[{provider:'soundcloud',url,id:'101'}]};
 const answer=await api.handle('POST','/api/full-song',{track});
 expect(answer.body).toMatchObject({source:'soundcloud',url});
 expect(direct).toHaveBeenCalledOnce();
 expect(api.ytm.search).not.toHaveBeenCalled();
 expect(api.sc.search).not.toHaveBeenCalled();
});

it('builds official player URLs consistently and never renders arbitrary iframe URLs',()=>{
 for(const t of [sp,sc]){
   const widget=providerPlayer(t.provider,t.url);
   expect(widget?.provider).toBe(t.provider);
   expect(playbackFor(t).embed).toEqual(widget);
   expect(playbackOfTrack(t as unknown as Track).embed).toEqual(widget);
 }
 expect(providerPlayer('spotify',spotify+'x')).toBeNull();
 expect(providerPlayer('soundcloud','https://soundcloud.com.fake.invalid/a/b')).toBeNull();
 expect(playbackFor({...sc,url:'',embed_url:'https://fake.invalid'})).toMatchObject({open:[],embed:null});
 for(const q of ['spotify:track:'+id,'m.soundcloud.com/a/b','spotify.app.link/test'])expect(looksLikeUrl(q)).toBe(true);
});

it('an active Music refusal sends the next recording to a working source before using catalog quota',async()=>{
 const request=vi.fn(async()=>({status:403,headers:{},body:new Uint8Array()}));
 const publicYouTube=vi.fn(async()=>[]);
 const api=new LocalApi({store:await Store.open(new MemoryBackend()),encoder:null,publicYouTube,
   port:{request,delay:async()=>{}}});
 await api.handle('GET','/api/search?sources=ytmusic&q=First');
 expect(api.ytm.searchPaused()).toBe(true);
 vi.spyOn(api.sc,'search').mockResolvedValue([sc]);
 const reply=await api.handle('POST','/api/full-song',{track:dz,foreground:true});
 expect(reply.body).toMatchObject({source:'soundcloud',url});
 expect(request).toHaveBeenCalledOnce();
 expect(publicYouTube).toHaveBeenCalledOnce();
});
