// Forward only newly created, fixed-vocabulary events. The local archive is
// deliberately never read here. A link or account change discards the batch.
let record: ((line: string) => void) | undefined;
let pending: string[] = [];
let library = '';

export function recordDiagnostic(line: string) { record?.(line); }
export function clearPendingDiagnostics() { pending = []; }

export type LinkedDiagnostics = { library: string; events: string[] };
export function takeSyncDiagnostics(): LinkedDiagnostics | undefined {
  if (library && pending.length) return { library, events: pending.splice(0) };
}

export function relayDiagnostics(linkedLibrary: string) {
  const shell = window.AirwaveNative;
  const mode = shell?.docker ? shell.hubMode : undefined;
  if (!mode && (!linkedLibrary || !shell || shell.docker)) return;
  library = mode ? '' : linkedLibrary;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  const active = () => record === append && shell?.hubMode === mode;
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
    try {
      // Keep the browser relay independent from playback and sync. Failures
      // here must never generate new diagnostics or reload a listener's page.
      await fetch('/hub/diagnostics', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
        headers: { 'Content-Type':'application/json', 'X-jPlay':mode },
        body: JSON.stringify({events:pending.splice(0)}), keepalive:document.hidden,
        signal: controller.signal,
      });
    } catch { /* Best effort. The full local log remains available. */ }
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
