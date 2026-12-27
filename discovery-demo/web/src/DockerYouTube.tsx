import { useCallback, useEffect, useRef, useState } from 'react';
import { hubRequest } from './engine/downloads';
import { YouTubeCatalogAccounts } from './YouTubeCatalogAccounts';

type Credentials = {apiKey?: string; clientId?: string; clientSecret?: string; publicCatalog?: boolean};
type Configuration = {key: boolean; oauth: boolean; publicCatalog: boolean; catalogConnected?: boolean};
type Connection = {enabled: boolean; connected: boolean; url?: string};

const configure = (settings: Credentials = {}) =>
  hubRequest<Configuration>('admin', {action:'youtube', ...settings});
const changed = 'jplay-youtube-settings-saved';
const redirect = () => location.origin + '/hub/youtube/return';
const connect = (server: boolean, action: 'status' | 'connect' | 'disconnect') => server
  ? hubRequest<Connection>('admin', {action:'youtube-signin',operation:action})
  : hubRequest<Connection>('youtube', {action});
const flags = (result: Configuration) => ({key:!!result.key,oauth:!!result.oauth,
  publicCatalog:!!result.publicCatalog,catalogConnected:!!result.catalogConnected});

function CredentialForm() {
  const [config, setConfig] = useState<Configuration>();
  const [share, setShare] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void configure().then(result => {
      if (live) {
        setConfig(flags(result));
        setShare(!!result.publicCatalog);
      }
    }, () => {
      if (live) setError('Could not check YouTube credentials. Reopen this section to retry.');
    });
    return () => { live = false };
  }, []);

  async function save(settings: Credentials) {
    setError('');
    setBusy(true);
    try {
      const result = await configure(settings);
      setConfig(flags(result));
      setShare(!!result.publicCatalog);
      window.dispatchEvent(new Event(changed));
    } catch {
      setError('Could not update YouTube credentials. Check the values and try again.');
    } finally {
      setBusy(false);
    }
  }
  const updateConnection = useCallback((connected: boolean, shared?: boolean) => {
    const publicCatalog = typeof shared === 'boolean' ? shared : connected;
    setConfig(value => value && {...value,catalogConnected:connected,publicCatalog});
    setShare(publicCatalog);
    window.dispatchEvent(new Event(changed));
  }, []);
  async function importClient(file: File) {
    if (file.size > 32768) return setError('Choose the small JSON file from your Google web client.');
    setError('');
    setBusy(true);
    try {
      const web = JSON.parse(await file.text())?.web;
      if (typeof web?.client_id !== 'string' || typeof web.client_secret !== 'string') throw Error();
      if (!Array.isArray(web.redirect_uris) || !web.redirect_uris.includes(redirect())) {
        return setError('Add the redirect URI shown here to this Google web client, then download its JSON file again.');
      }
      if (config?.oauth && !confirm('Replace the Google web client? Changing it disconnects all linked YouTube accounts.')) return;
      // Never upload the file, trust endpoints from it or store it in browser storage.
      await save({clientId:web.client_id,clientSecret:web.client_secret});
    } catch {
      setError('Choose the JSON file for a Google Web application client.');
    } finally { setBusy(false) }
  }
  return <>
    {config?.oauth && <YouTubeCatalogAccounts onConnection={updateConnection}/>}
    <details open={!config?.oauth}>
      <summary>{config?.oauth ? 'Google sign-in setup' : 'Set up Google sign-in once'}</summary>
      <ol>
        <li>Enable <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noopener noreferrer">YouTube Data API v3</a> in Google Cloud.</li>
        <li>Create a <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener noreferrer">Web application client</a>. Add this authorized redirect URI
          <p><code style={{overflowWrap:'anywhere'}}>{redirect()}</code></p></li>
        <li>Download the client JSON, import it here and choose <strong>Sign in with Google</strong>.</li>
      </ol>
      <label>Import Google client JSON
        <input type="file" accept=".json,application/json" disabled={!config || busy} onChange={e=>{
          const file=e.currentTarget.files?.[0];
          e.currentTarget.value='';
          if(file)void importClient(file);
        }}/>
      </label>
    </details>
    <form aria-label="YouTube credentials" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const apiKey = String(fields.get('apiKey') ?? '').trim();
    const clientId = String(fields.get('clientId') ?? '').trim();
    const clientSecret = String(fields.get('clientSecret') ?? '').trim();
    if (!!clientId !== !!clientSecret) return setError('Enter both the client ID and the client secret.');
    const sharingChanged = share !== config?.publicCatalog;
    if (share && !apiKey && !config?.key && !config?.catalogConnected) return setError('Sign in with Google first, or add a key under Advanced.');
    if (!apiKey && !clientId && !sharingChanged) return setError('Enter an API key or a Google OAuth client, or change public access.');
    if (config?.oauth && clientId && !confirm('Replace the Google OAuth client? Changing it disconnects all linked YouTube accounts.')) return;
    // A blank field means keep the saved value. Only the explicit removal buttons send empty strings.
    e.currentTarget.reset();
    void save({...(apiKey && {apiKey}), ...(clientId && {clientId,clientSecret}), ...(sharingChanged && {publicCatalog:share})});
  }}>
    {config && <p role="status">Public YouTube search is {config.publicCatalog ? 'on' : 'off'} for this server.</p>}
    <details onToggle={e=>setAdvanced(e.currentTarget.open)}>
    <summary>Advanced · Manual credentials</summary>
    {config && <p>API key {config.key ? 'saved' : 'not set'} · OAuth client {config.oauth ? 'saved' : 'not set'}</p>}
    <div className="admin-limits">
      <label>API key<input name="apiKey" type="password" maxLength={200} autoComplete="new-password" disabled={!config || busy}/></label>
      <label>Client ID<input name="clientId" type="password" maxLength={227} autoComplete="new-password" disabled={!config || busy}/></label>
      <label>Client secret<input name="clientSecret" type="password" maxLength={256} autoComplete="new-password" disabled={!config || busy}/></label>
    </div>
    <p>Credentials stay encrypted in jPlay’s data folder across restarts. Leave fields blank to keep saved values.</p>
    {config?.key && <button type="button" disabled={busy} onClick={() => {
      if (confirm('Remove the saved YouTube API key?')) void save({apiKey:''});
    }}>Remove API key</button>}
    {config?.oauth && <button type="button" disabled={busy} onClick={() => {
      if (confirm('Remove the Google OAuth client? Listeners will lose YouTube sign-in on this server.')) {
        void save({clientId:'', clientSecret:''});
      }
    }}>Remove OAuth client</button>}
    </details>
    {(advanced || config?.key || config?.catalogConnected) && <>
    <label className="chk">
      <input type="checkbox" checked={share} disabled={!config || busy} onChange={e => setShare(e.target.checked)}/>
      <span className="box" aria-hidden="true"/>
      <span>Allow public YouTube searches for everyone, including guests</span>
    </label>
    <p>Listeners can discover public remixes and mashups. The server allows up to 8 searches per minute and 90 per day.</p>
    <button className="push" type="submit" disabled={!config || busy}>{advanced?'Save credentials':'Save access'}</button>
    </>}
    {error && <p role="alert">{error}</p>}
    </form>
  </>;
}

