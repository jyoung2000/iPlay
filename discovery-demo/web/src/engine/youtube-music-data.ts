import {sha256} from '@noble/hashes/sha2.js';
import { createPlaylist, findByName, normaliseName, PLAYLIST_NAME_MAX, PLAYLIST_TRACKS_MAX, PlaylistError, type Playlist } from './playlists';
import { cleanTrack, type Dict } from './shape';
import type { FeedbackRow, Store } from './store';
import { makeTrack } from './track';
import type { YouTubeBatch, YouTubeCounts, YouTubeSong } from './youtube-import';

// Build the catalogue entry ourselves. A Takeout file cannot supply an
// arbitrary playback address, feedback kind, score or recording identity.
function songTrack(song:YouTubeSong,spotify=false) {
  if(spotify) {
    if(typeof song?.id!=='string'||!/^[A-Za-z0-9]{22}$/.test(song.id)||
        typeof song.title!=='string'||!song.title.trim()||typeof song.artist!=='string'||!song.artist.trim()) return;
    return makeTrack({provider:'spotify',platformId:song.id,title:song.title.trim().slice(0,240),
      artists:[song.artist.trim().slice(0,180)],url:'https://open.spotify.com/track/'+song.id,
      artwork:typeof song.artwork==='string' && /^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]{16,128}$/.test(song.artwork)?song.artwork:null,
      duration:typeof song.duration==='number' && song.duration>0 && song.duration<=36000?song.duration:null});
  }
  if (typeof song?.id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(song.id)) return;
  const artist = typeof song.artist === 'string' ? song.artist.trim().replace(/ - Topic$/i, '').trim().slice(0,180) : '';
  const title = typeof song.title === 'string' ? song.title.trim().slice(0,240) : '';
  if (!title || !artist || /^(?:private|deleted) video$/i.test(title)) return;
  const duration = typeof song.duration === 'number' && song.duration > 0 && song.duration <= 36000 ? song.duration : null;
  const track = makeTrack({provider:'ytmusic',platformId:song.id,title,artists:[artist],duration,
    url:`https://music.youtube.com/watch?v=${song.id}`,artwork:`https://i.ytimg.com/vi/${song.id}/hqdefault.jpg`});
  if (track.key.length > 512 || !track.key.split('|')[1]) return;
  return track;
}

function availableName(lists: Playlist[], source:string, service:string) {
  const name = normaliseName(source);
  if (!name) throw new PlaylistError('The playlist needs a name.');
  let candidate = name;
  for (let n=1; findByName(lists,candidate); n++) {
    const suffix = ' (' + service + (n === 1 ? '' : ' ' + n) + ')';
    candidate = name.slice(0, PLAYLIST_NAME_MAX - suffix.length).trimEnd() + suffix;
  }
  return candidate;
}

/** Called inside LocalApi's playlist write queue. Imported lists are local
 * copies. A repeat import leaves local renames, removals and additions alone. */
export async function saveYouTubeBatch(store:Store, batch:YouTubeBatch, lists:Playlist[], now:number):Promise<YouTubeCounts> {
  const held = batch?.type==='playlist' ? store.get<Record<string,Dict>>('list_tracks') ?? {} : {};
  const {lists:next,events,...counts}=planYouTubeBatch(batch,lists,held,now,id=>store.hasFeedback(id));
  if(next) await store.putBatch([['playlists',next],['list_tracks',held]]);
  if(events?.length) {
    await store.addSyncedEvents(events);
    await store.flush();
  }
  return counts;
}

// Shared with the Docker scheduler. The caller owns the track map and commits
// playlist rows and new recording metadata together, against one revision.
export function planYouTubeBatch(batch:YouTubeBatch,lists:Playlist[],held:Record<string,Dict>,now:number,
    known:(id:string)=>boolean):YouTubeCounts & {lists?:Playlist[];events?:FeedbackRow[]} {
  const result:YouTubeCounts & {lists?:Playlist[]; events?:FeedbackRow[]} = {playlists:0,songs:0,signals:0};
  if (!Array.isArray(batch?.songs) || batch.songs.length > PLAYLIST_TRACKS_MAX) {
    throw new PlaylistError('Invalid YouTube Music import size.');
  }
  if (batch.type === 'playlist') {
    if (typeof batch.id !== 'string' || !/^[\w-]{1,128}$/.test(batch.id) || typeof batch.name !== 'string') {
      throw new PlaylistError('Invalid YouTube Music playlist.');
    }
    // The shared playhead accepts list IDs up to 96 characters. Derive the
    // same ID on both devices without exposing the original private list ID.
    const spotify = batch.source === 'spotify';
    const id = (spotify ? 'sp-' : 'ytm-') + Array.from(sha256(new TextEncoder().encode(batch.mirror === true ? 'mirror:'+batch.id : batch.id)), n=>n.toString(16).padStart(2,'0')).join('');
    const previous = lists.find(list => list.id === id);
    if (previous && batch.mirror !== true) return result;

    const keys = new Set<string>();
    let updatedArt=false;
    for (const song of batch.songs) {
      const track = songTrack(song,spotify);
      if (!track || keys.has(track.key)) continue;
      keys.add(track.key);
      // A matching recording already saved from a file keeps that source.
      const previousTrack=held[track.key];
      if(!previousTrack)held[track.key]=cleanTrack(track);
      else if(previousTrack.provider===track.provider && !previousTrack.artwork && track.artwork){
        held[track.key]={...previousTrack,artwork:track.artwork};
        updatedArt=true;
      }
    }
    if (!keys.size && (!previous || batch.songs.length)) return result;
    const name = availableName(lists.filter(list=>list.id!==id),batch.name,spotify?'Spotify':'YouTube Music');
    const added = new Map(previous?.entries.map(entry=>[entry.key,entry.added]));
    const entries = [...keys].map(key => ({key,added:added.get(key) ?? now}));
    if (!updatedArt && previous?.name === name && entries.length === previous.entries.length &&
        entries.every((entry,index)=>previous.entries[index]?.key===entry.key)) return result;
    const next = previous ? lists.map(list=>list.id===id ? {...previous,name,entries} : list)
      : createPlaylist(lists,name,now,id);
    if (!previous) next[next.length-1]!.entries = entries;
    result.lists = next;
    return {...result,playlists:1,songs:keys.size};
  }
  if (batch.type !== 'history' && batch.type !== 'likes') throw new PlaylistError('Invalid YouTube Music import.');
  const events = new Map<string,FeedbackRow>();
  const history = batch.type === 'history';
  for (const song of batch.songs) {
    const track = songTrack(song);
    if (!track) continue;
    const stamp = history ? Date.parse(typeof song.time === 'string' ? song.time : '') : now*1000;
    if (!Number.isFinite(stamp) || stamp < 1000 || stamp > (now+300)*1000) continue;
    const id = history ? `imp-yt-play-${song.id}-${stamp}` : `imp-yt-like-${song.id}`;
    if (known(id) || events.has(id)) continue;
    // A Takeout watch row proves neither duration nor completion. An imported
    // like is positive evidence without overriding a local hide or star.
    events.set(id,{event_id:id, key:track.key, artist:track.artists[0]!.toLowerCase(), track:cleanTrack(track),
      kind:history?'qualified':'keep', origin:'import:youtube-music', confidence:history?0.5:0.8,
      ts:Math.floor(stamp/1000), listened:null, duration:null, session:null, medium:null});
  }
  return {...result,signals:events.size,events:[...events.values()]};
}
