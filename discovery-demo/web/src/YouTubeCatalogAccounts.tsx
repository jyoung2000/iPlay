import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { hubRequest } from './engine/downloads';
import type { Diagnostics } from './engine/profile-diagnostics';
import { diagnosticReason, YouTubeDiagnostics } from './YouTubeDiagnostics';
import './youtube-accounts.css';

type CatalogAccount = {
  id: string;
  label: string;
  email?: string;
  connected: boolean;
  connectionId?: string;
  oauthEnabled?: boolean;
  diagnostics?: Diagnostics;
  health?: Record<string, { state?: string; cooldownUntil?: number }>;
};
type CatalogSnapshot = {
  rev: number;
  quotaUntil?: number;
  searchBudget?: { used: number; limit: number };
  accounts: CatalogAccount[];
  activeId: string | null;
  autoSwitch: boolean;
  spread: boolean;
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
  const [editing, setEditing] = useState('');
  const [editLabel, setEditLabel] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<{ id: string; previous: string | undefined } | null>(null);
  const revision = useRef(-1);
  const [stale, setStale] = useState(false);
  const popup = useRef<Window | null>(null);
  const closePopup = () => { popup.current?.close(); popup.current = null; };
  useEffect(() => closePopup, []);

  const apply = useCallback((next: CatalogSnapshot, notify = true) => {
    if (next.rev < revision.current) return;
    revision.current = next.rev;
    setSnap(next);
    setStale(false);
    if (notify) onConnection?.(next.accounts.some(a => a.connected), next.publicCatalog);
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
        const account = next.accounts.find(a => a.id === pending.id);
        if (!account || (account.connected && (!pending.previous || account.connectionId && account.connectionId !== pending.previous))) {
          setPending(null);
          closePopup();
          setNotice(account ? `Signed in as ${account.label}${account.email ? ` (${account.email})` : ''}.` : 'Account removed.');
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

  // Read snapshots only. Repeating onConnection would overwrite the parent's unsaved
  // public-sharing checkbox. Don't silently rebase edits or race a same-revision check.
  useEffect(() => {
    if (!snap?.accounts?.length || busy || pending || editing) return;
    let live = true, reading = false;
    const refresh = async () => {
      if (document.hidden || reading) return;
      reading = true;
      try {
        const next = await call('list');
        if (live) apply(next, false);
      } catch { if (live) setStale(true); }
      finally { reading = false; }
    };
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [snap, busy, pending, editing, apply]);

  async function check(accountId: string, retry: boolean) {
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await call(retry ? 'retry' : 'test', { accountId, rev: revision.current });
      apply(next, false);
      return next.accounts.find(a => a.id === accountId)?.diagnostics;
    } catch (error) {
      if (error instanceof Error && 'accountConflict' in error && error.accountConflict) {
        apply(await call('list'), false);
        setError('Account details changed. Review the updated list before testing again.');
      }
      throw error;
    } finally { setBusy(false); }
  }

  // The server also revises the list when identity or health changes. Rebase only
  // an explicit selection and never replay a deletion, rename or new sign-in.
  async function update(current: CatalogSnapshot, operation: string, body: Record<string, unknown>) {
    let rev = current.rev;
    for (let attempt = 0; ; attempt++) {
      try { return await call(operation, { ...body, rev }); }
      catch (error) {
        if (!(error instanceof Error && 'accountConflict' in error && error.accountConflict)) throw error;
        const latest = await call('list');
        apply(latest);
        if (operation !== 'select') throw Error('Account details changed. Review the updated list and try again.');
        const target = latest.accounts.find(a => a.id === body.accountId);
        const original = current.accounts.find(a => a.id === body.accountId);
        if (!target) throw Error('This account was removed. Choose another account.');
        if (!target.connected || target.connectionId !== original?.connectionId) {
          throw Error('This Google sign-in changed. Review the account before switching.');
        }
        if (latest.activeId === target.id) return latest;
        if (attempt || current.activeId !== latest.activeId) throw Error('The active account changed. Review the list and choose again.');
        rev = latest.rev;
      }
    }
  }

  async function mutate(operation: string, body: Record<string, unknown>) {
    if (!snap) return null;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await update(snap, operation, body);
      apply(next);
      return next;
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not update YouTube accounts.');
      return null;
    } finally { setBusy(false); }
  }

  async function openConsent(accountId: string, windowRef: Window | null) {
    const result = await hubRequest<{ url?: string; enabled: boolean; connected: boolean; connectionId?: string }>('admin', {
      action: 'youtube-signin', operation: 'connect', accountId,
    });
    const url = safeConsentUrl(result.url);
    if (!url) throw Error('Could not start Google sign-in.');
    if (windowRef && !windowRef.closed) {
      windowRef.location.replace(url);
      setPending({ id: accountId, previous: result.connectionId });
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
      const next = await update(snap, 'add', { label: name });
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
    if (pending?.id === account.id) { closePopup(); setPending(null); }
    await mutate('remove', { accountId: account.id });
    window.dispatchEvent(new Event(changed));
  }

  function startEdit(account: CatalogAccount) {
    setEditing(account.id);
    setEditLabel(account.label);
    setEditEmail(account.email ?? '');
    setError(''); setNotice('');
  }

  async function saveEdit(account: CatalogAccount) {
    const name = editLabel.trim();
    if (!name) return setError('Enter an account label.');
    const next = await mutate('rename', { accountId: account.id, label: name, email: editEmail.trim() });
    if (next) setEditing('');
  }

  const accounts = Array.isArray(snap?.accounts) ? snap.accounts : [];
  const connected = accounts.some(a => a.connected);
  const connectedCount = accounts.filter(a => a.connected).length;
  const active = accounts.find(a => a.id === snap?.activeId);
  const accountName = (accountId: string) => accounts.find(a => a.id === accountId)?.label ?? 'Removed account';
  const stateText = connected ? (snap?.publicCatalog ? 'Public search on' : 'Public search off') : snap?.oauth ? 'No signed-in account' : 'OAuth setup needed';

  return <section className="yta yta--catalog" aria-labelledby={id}>
    <header className="yta__head">
      <div>
        <div className="yta__title">
          <h4 id={id}>YouTube accounts for everyone</h4>
          <span className="yta__state" data-on={connected}>{stateText}</span>
        </div>
        <p>Connected accounts provide read-only access to public YouTube results. Connection checks verify catalog access only.</p>
        {accounts.length > 0 && <p className="yta__summary">{connectedCount} of {accounts.length} signed in{snap?.spread && connectedCount > 1 ? ` · searches split across ${connectedCount} accounts` : ''}</p>}
        {snap?.searchBudget && <p className="yta__summary">
          <strong>{snap.searchBudget.used} of {snap.searchBudget.limit} server searches used today</strong>
          {' · '}All accounts share this limit. Switching accounts won’t reset it.
        </p>}
        {accounts.length > 0 && <p>Each account’s request count includes connection checks and song details. Reconnecting resets that counter.</p>}
      </div>
    </header>

    {snap?.oauth ? <form className="yta__add" onSubmit={e => void addAndSignIn(e)}>
      <label htmlFor={`${id}-label`}>New account label</label>
      <div>
        <input id={`${id}-label`} value={label} maxLength={40} disabled={busy || !!pending}
          placeholder="e.g. Music discovery" autoComplete="off" onChange={e => setLabel(e.target.value)}/>
        <button className="push" type="submit" disabled={busy || !!pending}>{busy ? 'Working…' : 'Add account & sign in'}</button>
      </div>
    </form> : <p className="yta__empty">Import a Google OAuth client JSON under Google sign-in setup to connect accounts.</p>}

    {snap && <div className="yta__toggles">
      <label className="yta__toggle">
        <input type="checkbox" role="switch" aria-label="Automatic account switching"
          checked={snap.autoSwitch} disabled={busy || !!pending} onChange={() => void mutate('auto-switch', { enabled: !snap.autoSwitch })}/>
        <span>
          <strong>Automatic account switching</strong>
          <small>Prefer an available account with zero requests before searching. If one account fails, try one other account. Shared limits pause all searches.</small>
        </span>
      </label>
      <label className="yta__toggle">
        <input type="checkbox" role="switch" aria-label="Split searches across accounts"
          checked={!!snap.spread} disabled={busy || !!pending} onChange={() => void mutate('spread', { enabled: !snap.spread })}/>
        <span>
          <strong>Split searches across accounts</strong>
          <small>Rotate searches across available accounts, preferring idle connections.{connectedCount < 2 ? ' Connect at least two accounts to split searches.' : ''}</small>
        </span>
      </label>
    </div>}
    {snap?.lastAutoSwitch && <p className="yta__empty">Last automatic switch: {accountName(snap.lastAutoSwitch.from)} → {accountName(snap.lastAutoSwitch.to)}{snap.lastAutoSwitch.reason ? ` (${diagnosticReason(snap.lastAutoSwitch.reason)})` : ''}.</p>}

    {accounts.length ? <div className="yta__list">
      {accounts.map(account => {
        const isActive = account.id === snap?.activeId;
        const health = account.health?.docker;
        return <article key={account.id} className="yta__card" data-active={isActive}>
          <header>
            <div>
              <div className="yta__name">
                <h3>{account.label}</h3>
                {isActive && <span className="yta__active">Active</span>}
                {snap?.spread && account.connected && <span className="yta__rotation">In rotation</span>}
              </div>
              <p className="yta__email">{account.email || (account.connected ? 'Reconnect Google to show this account’s email.' : 'No email saved yet')}</p>
            </div>
            <span className="yta__badge" data-on={account.connected}>{account.connected ? 'Connected' : 'Not signed in'}</span>
          </header>
          {editing === account.id && <form className="yta__add yta__edit" onSubmit={e => { e.preventDefault(); void saveEdit(account); }}>
            <label htmlFor={`${id}-edit-label-${account.id}`}>Label</label>
            <div>
              <input id={`${id}-edit-label-${account.id}`} value={editLabel} maxLength={40} disabled={busy || !!pending}
                onChange={e => setEditLabel(e.target.value)}/>
            </div>
            <label htmlFor={`${id}-edit-email-${account.id}`}>Email (optional)</label>
            <div>
              <input id={`${id}-edit-email-${account.id}`} type="email" value={editEmail} maxLength={254} disabled={busy || !!pending}
                placeholder="you@gmail.com" autoComplete="email" onChange={e => setEditEmail(e.target.value)}/>
            </div>
            <div>
              <button type="submit" className="push" disabled={busy || !!pending || !editLabel.trim()}>Save label</button>
              <button type="button" className="push" disabled={busy || !!pending} onClick={() => setEditing('')}>Cancel</button>
            </div>
          </form>}
          <YouTubeDiagnostics key={account.connectionId} scope="catalog" label={account.label}
            data={stale ? undefined : account.diagnostics} quotaUntil={snap?.quotaUntil}
            cooldownUntil={health?.cooldownUntil} disabled={busy || !!pending || !account.connected}
            onCheck={retry => check(account.id, retry)}/>
          {!account.connected && <p>Sign in with Google to use this account for public searches.</p>}
          {health && <div className="yta-health" data-state={health.state}>{health.state?.replaceAll('_', ' ') || 'observed'}</div>}
          <div className="yta__actions">
            <button className="push" type="button" disabled={busy || !!pending} onClick={() => startEdit(account)}>Edit label</button>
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
