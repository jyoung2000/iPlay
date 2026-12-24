// Forward only newly created, fixed-vocabulary events. The local archive is
// deliberately never read here. A link or account change discards the batch.
let record: ((line: string) => void) | undefined;
let pending: string[] = [];
let library = '';
let playbackDelivery = 'No playback batch sent';

export function playbackReportStatus() {
  return pending.some(line=>line.includes(' playback ')) ? 'Playback events queued' : playbackDelivery;
}

export function recordDiagnostic(line: string) { record?.(line); }
export function clearPendingDiagnostics() { pending = []; playbackDelivery = 'No playback batch sent'; }

export type LinkedDiagnostics = { library: string; events: string[] };
export function takeSyncDiagnostics(): LinkedDiagnostics | undefined {
  if (library && pending.length) return { library, events: pending.splice(0) };
}

export function relayDiagnostics(linkedLibrary: string) {
  const shell = window.AirwaveNative;
  const mode = shell?.docker ? shell.hubMode : undefined;
  const stamp = mode && document.querySelector<HTMLScriptElement>('script[data-session][data-mode]')?.dataset.session;
  if (!mode && (!linkedLibrary || !shell || shell.docker)) return;
  library = mode ? '' : linkedLibrary;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  const active = () => record === append && shell?.hubMode === mode && !shell?.changingSession;
  function schedule() {
    if (mode && !timer && !sending) timer = setTimeout(flush, 3000);
  }
  function append(line: string) {
    if (!active()) return;
    if (pending.length >= 50) pending.shift();
    pending.push(line);
    schedule();
  }
  async function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!mode || !active() || sending || !pending.length) return;
    sending = true;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 10000);
    const events=pending.splice(0);
    const playback=events.some(line=>line.includes(' playback '));
    if(playback) playbackDelivery = 'Sending playback events';
    try {
      // Keep the browser relay independent from playback and sync. Failures
      // here must never generate new diagnostics or reload a listener's page.
      // Match the bridge's default fetch mode so WebKit sends the Origin
      // for the POST even on a page with a no-referrer policy.
      const response=await fetch('/hub/diagnostics', {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache:'no-store',
        headers: { 'Content-Type':'application/json', 'X-jPlay':mode, ...(stamp ? {'X-jPlay-Page':stamp} : {}) },
        body: JSON.stringify({events}), keepalive:document.hidden,
        signal: controller.signal,
      });
      if(playback && active()) playbackDelivery = 'Playback report HTTP '+response.status;
    } catch {
      if(playback && active()) playbackDelivery = controller.signal.aborted ? 'Playback report timed out' : 'Playback report network error';
    }
    finally {
      clearTimeout(deadline);
      sending = false;
      if (active() && pending.length) schedule();
    }
  }
  const hide = () => { if (document.hidden) void flush(); };
  record = append;
  if (mode) document.addEventListener('visibilitychange', hide);
  return () => {
    document.removeEventListener('visibilitychange', hide);
    clearTimeout(timer);
    if (record === append) {
      record = undefined;
      library = '';
      clearPendingDiagnostics();
    }
  };
}
