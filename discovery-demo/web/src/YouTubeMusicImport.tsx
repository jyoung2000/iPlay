import { NextPage } from './NextPage';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openConsent } from './DockerYouTube';
import { PLAYLISTS_MAX, PLAYLIST_TRACKS_MAX } from './engine/playlists';
import { getWatch, setWatch, watchStatus, phoneHistory, watchChange } from './engine/youtube-watch';
import { dl, hubRequest } from './engine/downloads';
import { importYouTubeMusic, type YouTubeCounts } from './engine/youtube-import';
import { playlistId, readYouTubeSelection, takeoutMusic, youtubeRequest as requestForLibrary,
  type YouTubeLink, type YouTubeList, type YouTubeLibrary } from './engine/youtube-library';
import './youtube-music-import.css';

type Props = { onImported?: () => void };
const notify = () => window.dispatchEvent(new Event('jplay-youtube-settings-saved'));
const musicInfo = () => hubRequest<{library?:string;connected?:boolean;viewer?:boolean}>('info');

export function YouTubeMusicImport({onImported}:Props) {
  const [open,setOpen] = useState(false);
  const [profile,select]=useState<string>();
  const shell = window.AirwaveNative;
  useEffect(()=>{
    const show=()=>setOpen(true);
    window.addEventListener('jplay-google-connect',show);
    return ()=>window.removeEventListener('jplay-google-connect',show);
  },[]);
  if (!shell?.docker && !shell?.desktopHub && !shell?.hubAvailable?.()) return null;
  return <section className="ytm-entry" aria-labelledby="ytm-entry-heading">
    <div><h3 id="ytm-entry-heading">YouTube Music</h3><p>Import or automatically sync playlists, liked music and listening history.</p></div>
    <button className="push" type="button" onClick={()=>setOpen(true)} aria-haspopup="dialog">Import from YouTube Music</button>
    {open && createPortal(<MusicDialog key={profile??'auto'} profile={profile} select={select} onImported={onImported} close={()=>{setOpen(false);select(undefined)}}/>,document.body)}
  </section>;
}

type ServerWatch = {profiles?:{id:string;label:string}[];profile?:string;watching:boolean;managed?:boolean;count?:number;likedCount?:number;likes?:boolean;checked?:number;retrying?:boolean};

