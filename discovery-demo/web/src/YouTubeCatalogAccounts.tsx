import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { hubRequest } from './engine/downloads';
import './youtube-accounts.css';

type CatalogAccount = {
  id: string;
  label: string;
  connected: boolean;
  oauthEnabled?: boolean;
  health?: Record<string, { state?: string; cooldownUntil?: number }>;
};
type CatalogSnapshot = {
  rev: number;
  accounts: CatalogAccount[];
  activeId: string | null;
  autoSwitch: boolean;
  lastAutoSwitch?: { from: string; to: string; reason?: string; platform?: string } | null;
  oauth?: boolean;
  publicCatalog?: boolean;
  added?: { id: string };
};

const changed = 'jplay-youtube-settings-saved';

function openPopup() {
  try {
    const popup = window.open('about:blank', '_blank', 'popup,width=540,height=720');
    if (popup) {
      popup.opener = null;
      popup.document.title = 'YouTube sign-in';
      popup.document.body.textContent = 'Opening Google sign-in…';
    }
    return popup;
  } catch { return null; }
}

function safeConsentUrl(value?: string) {
  try {
    const url = new URL(value ?? '');
    if (url.origin !== 'https://accounts.google.com' || url.username || url.password ||
      !['/o/oauth2/v2/auth', '/o/oauth2/auth'].includes(url.pathname)) return null;
    return url.href;
  } catch { return null; }
}

const call = (operation: string, body: Record<string, unknown> = {}) =>
  hubRequest<CatalogSnapshot>('admin', { action: 'youtube-accounts', operation, ...body });