// The parent admin panel controls access. Closing the section drops all unsaved fields.
export function DockerYouTubeAdmin({panel=false}:{panel?:boolean}={}) {
  const [expanded, setExpanded] = useState(false);
  if (!window.AirwaveNative?.docker || !window.isSecureContext) return null;
  if (panel) return <section className="hub-panel"><h3>YouTube sign-in</h3><CredentialForm/></section>;
  return <details className="hub-panel" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><strong>YouTube sign-in</strong></summary>
    {expanded && <CredentialForm/>}
  </details>;
}

export function DockerYouTubeSettings() {
  const account = !!window.AirwaveNative?.account;
  const [info,setInfo] = useState<{viewer?:boolean; youtubePublic?:boolean}>();
  const [failed,setFailed] = useState(false);
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void hubRequest<{viewer?:boolean; youtubePublic?:boolean}>('info').then(result => {
        if (current !== revision) return;
        setInfo({viewer:result.viewer,youtubePublic:result.youtubePublic === true});
        setFailed(false);
      }, () => { if (current === revision) setFailed(true) });
    };
    refresh();
    window.addEventListener(changed,refresh);
    return () => { revision++; window.removeEventListener(changed,refresh) };
  }, [account,retry]);
  if (failed) return <p role="alert">Could not check YouTube access. <button type="button" className="push" onClick={() => setRetry(n => n + 1)}>Retry</button></p>;
  if (!info) return <p role="status">Checking YouTube access…</p>;
  return <>
    {info.youtubePublic && <p className="ytsign__state is-ok" role="status">Public YouTube search is available without signing in. Enable remixes and mashups in Discovery to include them in your queue.</p>}
    {account && typeof info.viewer === 'boolean' && window.isSecureContext ? <DockerYouTubeAccount publicAccess={info.youtubePublic}/> :
      !info.youtubePublic && <p>{!window.isSecureContext ? 'Open jPlay over HTTPS to connect YouTube.' :
        account ? 'Reconnect your jPlay library in Profile to connect YouTube.' : 'Sign in to a jPlay account in Profile to connect YouTube.'}</p>}
  </>;
}

