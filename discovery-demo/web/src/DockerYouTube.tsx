import { useEffect, useRef, useState } from 'react';
import { hubRequest } from './engine/downloads';

type Credentials = {apiKey?: string; clientId?: string; clientSecret?: string};
type Configuration = {key: boolean; oauth: boolean};
type Connection = {enabled: boolean; connected: boolean; url?: string};

const configure = (settings: Credentials = {}) =>
  hubRequest<Configuration>('admin', {action:'youtube', ...settings});
const changed = 'jplay-youtube-settings-saved';

function CredentialForm() {
  const [config, setConfig] = useState<Configuration>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void configure().then(result => {
      if (live) setConfig({key:result.key, oauth:result.oauth});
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
      setConfig({key:result.key, oauth:result.oauth});
      window.dispatchEvent(new Event(changed));
    } catch {
      setError('Could not update YouTube credentials. Check the values and try again.');
    } finally {
      setBusy(false);
    }
  }
  return <form aria-label="YouTube credentials" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const apiKey = String(fields.get('apiKey') ?? '').trim();
    const clientId = String(fields.get('clientId') ?? '').trim();
    const clientSecret = String(fields.get('clientSecret') ?? '').trim();
    if (!!clientId !== !!clientSecret) return setError('Enter both the client ID and the client secret.');
    if (!apiKey && !clientId) return setError('Enter an API key or a Google OAuth client.');
    if (config?.oauth && clientId && !confirm('Replace the Google OAuth client? Changing it disconnects all linked YouTube accounts.')) return;
    // A blank field means keep the saved value. Only the explicit removal buttons send empty strings.
    e.currentTarget.reset();
    void save({...(apiKey && {apiKey}), ...(clientId && {clientId,clientSecret})});
  }}>
    <p>Add a YouTube Data API key for song matching. A Google OAuth client lets listeners connect their own YouTube accounts.</p>
    <p>Google redirect URI <code>{location.origin}/hub/youtube/return</code></p>
    {config && <p role="status">API key {config.key ? 'saved' : 'not set'} · OAuth client {config.oauth ? 'saved' : 'not set'}</p>}
    <div className="admin-limits">
      <label>API key<input name="apiKey" type="password" maxLength={200} autoComplete="new-password" disabled={!config || busy}/></label>
      <label>Client ID<input name="clientId" type="password" maxLength={227} autoComplete="new-password" disabled={!config || busy}/></label>
      <label>Client secret<input name="clientSecret" type="password" maxLength={256} autoComplete="new-password" disabled={!config || busy}/></label>
    </div>
    <p>Credentials stay encrypted in Docker’s data folder across restarts. Leave fields blank to keep saved values.</p>
    <button className="btn--primary" type="submit" disabled={!config || busy}>Save credentials</button>
    {config?.key && <button type="button" disabled={busy} onClick={() => {
      if (confirm('Remove the saved YouTube API key?')) void save({apiKey:''});
    }}>Remove API key</button>}
    {config?.oauth && <button type="button" disabled={busy} onClick={() => {
      if (confirm('Remove the Google OAuth client? Listeners will lose YouTube sign-in on this server.')) {
        void save({clientId:'', clientSecret:''});
      }
    }}>Remove OAuth client</button>}
    {error && <p role="alert">{error}</p>}
  </form>;
}

// The parent admin panel controls access. Closing the section drops all unsaved fields.
export function DockerYouTubeAdmin() {
  const [expanded, setExpanded] = useState(false);
  if (!window.AirwaveNative?.docker || !window.isSecureContext) return null;
  return <details className="hub-panel" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><strong>YouTube metadata (optional)</strong></summary>
    {expanded && <CredentialForm/>}
  </details>;
}

export function DockerYouTubeSettings() {
  const account = !!window.AirwaveNative?.account;
  const [role,setRole] = useState<'checking'|'owner'|'viewer'|'error'>('checking');
  useEffect(() => {
    if (!account || !window.isSecureContext || role !== 'checking') return;
    let live = true;
    void hubRequest<{viewer:boolean}>('info').then(info => {
      if (live) setRole(info.viewer === false ? 'owner' : 'viewer');
    }, () => { if (live) setRole('error') });
    return () => { live = false };
  }, [account,role]);
  if (!window.isSecureContext) return <p>Open jPlay over HTTPS to connect YouTube.</p>;
  if (!account) return <p>Sign in to a jPlay account in Profile to connect YouTube.</p>;
  if (role === 'viewer') return <p>Sign in as the library owner in Profile to connect YouTube.</p>;
  if (role === 'error') return <p role="alert">Could not check your account. <button type="button" className="push" onClick={() => setRole('checking')}>Retry</button></p>;
  if (role === 'checking') return <p role="status">Checking your account…</p>;
  return <DockerYouTubeAccount/>;
}

// Open synchronously inside the click. A browser that blocks windows can
// still complete the same authorization in this tab.
function openConsent() {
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

// Mounted only for the signed-in owner. OAuth and token storage stay on Docker.
export function DockerYouTubeAccount() {
  const [connection, setConnection] = useState<Connection>();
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
    if (!window.AirwaveNative?.docker || !window.isSecureContext) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void hubRequest<Connection>('youtube', {action:'status'}).then(({enabled,connected}) => {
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
  }, [retry]);

  useEffect(() => {
    if (!pending) return;
    // Google may isolate the new window. Only Docker can confirm consent,
    // even when the browser reports that the window is already closed.
    let live = true, checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const {enabled,connected} = await hubRequest<Connection>('youtube',{action:'status'});
        if (live && (connected || !enabled)) {
          setConnection({enabled,connected});
          setPending(false);
          closePopup();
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
  }, [pending]);
  if (!connection) return error ? <p role="alert">{error} <button type="button" className="push" onClick={() => setRetry(n => n + 1)}>Retry</button></p> :
    <p role="status">Checking YouTube sign-in…</p>;
  if (!connection.enabled && !connection.connected) return <p>To enable Google sign-in, ask the server admin to add an OAuth client under Admin → YouTube metadata. An API key alone supports song matching.</p>;

  async function change(button: HTMLButtonElement, action:'connect'|'disconnect') {
    setBusy(true);
    setError('');
    if (action === 'connect') popup.current = openConsent();
    try {
      const {url, enabled, connected} = await hubRequest<Connection>('youtube', {action});
      if (action === 'disconnect') {
        setConnection({enabled,connected});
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
  return <section className="acct-block" aria-labelledby="acct-youtube-h">
    <div className="acct-row">
      <div>
        <h4 id="acct-youtube-h">YouTube song matching</h4>
        <p>{connection.connected ? 'YouTube is connected to your library.' : 'Grant read-only YouTube access to match songs on your linked Android devices.'} Google sign-in tokens stay on the server.</p>
      </div>
      <button className="push ytsign__btn" type="button" disabled={busy || pending}
        onClick={e => void change(e.currentTarget, connection.connected ? 'disconnect' : 'connect')}>
        {connection.connected ? 'Disconnect YouTube' : 'Connect YouTube'}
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
