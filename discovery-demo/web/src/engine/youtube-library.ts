import { hubRequest } from './downloads';
import type { YouTubeSong, YouTubeImport } from './youtube-import';

export type YouTubeLink = { enabled:boolean; connected:boolean; url?:string; connectionId?:string };
export type YouTubeList = { id:string; name:string; count:number };
export type YouTubeLibrary = { channel:string; handle?:string; playlists:YouTubeList[]; nextPage?:string };
type Songs = { songs:YouTubeSong[]; nextPage?:string };
const hosts = new Set(['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com','youtu.be']);

export function playlistId(text:string):string {
  try {
    const url = new URL(text.trim());
    if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.username || url.password || url.port) return '';
    const id = url.searchParams.get('list') ?? '';
    return /^[A-Za-z0-9_-]{10,128}$/.test(id) ? id : '';
  } catch { return ''; }
}

// Google's Data API has no watch-history endpoint. Only retain recognizable
// music plays from the selected export, never general browsing or searches.
export function takeoutMusic(text:string) {
  const rows:unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!Array.isArray(rows)) throw Error('Expected watch-history.json');
  const found = new Map<string, YouTubeSong>();
  for (const row of rows) {
    if (typeof row?.titleUrl !== 'string' || typeof row.title !== 'string' || typeof row.time !== 'string') continue;
    let url:URL;
    try { url = new URL(row.titleUrl); } catch { continue; }
    if (!hosts.has(url.hostname) || url.protocol !== 'https:' || url.pathname !== '/watch') continue;
    const id = url.searchParams.get('v') ?? '', stamp=Date.parse(row.time);
    const raw = row.subtitles?.[0]?.name;
    if (typeof raw!=='string' || !/^[A-Za-z0-9_-]{11}$/.test(id) || !Number.isFinite(stamp) || stamp<=0 || stamp>Date.now()) continue;
    if (url.hostname !== 'music.youtube.com' && row.header !== 'YouTube Music' && !/ - Topic$/i.test(raw)) continue;
    const artist = raw.replace(/ - Topic$/i,'').trim().slice(0,160);
    const title = row.title.replace(/^Watched\s+/i,'').trim().slice(0,200);
    if (!artist || !title || /^(?:https?:|private video$|deleted video$)/i.test(title)) continue;
    const time = new Date(stamp).toISOString();
    found.set(id + time, {id,title,artist,time});
  }
  const all = [...found.values()].sort((a,b)=>b.time!.localeCompare(a.time!));
  return { songs:all.slice(0,2000), total:all.length };
}

export const youtubeRequest = <T>(library:string,action:string,params:Record<string,string>={}) =>
  hubRequest<T>('youtube',{library,action,...params});

export function musicRequestBudget(signal:AbortSignal,progress:(text:string)=>void) {
  // Leave headroom below the server's 120 metadata requests per minute for
  // the picker and other linked clients. Never delay a small selection.
  let windowStart=Date.now(), pages=0;
  return async function nextPageSlot() {
    signal.throwIfAborted();
    if (pages>=100 && Date.now()-windowStart<60_000) {
      progress('Large import · waiting for the next YouTube request window…');
      await new Promise<void>((resolve,reject)=>{
        const cancel=()=>{clearTimeout(timer);reject(signal.reason)};
        const timer=setTimeout(()=>{
          signal.removeEventListener('abort',cancel);
          resolve();
        },Math.min(60_000,60_000-(Date.now()-windowStart)));
        signal.addEventListener('abort',cancel,{once:true});
      });
    }
    if (pages>=100 || Date.now()-windowStart>=60_000) {pages=0;windowStart=Date.now()}
    pages++;
  }
}

export async function readYouTubeSelection(library:string, connectionId:string, lists:YouTubeList[],
    likes:boolean, history:YouTubeSong[], progress:(text:string)=>void, signal:AbortSignal,
    nextPageSlot=musicRequestBudget(signal,progress), scope:Record<string,string>={}) {
  const input:YouTubeImport = {history, likes:[], playlists:[]};
  const capped:string[]=[];
  async function load(list?:YouTubeList) {
    const label = list?.name ?? 'Liked music';
    const songs:YouTubeSong[]=[];
    let pageToken = '';
    const visited = new Set<string>();
    do {
      signal.throwIfAborted();
      if (visited.has(pageToken) || visited.size >= (list ? 30 : 100)) throw Error('Invalid or excessive pagination');
      visited.add(pageToken);
      await nextPageSlot();
      signal.throwIfAborted();
      progress('Reading ' + label + ' · ' + songs.length + ' songs');
      const page:Songs = await youtubeRequest(library, list ? 'items':'likes',
        {...scope,connectionId,...(list?{playlistId:list.id}:{}),...(pageToken?{pageToken}:{})});
      signal.throwIfAborted();
      songs.push(...page.songs);
      pageToken = page.nextPage ?? '';
    } while (pageToken && songs.length < 500);
    if (songs.length>500 || pageToken) capped.push(label);
    return songs.slice(0,500);
  }
  if (likes) input.likes = await load();
  for (const list of lists) {
    const songs=await load(list);
    if (songs.length) input.playlists.push({id:list.id,name:list.name,songs});
  }
  return { input,capped };
}
