import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openConsent } from './DockerYouTube';
import { hubRequest } from './engine/downloads';
import { importYouTubeMusic, type YouTubeCounts } from './engine/youtube-import';
import { playlistId, readYouTubeSelection, takeoutMusic, youtubeRequest,
  type YouTubeLink, type YouTubeList, type YouTubeLibrary } from './engine/youtube-library';
import './youtube-music-import.css';

type Props = { onImported?: () => void };
const notify = () => window.dispatchEvent(new Event('jplay-youtube-settings-saved'));
const musicInfo = () => hubRequest<{library?:string;connected?:boolean;viewer?:boolean}>('info');

export function YouTubeMusicImport({onImported}:Props) {
  const [open,setOpen] = useState(false);
  const shell = window.AirwaveNative;
  if (!shell?.docker && (!shell?.hubAvailable?.() || shell.desktopHub)) return null;
  return <section className="ytm-entry" aria-labelledby="ytm-entry-heading">
    <div><h3 id="ytm-entry-heading">YouTube Music</h3><p>Add data from your listening history, liked music and saved playlists.</p></div>
    <button className="push" type="button" onClick={()=>setOpen(true)} aria-haspopup="dialog">Import from YouTube Music</button>
    {open && createPortal(<MusicDialog onImported={onImported} close={()=>setOpen(false)}/>,document.body)}
  </section>;
}

