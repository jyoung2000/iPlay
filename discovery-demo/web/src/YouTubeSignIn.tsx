import { useEffect, useId, useState } from 'react';
import { dl, downloadsAvailable, type YtCookieStatus, type YtCookieTest } from './engine/downloads';
import { ytSignInChanged } from './engine/yt-sign-in';
import { setYtSignedIn } from './engine/yt-signed-in';
import { DockerYouTubeSettings } from './DockerYouTube';

import './youtube-sign-in.css';

/**
 * YT-COOKIES-001 (owner, 2026-12-04): "Add the feature for the user to paste in their YouTube cookies in settings to
 * allow them to play age restricted content and explicit music on YouTube. Ensure the users saved cookies persist and
 * stay". YouTube plays an age-restricted song only to a signed-in account (measured 2026-12-02: every signed-out
 * client and the owner's MeTube are refused).
 *
 * YT-SIGNIN-001 (owner, 2026-12-05: "getting cookies is a bit too complex to reliably recommend"): the main way in is
 * "Sign in to YouTube", YouTube's own Google sign-in in a private window of the Windows or Android app, which keeps
 * that session to itself. Pasting exported cookies stays as an advanced option. YT-COOKIES-TEST-001: a sign-in is
 * tested with YouTube as soon as it is saved, and "Test sign-in" checks it again any time.
 *
 * The shell keeps the sign-in encrypted on this device and hands it only to YouTube downloads. This screen never
 * stores or shows a cookie: it clears the box after saving and only ever receives whether a sign-in is saved, how many
 * cookies, and when. Renders nothing outside the apps.
 */

export const STEPS: readonly string[] = [
  'On a computer, open a private (incognito) browser window and sign in at youtube.com.',
  'Install a cookie export extension such as "Get cookies.txt LOCALLY" or Cookie-Editor, then export the cookies for youtube.com.',
  'Close the private window straight away, without signing out. A browser that keeps using these cookies makes YouTube sign them out.',
  'Open the exported file, copy everything in it, and paste it below.',
];

const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** One line for the saved state. Exported for the test. */
export function statusLine(s: YtCookieStatus | null): string {
  if (!s) return 'Checking…';
  if (!s.saved) return s.problem ?? 'Not signed in. Age-restricted songs play from other sources or as previews.';
  const parts = [`YouTube sign-in saved (${s.count} cookie${s.count === 1 ? '' : 's'})`];
  if (s.saved_at) parts.push(`saved ${date(s.saved_at)}`);
  if (s.expires_at) parts.push(`expires ${date(s.expires_at)}`);
  return `${parts.join(' · ')}.`;
}

export interface YouTubeSignInProps {
  /** EXPLICIT-PREFER-001: Settings' `prefer_explicit` (default off) and its setter. */
  preferExplicit?: boolean;
  onPreferExplicit?: (on: boolean) => void;
}

export function YouTubeSignIn(props: YouTubeSignInProps = {}) {
  // Docker also has a downloads bridge, but it cannot open a native sign-in
  // window. Browser users authorize their own account through server OAuth.
  if (window.AirwaveNative?.docker) return (
    <section className="card ytsign" aria-labelledby="docker-youtube-h">
      <h2 id="docker-youtube-h">YouTube sign-in</h2>
      <DockerYouTubeSettings/>
      <ExplicitPreference {...props}/>
    </section>
  );
  return <NativeYouTubeSignIn {...props}/>;
}

function ExplicitPreference({ preferExplicit = false, onPreferExplicit }: YouTubeSignInProps) {
  const id = useId();
  if (!onPreferExplicit) return null;
  return <>
    <label className="chk ytsign__explicit">
      <input type="checkbox" checked={preferExplicit} aria-describedby={id}
        onChange={(e) => onPreferExplicit(e.target.checked)}/>
      <span className="box" aria-hidden="true" />
      <span>Prefer explicit versions of songs</span>
    </label>
    <p className="note" id={id}>
      When a song has an explicit version, jPlay plays that one. The clean version plays only when no explicit
      version exists. Applies to songs jPlay looks up from now on; songs already downloaded keep their version.
    </p>
  </>;
}

