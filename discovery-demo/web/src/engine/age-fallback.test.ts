import { expect, it, vi } from 'vitest';
import { api, type Track } from '../api';
import { findFullSong } from './full-song-chain';
import { resolveQueueSource, youtubeAgeRefusal } from './queue-audio';
const song:Track={id:'ytmusic:abcdefghijk',provider:'ytmusic',platform_id:'abcdefghijk',key:'iron veil|what a fucking joke|',title:'What A Fucking Joke',artists:['Iron Veil'],duration:262};
it('classifies an actual YouTube age refusal strictly, never a site message or generic 403',()=>{
 const refused='Sign in to confirm your age. This video may be inappropriate for some users.';
 expect(youtubeAgeRefusal('https://music.youtube.com/watch?v=abcdefghijk',refused)).toBe(true);
 expect(youtubeAgeRefusal('https://soundcloud.com/a/b',refused)).toBe(false);
 expect(youtubeAgeRefusal('https://music.youtube.com/watch?v=abcdefghijk','HTTP 403 Forbidden')).toBe(false);
 expect(youtubeAgeRefusal('not a URL',refused)).toBe(false);
});
it('does not spend a selected age-recovery lookup on any YouTube mirror or videos',async()=>{
 const full=vi.spyOn(api,'fullSong').mockResolvedValue({id:null,source:'none'});
 const excluded='https://music.youtube.com/watch?v=abcdefghijk';
 await resolveQueueSource(song,true,[excluded],true);
 expect(full).toHaveBeenCalledWith(song,true,[excluded],{avoid_youtube:true});
 full.mockRestore();
});
it('never returns an excluded, cached YouTube or wrong-duration upload during a provider-wide age failover',async()=>{
 const calls={yt:0,videos:0,sc:0,band:0};
 const r=await findFullSong(song,{ytm:{search:async()=>{calls.yt++;return [{...song,platform_id:'cached00001'}]}},videos:{search:async()=>{calls.videos++;return [{...song,platform_id:'video000001'}]}},sc:{search:async()=>{calls.sc++;return [{...song,provider:'soundcloud',url:'https://soundcloud.com/artist/short',duration:30}]}},bandcamp:{search:async()=>{calls.band++;return [{...song,provider:'bandcamp',url:'https://ironveil.bandcamp.com/track/what-a-fucking-joke',duration:30}]}}},{exclude:['https://music.youtube.com/watch?v=abcdefghijk'],avoidYouTube:true});
 expect(calls.yt).toBe(0);expect(calls.videos).toBe(0);expect(calls.sc).toBeGreaterThan(0);expect(calls.band).toBeGreaterThan(0);expect(r).toMatchObject({id:null,source:'none'});
});
it('keeps the ordinary cross-provider lookup behavior unchanged',async()=>{
 const calls={yt:0,sc:0};
 const r=await findFullSong(song,{ytm:{search:async()=>{calls.yt++;return []}},sc:{search:async()=>{calls.sc++;return [{...song,provider:'soundcloud',url:'https://soundcloud.com/ironveil/what-a-fucking-joke'}]}}});
 expect(r).toMatchObject({source:'soundcloud'});expect(calls.yt).toBeGreaterThan(0);
});
