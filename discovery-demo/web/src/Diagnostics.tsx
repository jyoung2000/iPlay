import { useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { codexPrompt, liveLog, report } from './engine/diagnostics';
import { copyLogText } from './engine/copy-log-text';
import { saveJsonFile } from './engine/save-json';
import { shellPlatform } from './engine/shell';
import { playbackReportStatus } from './engine/hub-diagnostics';

const key = 'jplay.codex.environment';
const codex = 'https://chatgpt.com/codex';

function logText(events: readonly string[], count = events.length) {
  return events.slice(-count).reverse().map(line => line.slice(5,10) + ' ' + line.slice(11, 23) + ' ' + line.slice(25)).join('\n');
}

// Read the live media state only when requested. A stalled Safari deck
// can remain at zero without firing an error or any timeupdate events.
function playbackDetails() {
  const {version,events} = report();
  const decks = Array.from(document.querySelectorAll<HTMLAudioElement>('audio[data-deck][src]'), audio => {
    const path = audio.getAttribute('src') ?? '';
    const source = path.startsWith('/hub/apple-queue/') ? 'playlist' : path.startsWith('/local-audio?') ? 'file' : 'other';
    return {source,clockMs:Math.round(audio.currentTime*1000),ready:audio.readyState,network:audio.networkState,
      mediaError:audio.error?.code??0,paused:audio.paused,seeking:audio.seeking,bufferedRanges:audio.buffered.length};
  });
  const recent=events.filter(line=>/ (playback|queue|audio-cache|runtime) /.test(line)).slice(-25);
  return [`jPlay ${version} · ${new Date().toISOString()}`,playbackReportStatus(),JSON.stringify(decks),logText(recent)].join('\n');
}

export function Diagnostics() {
  const events = useSyncExternalStore(liveLog.subscribe, liveLog.snapshot);
  const [env, setEnv] = useState(() => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } });
  const [status, setStatus] = useState('');
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(500);
  const send = window.AirwaveNative?.sendToCodex;
  const direct = !!send && !!env;
  const copyLogs = async (playback = false) => {
    const text = playback ? playbackDetails() : logText(liveLog.snapshot());
    const copied = await copyLogText(text);
    setManual(copied ? '' : text);
    setStatus(copied ? playback ? 'Playback details copied.' : 'Logs copied.' : 'Clipboard unavailable. Select and copy the logs below.');
  };
  const exportLog = async () => {
    try {
      const saved = await saveJsonFile('jPlay-diagnostics.json', JSON.stringify(report(), null, 2));
      setStatus(saved ? 'Log exported.' : 'Export cancelled.');
    } catch { setStatus('Export failed. Check storage access and try again.'); }
  };
  const submit = async () => {
    setBusy(true);
    setManual('');
    try {
      if (direct) {
        setStatus('Submitting a Codex Cloud task…');
        const result = await send(env, events.slice(-200));
        setStatus(result.cancelled ? 'Submission cancelled.' : result.ok ? 'Task submitted. View it in Codex.' : result.missing
          ? 'Install the npm Codex CLI and sign in, or use Copy and open Codex.'
          : 'Submission unconfirmed. Check Codex before retrying, then verify sign-in and the environment ID.');
      } else await copyAndOpen();
    } catch { setStatus('Submission unconfirmed. Check Codex before retrying.'); }
    finally { setBusy(false); }
  };
  const copyAndOpen = async () => {
    const prompt = codexPrompt();
    try {
      if (!await copyLogText(prompt)) throw new Error('Clipboard unavailable');
      setStatus('Report copied. Paste it into Codex and send.');
      if (shellPlatform() === 'android') window.location.assign(codex);
      else window.open(codex, '_blank', 'noopener,noreferrer');
    } catch {
      setManual(prompt);
      setStatus('Clipboard unavailable. Copy the report below and paste it into Codex.');
    }
  };
  return <section className="card diagnostics" aria-labelledby="logs-title">
    <div className="card__head">
      <h2 id="logs-title">Live logs</h2>
      <button className="iconbtn" type="button" aria-label="Copy logs" title="Copy all logs from the last 24 hours"
        disabled={!events.length} onClick={() => void copyLogs()}><Glyph name="copy" size={16} /></button>
      <button type="button" className="push" onClick={() => { liveLog.clear(); setManual(''); setStatus('Log cleared.'); }}>Clear logs</button>
    </div>
    <span role="status">{status}</span>
    {manual && <textarea aria-label="Report to copy" readOnly rows={5} value={manual} onFocus={e => e.target.select()} />}
    <p>Last 24 hours on this device · {events.length} events, newest first (UTC). No song names, links or account details. Discovery shows songs, target, pass and failed sources. Sources-failed counts rate limits, access denials, network errors and other failures.</p>
    {(window.AirwaveNative?.docker || window.AirwaveNative?.desktopHub || window.AirwaveNative?.hubAvailable?.()) &&
      <p>{window.AirwaveNative.docker ? 'This browser shares new diagnostic events with the server.' : 'Linked devices share diagnostic events during automatic sync.'} Admins can view and export them for 24 hours. Clearing this log only clears this device.</p>}
    <pre aria-label="Live events" tabIndex={0}>{events.length ? logText(events,visible) : 'Waiting for events…'}</pre>
    {events.length > visible && <button className="push" onClick={() => setVisible(n => n + 500)}>Show older events</button>}
    {send && <details open={!!env || undefined}>
      <summary>Direct submission to Codex Cloud</summary>
      <p>Sign in with the npm Codex CLI. Enter the environment ID for jyoung2000/iPlay. Sending creates a task using your Codex account.</p>
      <label>Codex environment ID
        <input value={env} maxLength={128} autoComplete="off" onChange={e => {
          const value = e.target.value.trim();
          setEnv(value);
          try { localStorage.setItem(key, value); } catch { setStatus('Environment ID saved for this session only.'); }
        }} />
      </label>
    </details>}
    <p>{direct ? 'Send shares the latest 200 events and the app version with Codex. Export includes the full day.' : 'Copy the report, then paste it into Codex to request a fix.'}</p>
    <div className="diagnostics__actions">
      {window.AirwaveNative?.docker && <button className="push" type="button" onClick={() => void copyLogs(true)}>Copy playback details</button>}
      <button className="push" type="button" onClick={exportLog}>Export logs</button>
      <button className="push push--default" type="button" disabled={busy || !events.length || (direct && !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/.test(env))} onClick={submit}>
        {direct ? 'Send to Codex for a fix' : 'Copy and open Codex'}
      </button>
      {direct && <button className="push" type="button" disabled={busy || !events.length} onClick={copyAndOpen}>Copy and open Codex</button>}
    </div>
    {status.includes('Codex') && <a href={codex} target="_blank" rel="noopener noreferrer">Open ChatGPT Codex</a>}
  </section>;
}