function NativeYouTubeSignIn(props: YouTubeSignInProps) {
  const id = useId();
  const [status, setStatus] = useState<YtCookieStatus | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<null | 'signin' | 'save' | 'remove'>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [test, setTest] = useState<YtCookieTest | null>(null);
  const [testing, setTesting] = useState(false);
  const available = downloadsAvailable();
  const systemBrowser = !!(window.AirwaveNative?.desktopHub || window.AirwaveNative?.hubAvailable?.());

  useEffect(() => {
    if (!available) return;
    let live = true;
    dl.ytCookies().then((s) => { setYtSignedIn(s.saved); if (live) setStatus(s); }).catch((e: Error) => { if (live) setMessage({ ok: false, text: e.message }); });
    return () => { live = false; };
  }, [available]);

  if (!available) return null;
  const idle = busy === null && !testing;

  const runTest = async () => {
    setTesting(true); setTest(null);
    try {
      setTest(await dl.ytCookiesTest());
    } catch (e) {
      setTest({ ok: false, verdict: 'other', message: (e as Error).message, tested_at: Date.now() });
    } finally {
      setTesting(false);
    }
  };

  /** A new sign-in is saved: tell the players, then test it with YouTube straight away. */
  const saved = async (s: YtCookieStatus) => {
    setStatus(s);
    setYtSignedIn(s.saved);
    ytSignInChanged();
    setMessage(null);
    await runTest();
  };

  const signIn = async () => {
    setBusy('signin'); setMessage(null); setTest(null); setConfirmRemove(false);
    let s: YtCookieStatus | null = null;
    try {
      const out = await dl.ytSignIn();
      if ('cancelled' in out) setMessage({ ok: true, text: 'Sign-in closed. Nothing was saved.' });
      else s = out;
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
    if (s) await saved(s);
  };

  const save = async () => {
    setBusy('save'); setMessage(null); setTest(null);
    let s: YtCookieStatus | null = null;
    try {
      s = await dl.ytCookiesSave(text);
      setText('');
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
    if (s) await saved(s);
  };

  const remove = async () => {
    setBusy('remove'); setMessage(null); setConfirmRemove(false); setTest(null);
    try {
      const cleared = await dl.ytCookiesClear();
      setYtSignedIn(cleared.saved);
      setStatus(cleared);
      setMessage({ ok: true, text: 'Removed. jPlay no longer uses a YouTube sign-in.' });
      ytSignInChanged();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card ytsign" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>YouTube sign-in</h2>
      <p className="ytsign__lead">
        {systemBrowser ? 'Connect Google in your browser for YouTube Music playlists, likes and catalog searches. A Google connection does not unlock restricted audio.' :
          'Local YouTube sign-ins are encrypted on this device.'}
      </p>
      {(!systemBrowser || status?.saved) && (
        <p className={status?.saved ? 'ytsign__state is-ok' : 'ytsign__state'} role="status">{statusLine(status)}</p>
      )}

      <div className="ytsign__actions">
        {systemBrowser ? <button className="push push--default ytsign__btn" type="button" aria-haspopup="dialog"
          onClick={() => window.dispatchEvent(new Event('jplay-google-connect'))}>Connect with Google</button> :
        <button className="push push--default ytsign__btn" type="button" disabled={!idle} onClick={() => void signIn()}>
          {busy === 'signin' ? 'Signing in…' : status?.saved ? 'Sign in again' : 'Sign in to YouTube'}
        </button>}
        {!confirmRemove && (!systemBrowser || status?.saved) && (
          <button className="push ytsign__btn" type="button" disabled={!idle || !status?.saved} onClick={() => { setMessage(null); void runTest(); }}>
            {testing ? 'Testing…' : 'Test sign-in'}
          </button>
        )}
        {status?.saved && (confirmRemove ? (
          <>
            <span className="note">Remove the saved YouTube sign-in from this device?</span>
            <button className="push push--danger ytsign__btn" type="button" disabled={!idle} onClick={() => void remove()}>Remove</button>
            <button className="push ytsign__btn" type="button" onClick={() => setConfirmRemove(false)}>Keep</button>
          </>
        ) : (
          <button className="push ytsign__btn" type="button" disabled={!idle} onClick={() => { setMessage(null); setTest(null); setConfirmRemove(true); }}>Remove sign-in…</button>
        ))}
      </div>
      {busy === 'signin' && <p className="note" role="status">Finish signing in to YouTube in the window that opened. It closes by itself when you are signed in.</p>}
      {message && <p className={message.ok ? 'note' : 'note note--bad'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
      {testing && <p className="note" role="status">Asking YouTube for an age-restricted test video with your sign-in. This can take up to a minute.</p>}
      {test && !testing && (
        <p className={test.ok ? 'note ytsign__result is-ok' : 'note note--bad ytsign__result'} role={test.ok ? 'status' : 'alert'}>{test.message}</p>
      )}

      {/* EXPLICIT-PREFER-001 (owner, 2026-12-05): the explicit version when one exists, the clean one only when not. */}
      <ExplicitPreference {...props}/>

      <details className="ytsign__help">
        <summary>Advanced: paste exported cookies instead</summary>
        <p className="note">Paste a cookies.txt (Netscape) export or a JSON cookie export; a copied Cookie header works too. Only the youtube.com cookies are kept.</p>
        <ol className="ytsign__steps">
          {STEPS.map((s) => <li key={s}>{s}</li>)}
        </ol>
        <label className="ytsign__label" htmlFor={`${id}-text`}>Your YouTube cookies</label>
        <textarea
          id={`${id}-text`}
          className="field ytsign__text"
          rows={4}
          value={text}
          disabled={!idle}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          placeholder="Paste a cookies.txt (Netscape) or JSON cookie export"
          onChange={(e) => setText(e.target.value)}
        />
        <p className="note">Cookies give access to your Google account. Paste them only into jPlay on your own device, and never share them.</p>
        <div className="ytsign__actions">
          <button className="push ytsign__btn" type="button" disabled={!idle || !text.trim()} onClick={() => void save()}>
            {busy === 'save' ? 'Saving…' : 'Save cookies'}
          </button>
        </div>
      </details>
    </section>
  );
}
