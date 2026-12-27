import { useEffect, useRef, useState } from 'react';
import { api, type PlaylistSummary, type Track } from './api';
import { hubRequest } from './engine/downloads';
import { artistOf } from './util';
import { useShareLibrary } from './HubSettings';
import './playlist-link.css';

type Published = {list:string; name:string};
type LinkInfo = {token?:string; origin?:string; count?:number; others?:Published[]};
type Song = Pick<Track, 'title'|'artist'|'provider'|'platform_id'>;
function address(data:LinkInfo) {
  if(!data.token) return '';
  const host = window.AirwaveNative?.docker ? location.origin : data.origin;
  if (!host || !/^(https?:)\/\//.test(host)) throw Error('Connect to a jPlay server first.');
  return new URL('/#playlist='+data.token,host).href;
}

export function PlaylistLink({list,name,tracks}:{list:string;name:string;tracks:Track[]}) {
  const library=useShareLibrary();
  return library ? <Publish key={library} {...{list,name,tracks,library}}/> : null;
}

function Publish({list,name,tracks,library}:{list:string;name:string;tracks:Track[];library:string}) {
  const [url,setUrl]=useState('');
  const [others,setOthers]=useState<Published[]>([]);
  const [note,setNote]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const publicSongs=open ? tracks.filter(t=>String(t.provider)!=='imported' && t.provider!=='radio' && t.platform_id) : [];
  async function change(action:'status'|'publish'|'revoke',target=list) {
    setBusy(true);
    setNote('');
    try {
      const data=await hubRequest<LinkInfo>('playlist-link',{library,list:target,action,...(action==='publish'?{
        name,tracks:publicSongs.slice(0,500).map(t=>({provider:t.provider,platform_id:t.platform_id,title:t.title,artist:artistOf(t)}))
      }:{})});
      if(target===list)setUrl(address(data));
      if(data.others)setOthers(data.others);
      if(action==='revoke')setOthers(before=>before.filter(entry=>entry.list!==target));
      if(action==='publish')setNote('Published '+data.count+' of '+tracks.length+' songs.');
      if(action==='revoke')setNote('Link removed.');
    } catch { setNote('Could not update the link. Check your connection and server version.'); }
    finally {setBusy(false)}
  }
  return <>
    <button type="button" className="iconbtn" aria-label="Share playlist" title="Share playlist" aria-haspopup="dialog" onClick={()=>{
      setOpen(true);
      dialog.current?.showModal();
      void change('status');
    }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M9 15l6-6M11 6l2.5-2.5a5 5 0 017 7L18 13M13 18l-2.5 2.5a5 5 0 01-7-7L6 11"/>
      </svg>
    </button>
    <dialog ref={dialog} onClose={()=>setOpen(false)} className="playlist-link playlist-share" aria-label="Share playlist">
      <header><strong>{name}</strong>
        <button type="button" className="iconbtn" aria-label="Close sharing" onClick={()=>dialog.current?.close()}>
          <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13"/></svg>
        </button>
      </header>
      <p>Anyone with the link can see and save a copy. Only public song titles, artists and catalogue IDs are included. Local files stay private.</p>
      {!!url&&<>
        <input className="field" aria-label="Playlist link" readOnly value={url} onFocus={e=>e.target.select()}/>
        <button type="button" className="push" disabled={busy} onClick={async()=>{
          try{await navigator.clipboard.writeText(url);setNote('Link copied.')}catch{setNote('Select the link above to copy it.')}
        }}>Copy link</button>
        {typeof navigator.share==='function'&&<button type="button" className="push" onClick={()=>void navigator.share({title:name,url}).catch(()=>{})}>Share…</button>}
      </>}
      {publicSongs.length>0 ? <button type="button" className="push push--default" disabled={busy} onClick={()=>void change('publish')}>
        {url?'Update shared copy':'Create public link'}
      </button> : <p>Add a catalogue song to share this playlist.</p>}
      {url&&<button type="button" className="linkbtn" disabled={busy} onClick={()=>void change('revoke')}>Remove link</button>}
      {others.length>0&&<details>
        <summary>Other shared playlists ({others.length})</summary>
        {others.map(entry=><div key={entry.list}>{entry.name}{' '}
          <button type="button" className="linkbtn" disabled={busy} aria-label={'Remove link for '+entry.name}
            onClick={()=>void change('revoke',entry.list)}>Remove link</button>
        </div>)}
      </details>}
      <p role="status">{busy?'Working…':note}</p>
    </dialog>
  </>;
}

export function SharedPlaylist({onPlay,onSave}:{onPlay?: (tracks:Track[])=>void;onSave:(lists:PlaylistSummary[],id:string)=>void}) {
  const readToken=()=>window.AirwaveNative?.docker ? location.hash.match(/^#playlist=([\w-]{32})$/)?.[1] : '';
  const [token,setToken]=useState(readToken);
  useEffect(()=>{
    const changed=()=>setToken(readToken());
    window.addEventListener('hashchange',changed);
    return ()=>window.removeEventListener('hashchange',changed);
  },[]);
  const [copy,setCopy]=useState<{name:string;tracks:Track[]}>();
  const [note,setNote]=useState('Opening playlist…');
  const [saving,setSaving]=useState(false);

  useEffect(()=>{
    if(!token)return;
    let live=true;
    setCopy(undefined);
    setNote('Opening playlist…');
    void hubRequest<{name:string;tracks:Song[]}>('playlist-link',{action:'open',token}).then(data=>{
      if(!live)return;
      const tracks=data.tracks.map(t=>{
        const key=t.provider+':'+t.platform_id;
        const url=t.provider==='ytmusic'||t.provider==='youtube'?'https://music.youtube.com/watch?v='+t.platform_id:undefined;
        return {...t,key,id:key,url,artists:t.artist?[t.artist]:[]};
      });
      setCopy({name:data.name,tracks});
      setNote('');
    }).catch(()=>{if(live)setNote('This playlist is unavailable. The owner may have removed the link.')});
    return ()=>{live=false};
  },[token]);
  if(!token)return null;
  const close=()=>{history.replaceState(null,'',location.pathname+location.search);setToken('')};
  return <section className="playlist-link" aria-label="Shared playlist">
    <strong>{copy?.name ?? 'Shared playlist'}</strong>
    {copy&&<>
      <ol>{copy.tracks.map((t,i)=><li key={i}>{t.title} · {t.artist}</li>)}</ol>
      {onPlay&&<button type="button" className="push" onClick={()=>onPlay(copy.tracks)}>Play playlist</button>}
      <button type="button" className="push push--default" disabled={saving} onClick={async()=>{
        setSaving(true);
        try{
          const {lists}=await api.playlistEdit('create',copy);
          onSave(lists,lists[lists.length-1]!.id);
          close();
        } catch(e){setNote(e instanceof Error?e.message:'Could not save the playlist.')}
        finally{setSaving(false)}
      }}>Save a copy</button>
    </>}
    <button type="button" className="linkbtn" disabled={saving} onClick={close}>Close</button>
    <p role="status">{note}</p>
  </section>;
}
