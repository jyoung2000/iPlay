import { api } from '../api';
import { IMPORT_CAP } from './import';
import { PLAYLISTS_MAX, PLAYLIST_TRACKS_MAX } from './playlists';

export type YouTubeSong = {id:string; title:string; artist:string; duration?:number; time?:string; artwork?:string};
export type YouTubeImport = {
  history: YouTubeSong[];
  likes: YouTubeSong[];
  playlists: {id:string; name:string; songs:YouTubeSong[]}[];
};
export type YouTubeBatch =
  | {type:'history'|'likes'; songs:YouTubeSong[]}
  | ({type:'playlist'; source?:'spotify'; mirror?:boolean} & YouTubeImport['playlists'][number]);
export type YouTubeCounts = {playlists:number; songs:number; signals:number};

/** Only metadata crosses the Android service bridge. Each message holds at
 * most one saved list. A failed exchange can be retried without duplicating
 * earlier lists or turning a second import into more listening evidence. */
export async function importYouTubeMusic(input: YouTubeImport): Promise<YouTubeCounts> {
  if (input.playlists.length > PLAYLISTS_MAX || input.playlists.some(p => p.songs.length > PLAYLIST_TRACKS_MAX)) {
    throw new Error(`Choose up to ${PLAYLISTS_MAX} playlists of up to ${PLAYLIST_TRACKS_MAX} songs each.`);
  }
  if (input.history.length > IMPORT_CAP || input.likes.length > PLAYLIST_TRACKS_MAX) {
    throw new Error(`Choose up to ${IMPORT_CAP} listens and ${PLAYLIST_TRACKS_MAX} likes.`);
  }
  const total = {playlists:0, songs:0, signals:0};
  const send = async (batch:YouTubeBatch) => {
    const saved = await api.importYouTubeBatch(batch);
    total.playlists += saved.playlists;
    total.songs += saved.songs;
    total.signals += saved.signals;
  };
  for (const {id,name,songs} of input.playlists) {
    if (songs.length) await send({type:'playlist',id,name,songs});
  }
  for (const type of ['history','likes'] as const) {
    for (let i=0; i<input[type].length; i+=PLAYLIST_TRACKS_MAX) {
      await send({type, songs:input[type].slice(i,i+PLAYLIST_TRACKS_MAX)});
    }
  }
  return total;
}