export function YouTubeCatalogAccounts({ onConnection }: {
  onConnection?: (connected: boolean, publicCatalog?: boolean) => void;
}) {
  const id = useId();
  const [snap, setSnap] = useState<CatalogSnapshot>();
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const popup = useRef<Window | null>(null);
  const closePopup = () => { popup.current?.close(); popup.current = null; };
  useEffect(() => closePopup, []);

  const apply = useCallback((next: CatalogSnapshot) => {
    setSnap(next);
    onConnection?.(next.accounts.some(a => a.connected), next.publicCatalog);
  }, [onConnection]);

  const load = useCallback(async () => {
    try { apply(await call('list')); }
    catch { setError('Could not load YouTube accounts. Reopen this section to retry.'); }
  }, [apply]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!pending) return;
    let live = true, checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const next = await call('list');
        if (!live) return;
        apply(next);
        const account = next.accounts.find(a => a.id === pending);
        if (!account || account.connected) {
          setPending(null);
          closePopup();
          setNotice(account ? `Signed in as ${account.label}.` : 'Account removed.');
          window.dispatchEvent(new Event(changed));
        }
      } catch { /* Keep checking until the server's authorization window expires. */ }
      finally { checking = false; }
    };
    const interval = window.setInterval(check, 3000);
    const expiry = window.setTimeout(() => {
      setPending(null); closePopup(); setError('Google sign-in expired. Try again.');
    }, 600000);
    window.addEventListener('focus', check);
    return () => {
      live = false;
      window.clearInterval(interval);
      window.clearTimeout(expiry);
      window.removeEventListener('focus', check);
    };
  }, [pending, apply]);

  async function mutate(operation: string, body: Record<string, unknown>) {
    if (!snap) return null;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await call(operation, { rev: snap.rev, ...body });
      apply(next);
      return next;
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not update YouTube accounts.');
      return null;
    } finally { setBusy(false); }
  }

  async function openConsent(accountId: string, windowRef: Window | null) {
    const result = await hubRequest<{ url?: string; enabled: boolean; connected: boolean }>('admin', {
      action: 'youtube-signin', operation: 'connect', accountId,
    });
    const url = safeConsentUrl(result.url);
    if (!url) throw Error('Could not start Google sign-in.');
    if (windowRef && !windowRef.closed) {
      windowRef.location.replace(url);
      setPending(accountId);
    } else {
      window.location.assign(url);
    }
  }

  async function addAndSignIn(event: React.FormEvent) {
    event.preventDefault();
    const name = label.trim();
    if (!name) return setError('Enter an account label.');
    if (!snap?.oauth) return setError('Add a Google OAuth client under Google sign-in setup first.');
    const windowRef = openPopup();
    popup.current = windowRef;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await call('add', { rev: snap.rev, label: name });
      if (!next.added) throw Error('Could not add the account.');
      apply(next);
      setLabel('');
      await openConsent(next.added.id, windowRef);
      window.dispatchEvent(new Event(changed));
    } catch (e) {
      closePopup();
      setError(e instanceof Error && e.message ? e.message : 'Could not add and sign in to the account.');
    } finally { setBusy(false); }
  }

  async function signIn(account: CatalogAccount) {
    const windowRef = openPopup();
    popup.current = windowRef;
    setBusy(true); setError(''); setNotice('');
    try {
      await openConsent(account.id, windowRef);
      window.dispatchEvent(new Event(changed));
    } catch (e) {
      closePopup();
      setError(e instanceof Error && e.message ? e.message : 'Could not start Google sign-in.');
    } finally { setBusy(false); }
  }

  async function remove(account: CatalogAccount) {
    if (!confirm(`Remove “${account.label}”? Its Google sign-in on this server is disconnected.`)) return;
    if (pending === account.id) { closePopup(); setPending(null); }
    await mutate('remove', { accountId: account.id });
    window.dispatchEvent(new Event(changed));
  }

  const accounts = Array.isArray(snap?.accounts) ? snap.accounts : [];
  const connected = accounts.some(a => a.connected);
  const active = accounts.find(a => a.id === snap?.activeId);
  const stateText = connected ? 'Public search ready' : snap?.oauth ? 'No signed-in account' : 'OAuth setup needed';

  return <section className="yta yta--catalog" aria-labelledby={id}>
    <header className="yta__head">
      <div>
        <h4 id={id}>YouTube accounts for everyone</h4>
        <p>Connect one or more Google accounts for public YouTube searches. jPlay keeps read-only access and shows listeners only public results.</p>
      </div>
      <span className="yta__state" data-on={connected}>{stateText}</span>
    </header>

    {snap?.oauth ? <form className="yta__add" onSubmit={e => void addAndSignIn(e)}>
      <label htmlFor={`${id}-label`}>New account label</label>
      <div>
        <input id={`${id}-label`} value={label} maxLength={40} disabled={busy || !!pending}
          placeholder="e.g. Music discovery" autoComplete="off" onChange={e => setLabel(e.target.value)}/>
        <button className="push" type="submit" disabled={busy || !!pending}>{busy ? 'Working…' : 'Add account & sign in'}</button>
      </div>
    </form> : <p className="yta__empty">Import a Google OAuth client JSON under Google sign-in setup to connect accounts.</p>}

    {snap && <label className="yta__auto">
      <input type="checkbox" role="switch" aria-label="Automatic account switching"
        checked={snap.autoSwitch} disabled={busy} onChange={() => void mutate('auto-switch', { enabled: !snap.autoSwitch })}/>
      <span>
        <strong>Automatic account switching</strong>
        <small>Use the next signed-in account once if the active one is rate-limited or unavailable. It does not probe accounts in parallel.</small>
      </span>
    </label>}
    {snap?.lastAutoSwitch && <p className="yta__empty">Last automatic switch: {snap.lastAutoSwitch.from} → {snap.lastAutoSwitch.to}{snap.lastAutoSwitch.reason ? ` (${snap.lastAutoSwitch.reason})` : ''}.</p>}

    {accounts.length ? <div className="yta__list">
      {accounts.map(account => {
        const isActive = account.id === snap?.activeId;
        const health = account.health?.docker;
        return <article key={account.id} className="yta__card" data-active={isActive}>
          <header>
            <div>
              <h3>{account.label}</h3>
              {isActive && <span className="yta__active">Active</span>}
            </div>
            <span className="yta__badge" data-on={account.connected}>{account.connected ? 'Connected' : 'Not signed in'}</span>
          </header>
          <p>{account.connected ? 'Google is signed in for public searches on this server.' : 'Sign in with Google to use this account for public searches.'}</p>
          {health && <div className="yta-health" data-state={health.state}>{health.state?.replaceAll('_', ' ') || 'observed'}</div>}
          <div className="yta__actions">
            <button className="push" type="button" disabled={busy || !!pending} onClick={() => void signIn(account)}>
              {account.connected ? 'Reconnect Google' : 'Sign in with Google'}
            </button>
            {!isActive && <button className="push" type="button" disabled={busy || !!pending} onClick={() => void mutate('select', { accountId: account.id })}>Use this account</button>}
            <button className="push" type="button" disabled={busy || !!pending} style={{ marginLeft: 'auto', color: 'var(--danger)' }}
              onClick={() => void remove(account)}>Remove</button>
          </div>
        </article>;
      })}
    </div> : snap && <p className="yta__empty">{active ? '' : 'No YouTube accounts yet. Add one above to connect Google.'}</p>}

    {pending && <div className="yta__actions">
      <span role="status">Finish signing in with Google in the other window.</span>
      <button className="push" type="button" onClick={() => { closePopup(); setPending(null); }}>Cancel</button>
    </div>}
    {notice && <p className="yta__msg" role="status">{notice}</p>}
    {error && <p className="yta__error" role="alert">{error}</p>}
  </section>;
}