function MusicDialog({close,onImported}:Props & {close:()=>void}) {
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
  const [url,setUrl]=useState('');
  const [pending,setPending]=useState(false);
  const [reading,setReading]=useState('Checking your library…');
  const [saving,setSaving]=useState(false);
  const [issue,setIssue]=useState('');
  const [hint,setHint]=useState('');
  const [history,setHistory]=useState<ReturnType<typeof takeoutMusic>>();
  const [done,setDone]=useState<YouTubeCounts>();
  const [limit,setLimit]=useState('');
  const [attempt,setAttempt]=useState(0);

  function resetSelection() {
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
      if (!info.connected || !info.library || (docker && info.viewer!==false)) {
        setHint(docker ? 'Sign in as the jPlay library owner to connect Google.' :
          'Link your Android app to your jPlay server to connect Google.');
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
    setIssue(''); setReading('Opening Google…');
    if (docker) popup.current=openConsent();
    try {
      const response=await youtubeRequest<YouTubeLink>(library,'connect');
      if (!dialog.current?.isConnected) return;
      if (docker) {
        const target=new URL(response.url??'');
        if (target.origin!=='https://accounts.google.com' || target.pathname!=='/o/oauth2/v2/auth' ||
            target.username || target.password) throw Error();
        if (!popup.current || popup.current.closed) {
          setIssue('Allow pop-ups for jPlay and try again.'); return;
        }
        popup.current.location.replace(target.href);
      }
      setPending(true);
    } catch {dismissPopup();setIssue('Could not open Google sign-in. Check your connection and try again.')}
    finally {setReading('')}
  }
  async function disconnect() {
    setIssue('');setReading('Disconnecting…');
    try {
      const next=await youtubeRequest<YouTubeLink>(library,'disconnect');
      resetSelection();setLink(next);notify();
    } catch {setIssue('Could not disconnect this account.')}
    finally {setReading('')}
  }
  async function loadMore(id?:string) {
    if (!catalog || !link?.connectionId) return;
    setIssue('');setReading('Reading playlists…');
    try {
      const connectionId=link.connectionId;
      if (id) {
        const list=await youtubeRequest<YouTubeList>(library,'playlist',{connectionId,playlistId:id});
        if (!catalog.playlists.some(x=>x.id===list.id)) setCatalog({...catalog,playlists:[list,...catalog.playlists]});
        setSelected(s=>s.includes(list.id)?s:[...s,list.id]);
        setUrl('');
      } else if (catalog.nextPage) {
        const page=await youtubeRequest<YouTubeLibrary>(library,'library',{connectionId,pageToken:catalog.nextPage});
        const seen=new Set(catalog.playlists.map(list=>list.id));
        setCatalog({...page,playlists:[...catalog.playlists,...page.playlists.filter(list=>!seen.has(list.id))]});
      }
    } catch {setIssue(id?'Could not open that playlist. Check its link and sharing settings.':'Could not load more playlists.')}
    finally {setReading('')}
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
  const busy=!!reading || saving || pending;
  const canSave=!!(likes || saveLikes || choices.length || history?.songs.length);
  async function save() {
    if (busy || !canSave) return;
    const controller=new AbortController();
    active.current=controller;
    setIssue('');setReading('Preparing import…');
    try {
      const {input,capped}=await readYouTubeSelection(library,link?.connectionId??'',choices,likes || saveLikes,
        history?.songs??[],setReading,controller.signal);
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
        <p>Added {done.playlists} playlists and {done.songs} songs to Saved. Applied {done.signals} new likes or listens to your taste profile.</p>
        {limit && <p>{limit}</p>}</div> : <>
        <section>
          <h3>{catalog?.channel || 'Google account'}</h3>
          {hint ? <p>{hint}</p> : link && !link.enabled ? <p>Set up a Google client in Admin → YouTube sign-in to connect an account.</p> :
            link?.enabled && <p>Google grants read-only access. Your sign-in stays on the jPlay server.</p>}
          {pending ? <div className="ytm-row"><span role="status">Finish choosing an account in your browser.</span>
            <button type="button" className="push" onClick={()=>{dismissPopup();setPending(false)}}>Cancel sign-in</button></div> :
            link?.enabled && <div className="ytm-row">
              <button type="button" className="push ytm-google" disabled={busy} onClick={connect}>
                {link.connected ? 'Switch Google account' : 'Continue with Google'}
              </button>
              {link.connected && <button className="ytm-text" type="button" disabled={busy} onClick={disconnect}>Disconnect</button>}
            </div>}
        </section>
        {catalog && !pending && <fieldset disabled={busy}>
          <label><input type="checkbox" checked={saveLikes} disabled={!saveLikes && selected.length>=50}
            onChange={e=>setSaveLikes(e.target.checked)}/>Save liked music as a playlist</label>
          <label><input type="checkbox" checked={likes} onChange={e=>setLikes(e.target.checked)}/>Use liked music for recommendations</label>
          <h3>Save playlists <span>{selected.length+Number(saveLikes)} selected</span></h3>
          {!!catalog.playlists.length && <div className="ytm-lists">
            {catalog.playlists.map(list=><label key={list.id}>
              <input type="checkbox" checked={selected.includes(list.id)} disabled={selected.length+Number(saveLikes)>=50 && !selected.includes(list.id)}
                onChange={e=>setSelected(e.target.checked?[...selected,list.id]:selected.filter(id=>id!==list.id))}/>
              <span>{list.name}</span><small>{list.count} tracks</small>
            </label>)}
            {catalog.nextPage && <button type="button" className="ytm-text" onClick={()=>void loadMore()}>Show more playlists</button>}
          </div>}
          <p>Paste a link for a playlist saved from another channel. jPlay saves a copy of up to 500 songs. Importing again keeps your local edits.</p>
          <div className="ytm-row"><input className="field" type="url" value={url} onChange={e=>setUrl(e.target.value)}
            aria-label="YouTube playlist link" placeholder="YouTube Music playlist link"/>
            <button type="button" className="push" disabled={!playlistId(url)||selected.length+Number(saveLikes)>=50} onClick={()=>void loadMore(playlistId(url))}>Add link</button></div>
        </fieldset>}
        <section>
          <h3>Listening history</h3>
          <p>Google keeps history separate from sign-in. In <a href="https://takeout.google.com/" target={docker?'_blank':'_self'} rel="noreferrer">Google Takeout</a>, export YouTube and YouTube Music history as JSON. Extract and choose watch-history.json.</p>
          {history ? <div className="ytm-row"><strong>{history.songs.length} recent listens selected{history.total>2000?' (latest 2,000)':''}</strong>
            <button type="button" className="ytm-text" disabled={busy} onClick={()=>setHistory(undefined)}>Remove</button></div> :
            <label className="ytm-file">Choose history file<input type="file" accept="application/json,.json" disabled={busy}
              onChange={e=>{const file=e.target.files?.[0]; if (file)void pick(file);e.target.value=''}}/></label>}
          <p>jPlay reads the file on this device. Only imported music activity and playlists can sync with your linked library.</p>
        </section>
        {issue && <p role="alert">{issue}</p>}
        {(hint || issue) && !busy && <button type="button" className="ytm-text" onClick={()=>setAttempt(n=>n+1)}>Refresh account</button>}
      </>}
    </div>
    <footer>{reading && <span role="status">{reading}</span>}
      {!done && <button type="button" className="push" disabled={saving} onClick={close}>Cancel</button>}
      <button type="button" className="push btn--primary" disabled={!done && (!canSave || busy)}
        onClick={()=>done ? close() : void save()}>{done?'Done':'Import selected'}</button>
    </footer>
  </dialog>;
}