function MusicDialog({close,onImported,profile,select}:Props & {close:()=>void;profile?:string;select:(id:string)=>void}) {
  const scope:Record<string,string>=profile===undefined?{}:profile?{accountId:profile}:{personal:'yes'};
  const youtubeRequest=<T,>(library:string,action:string,params:Record<string,string>={})=>
    requestForLibrary<T>(library,action,{...scope,...params});
  const dialog = useRef<HTMLDialogElement>(null);
  const popup = useRef<Window|null>(null);
  const active = useRef<AbortController|null>(null);
  const docker = !!window.AirwaveNative?.docker;
  const [library,setLibrary]=useState('');
  const [link,setLink]=useState<YouTubeLink>();
  const [catalog,setCatalog]=useState<YouTubeLibrary>();
  const [selected,setSelected]=useState<string[]>([]);
  const [saveLikes,setSaveLikes]=useState(false);
  const [likes,setLikes]=useState(false);
  const [filter,setFilter]=useState('');
  const [blocked,setBlocked]=useState('');
  const [url,setUrl]=useState('');
  const [pending,setPending]=useState(false);
  const [reading,setReading]=useState('Checking your library…');
  const [saving,setSaving]=useState(false);
  const [issue,setIssue]=useState('');
  const [hint,setHint]=useState('');
  const [history,setHistory]=useState<ReturnType<typeof takeoutMusic>>();
  const [done,setDone]=useState<YouTubeCounts>();
  const [limit,setLimit]=useState('');
  const [watch,setWatching]=useState(getWatch);
  const [server,setServer]=useState<ServerWatch>();
  const [checking,setChecking]=useState(true);
  const [syncNote,setSyncNote]=useState('');
  const [phone,setPhone]=useState<{enabled:boolean;granted:boolean}>();
  useEffect(()=>{
    if (!library) return;
    try { setSyncNote(localStorage.getItem('jplay.ytm.status.'+library)??'') } catch { /* Optional */ }
    const status=(event:Event)=>{
      const detail=(event as CustomEvent).detail;
      if(detail.library===library) setSyncNote(detail.message);
    };
    const check=()=>{
      if(phoneHistory()) void dl.musicListens(library,'status').then(setPhone,()=>setPhone(undefined));
    };
    check();
    window.addEventListener('focus',check);
    window.addEventListener(watchStatus,status);
    return ()=>{ window.removeEventListener('focus',check); window.removeEventListener(watchStatus,status) };
  },[library]);
  useEffect(()=>{
    if(!library) return;
    let live=true;
    setChecking(true);
    const check=()=>youtubeRequest<ServerWatch>(library,'watch-status')
      .then(value=>{if(live && typeof value.watching==='boolean')setServer(value)},
        ()=>{ /* A network error cannot designate a second owner. */ })
      .finally(()=>{if(live)setChecking(false)});
    void check();
    const timer=window.setInterval(()=>{if(live && !document.hidden)void check()},30000);
    return ()=>{live=false;clearInterval(timer)};
  },[library,link?.connectionId]);
  async function configure(action:'watch-start'|'watch-stop'|'watch-now',selection?:ReturnType<typeof getWatch>) {
    setIssue(''); setSaving(true);
    try {
      const result=await hubRequest<ServerWatch>('youtube',{action,library,...scope,...(selection??{})});
      if(typeof result.watching!=='boolean') throw Error();
      setServer(result);
      if(watch?.library===library) { setWatch();setWatching(undefined) }
    } catch { setIssue('Could not update Docker sync. Check the server and Google connection.') }
    finally {setSaving(false)}
  }
  async function listen(enable:boolean) {
    try {
      if(enable) localStorage.setItem('jplay.ytm.phone',library);
      const state=await dl.musicListens(library,enable?'enable':'disable');
      if(!enable && !state.sources?.length) localStorage.removeItem('jplay.ytm.phone');
      setPhone(state);
      window.dispatchEvent(new Event(watchChange));
    } catch { setIssue('Enable automatic jPlay account sync and check Android notification access.') }
  }
  const [attempt,setAttempt]=useState(0);

  function resetSelection() {
    setFilter(''); setBlocked(''); setHistory(undefined);
    setSelected([]); setCatalog(undefined); setLikes(false); setSaveLikes(false); setUrl('');
  }
  function dismissPopup() {
    popup.current?.close();
    popup.current=null;
  }
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>{ active.current?.abort(); dismissPopup(); node.close(); };
  },[]);
  useEffect(()=>{
    let live=true;
    setHint(''); setIssue(''); setReading('Checking your library…');
    resetSelection(); setLink(undefined);
    void (async()=>{
      const info=await musicInfo();
      if (!live) return;
      if (!info.connected || !info.library || (docker && typeof info.viewer!=='boolean')) {
        setHint(docker ? 'Sign in to a personal jPlay library to choose a Google account.' :
          'Sign in to your jPlay server under My Algorithm → Profile to connect Google.');
        return;
      }
      setLibrary(info.library);
      if (docker && !window.isSecureContext) {
        setHint('Open jPlay over HTTPS to connect Google.');
        return;
      }
      const status=await youtubeRequest<YouTubeLink>(info.library,'status');
      if (live) setLink(status);
    })().catch(()=>{if(live)setHint('Google sign-in needs a personal jPlay account and an updated server. You can still use a history file.')})
      .finally(()=>{if(live)setReading('')});
    return ()=>{live=false};
  },[attempt,docker]);
  useEffect(()=>{
    if (!link?.connected || !link.connectionId || pending) return;
    let live=true;
    setReading('Reading your playlists…');
    void youtubeRequest<YouTubeLibrary>(library,'library',{connectionId:link.connectionId})
      .then(page=>{if(live)setCatalog(page)},()=>{if(live)setIssue('Could not read this YouTube library. Retry or choose another account.')})
      .finally(()=>{if(live)setReading('')});
    return ()=>{live=false};
  },[library,link,pending]);
  useEffect(()=>{
    if (!pending) return;
    let live=true,busy=false;
    async function check() {
      if (busy) return;
      busy=true;
      try {
        const next=await youtubeRequest<YouTubeLink>(library,'status');
        if (!live || !next.connected || !next.connectionId || next.connectionId===link?.connectionId) return;
        resetSelection(); setLink(next); setPending(false); dismissPopup(); notify();
      } catch { /* Transient failures must not authorize an import. */ }
      finally {busy=false}
    }
    const poll=window.setInterval(check,3000);
    const expiry=window.setTimeout(()=>{
      dismissPopup(); setPending(false); setIssue('Sign-in expired. Choose your Google account again.');
    },600000);
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',check);
    return ()=>{
      live=false; clearInterval(poll); clearTimeout(expiry);
      window.removeEventListener('focus',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[pending,library,link]);

  async function connect() {
    setIssue(''); setBlocked(''); setReading('Opening Google…');
    if (docker) popup.current=openConsent();
    try {
      const response=await youtubeRequest<YouTubeLink>(library,'connect');
      if (!dialog.current?.isConnected) return;
      if (docker) {
        const target=new URL(response.url??'');
        if (target.origin!=='https://accounts.google.com' || target.pathname!=='/o/oauth2/v2/auth' ||
            target.username || target.password) throw Error();
        if (!popup.current || popup.current.closed) {
          setBlocked(target.href);
        } else popup.current.location.replace(target.href);
      }
      setPending(true);
    } catch {dismissPopup();setIssue('Could not open Google sign-in. Check your connection and try again.')}
    finally {setReading('')}
  }
  async function disconnect() {
    setIssue('');setReading('Disconnecting…');
    try {
      const next=await youtubeRequest<YouTubeLink>(library,'disconnect');
      if(watch?.library===library) { setWatch(); setWatching(undefined) }
      resetSelection();setLink(next);notify();
    } catch {setIssue('Could not disconnect this account.')}
    finally {setReading('')}
  }
  async function loadMore(id?:string, selectAll=false) {
    if (!catalog || !link?.connectionId) return;
    const controller=new AbortController();
    active.current=controller;
    setIssue('');setReading('Reading playlists…');
    try {
      const connectionId=link.connectionId;
      if (id) {
        const list=await youtubeRequest<YouTubeList>(library,'playlist',{connectionId,playlistId:id});
        controller.signal.throwIfAborted();
        if (!catalog.playlists.some(x=>x.id===list.id)) setCatalog({...catalog,playlists:[list,...catalog.playlists]});
        setSelected(s=>s.includes(list.id)?s:[...s,list.id]);
        setUrl('');
        setFilter('');
        return;
      }
      const lists=new Map(catalog.playlists.map(list=>[list.id,list]));
      const visited=new Set<string>();
      let pageToken=catalog.nextPage;
      // Stop when a full selection is possible. Larger libraries can still be
      // browsed manually, without exhausting the user's Google API quota.
      const eligible=()=>[...lists.values()].filter(list=>list.count<=PLAYLIST_TRACKS_MAX);
      while (pageToken && (!selectAll || eligible().length<PLAYLISTS_MAX-1)) {
        if (visited.has(pageToken) || visited.size>=30) throw Error('Repeated playlist page');
        visited.add(pageToken);
        const page=await youtubeRequest<YouTubeLibrary>(library,'library',{connectionId,pageToken});
        controller.signal.throwIfAborted();
        for (const list of page.playlists) lists.set(list.id,list);
        pageToken=page.nextPage;
        if (!selectAll) break;
      }
      setCatalog({...catalog,playlists:[...lists.values()],nextPage:pageToken});
      if (selectAll) {
        setFilter(''); setLikes(true); setSaveLikes(true);
        setSelected(eligible().slice(0,PLAYLISTS_MAX-1).map(list=>list.id));
      }
    } catch {
      if (!controller.signal.aborted) setIssue(id?'Could not open that playlist. Check its link and sharing settings.':'Could not load more playlists.');
    } finally {active.current=null;setReading('')}
  }
  async function pick(file:File) {
    setIssue('');setHistory(undefined);
    if (file.size>50000000) { setIssue('Choose a watch-history.json file under 50 MB.');return; }
    setReading('Reading history on this device…');
    try {
      const parsed=takeoutMusic(await file.text());
      if (!parsed.total) setIssue('No YouTube Music listens found. Choose watch-history.json from Google Takeout.');
      else setHistory(parsed);
    } catch {setIssue('Choose the extracted watch-history.json file from Google Takeout.')}
    finally {setReading('')}
  }
  const choices=catalog?.playlists.filter(list=>selected.includes(list.id))??[];
  const visible=catalog?.playlists.filter(list=>list.name.toLowerCase().includes(filter.trim().toLowerCase()))??[];
  const listCount=choices.length+Number(saveLikes);
  const cappedCatalog=!!catalog && catalog.playlists.length>=PLAYLISTS_MAX;
  const busy=!!reading || saving || pending;
  const canSave=!!(likes || saveLikes || choices.length || history?.songs.length);
  async function save() {
    if (busy || !canSave) return;
    const controller=new AbortController();
    active.current=controller;
    setIssue('');setReading('Preparing import…');
    try {
      const {input,capped}=await readYouTubeSelection(library,link?.connectionId??'',choices,likes || saveLikes,
        history?.songs??[],setReading,controller.signal,undefined,scope);
      if (choices.length || likes || saveLikes) {
        const status=await youtubeRequest<YouTubeLink>(library,'status');
        if (!status.connected || status.connectionId!==link?.connectionId || (await musicInfo()).library!==library)
          throw Error('Account changed');
      }
      controller.signal.throwIfAborted();
      const importedLists=input.playlists.length;
      if (saveLikes && input.likes.length && !input.playlists.some(p=>p.id==='LL')) {
        input.playlists.push({id:'LL',name:'Liked Music',songs:input.likes});
      }
      if (!likes) input.likes=[];
      if (!input.likes.length && !input.history.length && !input.playlists.length) {
        setIssue('No available songs found in this selection. Try a different playlist or history file.');return;
      }
      setSaving(true); setReading('Saving to jPlay…');
      const counts=await importYouTubeMusic(input);
      setDone(counts);onImported?.();
      if (counts.playlists || counts.signals) window.dispatchEvent(new Event('jplay-settings-saved'));
      const notes=[];
      if (capped.length) notes.push('Imported up to 500 songs per selection.');
      if (choices.length>importedLists) notes.push('Skipped empty or unavailable playlists.');
      setLimit(notes.join(' '));
    } catch {
      if (!controller.signal.aborted) setIssue('Import stopped. Check your account, connection and free playlist slots. Retrying skips existing imports.');
    } finally {active.current=null;setSaving(false);setReading('')}
  }

  return <dialog ref={dialog} className="ytm-dialog" aria-labelledby="ytm-heading"
    onCancel={e=>{e.preventDefault();if(!saving)close()}}>
    <header><div className="ytm-badge" aria-hidden="true"><svg viewBox="0 0 32 32" width="30" height="30">
      <circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth="1.5"/>
      <path fill="currentColor" d="M13 10.5 22 16 13 21.5Z"/></svg></div>
      <h2 id="ytm-heading">Import from YouTube Music</h2>
      <button type="button" disabled={saving} onClick={close} aria-label="Close import">×</button></header>
    <div className="ytm-body">
      {done ? <div role="status"><h3>{done.playlists || done.signals ? 'Import complete' : 'Nothing new to import'}</h3>
        <p>Added {done.playlists} playlists and {done.songs} songs to My Music. Applied {done.signals} new likes or listens to your taste profile.</p>
        {limit && <p>{limit}</p>}</div> : <>
        <section className={catalog && !pending?'ytm-connected':undefined}>
          <h3>{catalog?.channel || 'Google account'}</h3>
          {server?.profiles&&<>
            <p>Add a Google account in Settings → Sources → YouTube accounts. Choose each account here and start its own watch. Other accounts keep syncing.</p>
            {!!server.profiles.length&&<div className="ytm-row" role="group" aria-label="YouTube accounts">
              {[{id:'',label:'Personal connection'},...server.profiles].map(a=>
                <button type="button" className="push" key={a.id} disabled={busy||pending||a.id===server.profile}
                  aria-pressed={a.id===server.profile} onClick={()=>select(a.id)}>{a.label}</button>)}
            </div>}
          </>}
          {hint ? <p>{hint}</p> : link && !link.enabled ? <p>Ask your administrator to set up Google sign-in once in Admin → YouTube sign-in.</p> :
            link?.enabled && <p>{link.connected ? 'Read-only access to Google. Imports sync to your jPlay library.' :
              'Your administrator has set up Google sign-in. Choose your own account to give jPlay read-only access.'}</p>}
          {pending ? <div className="ytm-row"><span role="status">{blocked ? 'Your browser blocked the sign-in window.' : 'Finish choosing an account in your browser.'}</span>
            {blocked && <button type="button" className="push" onClick={()=>{
              popup.current=window.open(blocked,'_blank','noopener,noreferrer');
              setBlocked('');
            }}>Open Google in a new tab</button>}
            <button type="button" className="push" onClick={()=>{dismissPopup();setPending(false)}}>Cancel sign-in</button></div> :
            link?.enabled && <div className="ytm-row">
              <button type="button" className={link.connected ? 'push ytm-google' : 'push push--default ytm-google'} disabled={busy} onClick={connect}>
                {link.connected ? 'Switch Google account' : 'Continue with Google'}
              </button>
              {link.connected && <button className="ytm-text" type="button" disabled={busy} onClick={disconnect}>Disconnect</button>}
            </div>}
        </section>
        {catalog && !pending && <fieldset disabled={busy}>
          {catalog.handle && <p>YouTube channel <strong>{catalog.handle}</strong></p>}
          {!catalog.playlists.length && !catalog.nextPage && <p role="status">Google returned no owned playlists for this channel. Compare the handle with YouTube Music. Use Switch Google account to choose another channel, or add a saved playlist by link.</p>}
          <div className="ytm-row ytm-choice">
            <h3>Choose what to import</h3>
            <button className="push" type="button" onClick={()=>void loadMore(undefined,true)}>Select all available</button>
            {(listCount>0 || likes) && <button className="ytm-text" type="button" onClick={()=>{
              setSelected([]);setLikes(false);setSaveLikes(false);
            }}>Clear selection</button>}
          </div>
          <label><input type="checkbox" checked={saveLikes} disabled={!saveLikes && selected.length>=PLAYLISTS_MAX}
            onChange={e=>setSaveLikes(e.target.checked)}/>Save liked music as a playlist</label>
          <label><input type="checkbox" checked={likes} onChange={e=>setLikes(e.target.checked)}/>Use liked music for recommendations</label>
          <h3>Playlists <span aria-live="polite">{listCount} selected{saveLikes?' including liked music':''}</span></h3>
          {(cappedCatalog||catalog.nextPage||catalog.playlists.some(p=>p.count>PLAYLIST_TRACKS_MAX)) && <p>Select all includes Liked Music and up to {PLAYLISTS_MAX-1} playlists with {PLAYLIST_TRACKS_MAX} tracks or fewer. Uncheck any to swap them.</p>}
          {catalog.playlists.length>5 && <input type="search" className="field ytm-filter" aria-label="Filter loaded playlists"
            placeholder="Filter loaded playlists" value={filter} onChange={e=>setFilter(e.target.value)}/>}
          {!!catalog.playlists.length && <div className="ytm-lists">
            {!visible.length && <p>No matching playlists.</p>}
            {visible.map(list=><label key={list.id}>
              <input type="checkbox" checked={selected.includes(list.id)} disabled={listCount>=PLAYLISTS_MAX && !selected.includes(list.id)}
                onChange={e=>setSelected(e.target.checked?[...selected,list.id]:selected.filter(id=>id!==list.id))}/>
              <span>{list.name}</span><small>{list.count} {list.count===1?'track':'tracks'}</small>
            </label>)}
          </div>}
          {catalog.nextPage && <NextPage cursor={catalog.nextPage} disabled={busy} load={()=>void loadMore()}>Show more playlists</NextPage>}
          <p>jPlay copies up to {PLAYLIST_TRACKS_MAX} songs per playlist and keeps your local edits.</p>
          <details><summary>Add a playlist from another channel</summary>
          <div className="ytm-row"><input className="field" type="url" value={url} onChange={e=>setUrl(e.target.value)}
            aria-label="YouTube playlist link" placeholder="YouTube Music playlist link"/>
            <button type="button" className="push" disabled={!playlistId(url)||listCount>=PLAYLISTS_MAX} onClick={()=>void loadMore(playlistId(url))}>Add link</button></div>
          </details>
        </fieldset>}
        {library && !pending && <section className="ytm-watch" aria-label="Automatic sync">
          <h3>Automatic sync</h3>
          {server?.managed && <p>Docker is syncing this library. Use the managing device or sign in as the owner to change it.</p>}
          {server?.watching && !server.managed && <>
            <p aria-live="polite">Docker watches {server.count} playlists{server.likes?' and liked music':''}.
              {' '}{server.retrying?'Retrying automatically.':server.checked?'Last checked '+new Date(server.checked).toLocaleString():'First check queued.'}</p>
            {server.likes && server.likedCount!==undefined && <p role="status">{server.likedCount
              ? server.likedCount+' liked songs found on the last check.'
              : 'Google returned no liked music. Check the selected YouTube channel before syncing again.'}</p>}
            <div className="ytm-row">
              <button type="button" className="push" disabled={busy || server.retrying} onClick={()=>void configure('watch-now')}>Sync now</button>
              <button type="button" className="ytm-text" disabled={busy} onClick={()=>void configure('watch-stop')}>Stop Docker sync</button>
            </div>
          </>}
          {watch?.library===library && !server?.watching && <>
            {server && <button type="button" className="push" disabled={busy || watch.connectionId!==link?.connectionId}
              onClick={()=>void configure('watch-start',watch)}>Move sync to Docker</button>}
            <p aria-live="polite">{watch.ids.length} linked playlists{watch.likes || watch.saveLikes?' and liked music':''}.
              {' '}{watch.connectionId===link?.connectionId ? syncNote || 'Waiting for Docker to confirm sync.' : 'Reconnect or choose playlists for this Google account.'}</p>
            <div className="ytm-row">
              <button type="button" className="push" disabled={busy || watch.connectionId!==link?.connectionId}
                onClick={()=>setWatch(watch)}>Sync now</button>
              <button type="button" className="ytm-text" onClick={()=>{setWatch();setWatching(undefined);setSyncNote('')}}>Stop playlist sync</button>
            </div>
          </>}
          {catalog && link?.connectionId && !server?.managed && <>
            <p>{server?'Docker checks every 5 minutes, even when jPlay is closed. Linked devices share this account’s selection.':'Update or reconnect Docker to enable automatic sync.'} Large selections take longer. Sync supports playlists up to 500 songs and your latest 500 music likes. Changes replace linked copies, including local edits to those copies. Manual imports stay separate.</p>
            <button type="button" className="push" disabled={checking || busy || !(choices.length || likes || saveLikes)}
              onClick={()=>{
                const value={library,connectionId:link.connectionId!,ids:choices.map(list=>list.id),likes,saveLikes};
                if (server) { void configure('watch-start',value);return }
                // Persist only an adoption request while Docker is unreachable.
                try {setWatch(value);setWatching(value);setSyncNote('Waiting for Docker to confirm sync.')}
                catch {setIssue('Could not save sync settings.')}
              }}>{server?.watching || watch?.library===library?'Replace watched selection':'Watch selected music'}</button>
          </>}
          {phoneHistory() && <>
            <h3>Listening history on this phone</h3>
            <p>Android requires notification access. jPlay reads only the YouTube Music media session and records title and artist after 30 seconds. Plays from any YouTube Music account on this phone go to this jPlay library, even in the background. The phone sends plays to Docker in the background and retries when offline.</p>
            {phone?.enabled && <p>{phone.granted?'Listening for YouTube Music plays.':'Waiting for Android notification access.'}</p>}
            <div className="ytm-row">
              {(!phone?.enabled || !phone.granted) && <button className="push" type="button" onClick={()=>void listen(true)}>Enable listening history</button>}
              {phone?.enabled && <button className="ytm-text" type="button" onClick={()=>void listen(false)}>Stop listening and clear pending plays</button>}
            </div>
          </>}
        </section>}
        <details className="ytm-history" open={!!hint || !!history || link?.enabled===false}>
          <summary>Listening history from Google Takeout <small>Optional</small></summary>
          <p>Google sign-in excludes watch history. In <a href="https://takeout.google.com/" target={docker?'_blank':'_self'} rel="noreferrer">Google Takeout</a>, export YouTube and YouTube Music history as JSON. Extract and choose watch-history.json.</p>
          {history ? <div className="ytm-row"><strong>{history.songs.length} recent listens selected{history.total>2000?' (latest 2,000)':''}</strong>
            <button type="button" className="ytm-text" disabled={busy} onClick={()=>setHistory(undefined)}>Remove</button></div> :
            <label className="ytm-file">Choose history file<input type="file" accept="application/json,.json" disabled={busy}
              onChange={e=>{const file=e.target.files?.[0]; if (file)void pick(file);e.target.value=''}}/></label>}
          <p>jPlay reads the file on this device. Only imported music activity and playlists can sync with your linked library.</p>
        </details>
        {hint && !busy && <button type="button" className="ytm-text" onClick={()=>setAttempt(n=>n+1)}>Refresh account</button>}
      </>}
    </div>
    <footer>{issue && <p role="alert">{issue} {!busy && !hint && <button type="button" className="ytm-text" onClick={()=>setAttempt(n=>n+1)}>Refresh account</button>}</p>}
      {!done && !busy && canSave && <span>{[listCount>0 && listCount+(listCount===1?' playlist':' playlists'),likes && 'likes',history && history.songs.length+' listens'].filter(Boolean).join(' · ')}</span>}
      {reading && <span role="status">{reading}</span>}
      {!done && <button type="button" className="push" disabled={saving} onClick={close}>Cancel</button>}
      <button type="button" className="push push--default" disabled={!done && (!canSave || busy)}
        onClick={()=>done ? close() : void save()}>{done?'Done':'Import selected'}</button>
    </footer>
  </dialog>;
}