// Open synchronously inside the click. A browser that blocks windows can
// still complete the same authorization in this tab.
export function openConsent() {
  let popup: Window | null = null;
  try {
    popup = window.open('about:blank','_blank','popup,width=540,height=720');
    if (popup) {
      popup.opener = null;
      popup.document.title = 'YouTube sign-in';
      popup.document.body.textContent = 'Opening Google sign-in…';
    }
    return popup;
  } catch {
    popup?.close();
    return null;
  }
}

// Personal and server consent use separate routes, grants and token storage.
export function DockerYouTubeAccount({publicAccess = false,serverConnected,onConnection}: {
  publicAccess?: boolean;serverConnected?: boolean;onConnection?:(connected:boolean)=>void;
} = {}) {
  const server = serverConnected !== undefined;
  const [connection, setConnection] = useState<Connection | undefined>(
    server ? {enabled:true,connected:serverConnected} : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const popup = useRef<Window | null>(null);
  function closePopup() {
    popup.current?.close();
    popup.current = null;
  }
  useEffect(() => closePopup, []);
  useEffect(() => {
    if (server || !window.AirwaveNative?.docker || !window.isSecureContext) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void connect(false,'status').then(({enabled,connected}) => {
        if (current !== revision) return;
        setError('');
        setConnection({enabled,connected});
      }, () => {
        if (current === revision) setError('Could not check YouTube sign-in. Try again.');
      });
    };
    refresh();
    window.addEventListener(changed,refresh);
    return () => { revision++; window.removeEventListener(changed,refresh) };
  }, [retry,server]);

  useEffect(() => {
    if (!pending) return;
    // Google may isolate the new window. Only Docker can confirm consent,
    // even when the browser reports that the window is already closed.
    let live = true, checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const {enabled,connected} = await connect(server,'status');
        if (live && (connected || !enabled)) {
          setConnection({enabled,connected});
          setPending(false);
          closePopup();
          onConnection?.(connected);
        }
      } catch { /* Retry transient failures until the server's authorization expires. */ }
      finally { checking = false }
    };
    const interval = window.setInterval(check, 3000);
    const expiry = window.setTimeout(() => {
      setPending(false);
      closePopup();
      setError('Google sign-in expired. Connect YouTube again.');
    }, 600000);
    window.addEventListener('focus',check);
    return () => {
      live = false;
      window.clearInterval(interval);
      window.clearTimeout(expiry);
      window.removeEventListener('focus',check);
    };
  }, [pending,server,onConnection]);
  if (!connection) return error ? <p role="alert">{error} <button type="button" className="push" onClick={() => setRetry(n => n + 1)}>Retry</button></p> :
    <p role="status">Checking YouTube sign-in…</p>;
  if (!connection.enabled && !connection.connected) return publicAccess ? null :
    <p>To enable personal Google sign-in, ask the server admin to add an OAuth client under Admin → YouTube sign-in.</p>;

  async function change(button: HTMLButtonElement, action:'connect'|'disconnect') {
    setBusy(true);
    setError('');
    if (action === 'connect') popup.current = openConsent();
    try {
      const {url, enabled, connected} = await connect(server,action);
      if (action === 'disconnect') {
        setConnection({enabled,connected});
        onConnection?.(connected);
        return;
      }
      const target = new URL(url ?? '');
      if (target.origin !== 'https://accounts.google.com' || target.username || target.password ||
        !['/o/oauth2/v2/auth','/o/oauth2/auth'].includes(target.pathname)) throw Error();
      if (!button.isConnected) { closePopup(); return }
      if (popup.current && !popup.current.closed) {
        popup.current.location.replace(target.href);
        setPending(true);
      } else window.location.assign(target.href);
    } catch {
      closePopup();
      setError('Could not update the YouTube connection. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const heading=server?'admin-youtube-h':'acct-youtube-h';
  return <section className="acct-block" aria-labelledby={heading}>
    <div className="acct-row">
      <div>
        <h4 id={heading}>{server?'YouTube for everyone':'YouTube song matching'}</h4>
        {server ? <p>{connection.connected ? 'Google is connected to this server.' :
          'Choose a Google account to enable public YouTube searches for all listeners, including guests.'} jPlay uses read-only access. Listeners see only public results.</p> :
          <p>{connection.connected ? 'YouTube is connected to your library.' : 'Grant read-only YouTube access to match songs on your linked Android devices.'} Google sign-in tokens stay on the server.</p>}
      </div>
      <button className="push ytsign__btn" type="button" disabled={busy || pending}
        onClick={e => void change(e.currentTarget, connection.connected ? 'disconnect' : 'connect')}>
        {connection.connected ? 'Disconnect YouTube' : 'Sign in with Google'}
      </button>
    </div>
    {pending && <div className="ytsign__actions">
      <span role="status">Finish signing in with Google in the other window.</span>
      <button className="push" type="button" onClick={() => {
        closePopup();
        setPending(false);
        setRetry(n => n + 1);
      }}>Cancel</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
