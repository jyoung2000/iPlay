/**
 * START-FAST-001 (owner, 2026-12-05: "the android app has a really slow start up speed"). Where a start spends its
 * time, in one log line per page, so a phone's log names the slow stage instead of leaving it to be guessed.
 * Each mark is the time since the page began, in ms; the line reads `[boot] engine: idb 120, store 480, ... `.
 */
const marks: [string, number][] = [];

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function bootMark(name: string): void {
  if (marks.length < 40) marks.push([name, Math.round(now())]);
}

/** Stretches of 50 ms or more in which this page's thread could not answer anything: `start+length`. */
const stalls: [number, number][] = [];
try {
  if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    const seen = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (stalls.length < 24 && e.startTime < 15_000) stalls.push([Math.round(e.startTime), Math.round(e.duration)]);
    });
    seen.observe({ type: 'longtask', buffered: true });
  }
} catch { /* a page without the observer reports no stalls */ }

export function bootLine(page: string): string {
  const busy = stalls.length ? `; busy ${stalls.map(([at, ms]) => `${at}+${ms}`).join(' ')}` : '';
  return `[boot] ${page}: ${marks.map(([n, t]) => `${n} ${t}`).join(', ')}${busy}`;
}

/** Prints the line once; the Android shells copy the page's console to logcat. */
export function bootReport(page: string): void {
  bootMark('ready');
  console.info(bootLine(page));
}

/** For a page whose last stage (its first painted answer) comes a frame after the mark that ends it. */
export function bootReportSoon(page: string): void {
  const go = () => { bootMark('painted'); console.info(bootLine(page)); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(go, 0));
  else go();
}

/**
 * The first requests a page answered: `path start+length`, so a slow first screen names the request
 * that held it. Printed once: when there are two dozen, or eight seconds after the first, whichever
 * comes sooner. With them, the stalls since the page said it was ready.
 */
const REQUESTS = 24;
const requests: string[] = [];
let requestsPrinted = false;
let requestsTimer = false;
export function bootRequest(path: string, startedAt: number): void {
  if (requestsPrinted) return;
  const t = now();
  if (t > 20_000) { requestsPrinted = true; return; }
  requests.push(`${path.split('?')[0]} ${Math.round(startedAt)}+${Math.round(t - startedAt)}`);
  if (requests.length >= REQUESTS) return bootRequestsReport();
  if (!requestsTimer && typeof setTimeout === 'function') { requestsTimer = true; setTimeout(bootRequestsReport, 8_000); }
}
export function bootRequestsReport(): void {
  if (requestsPrinted) return;
  requestsPrinted = true;
  if (!requests.length) return;
  const ready = marks.find(([n]) => n === 'ready')?.[1] ?? 0;
  const late = stalls.filter(([at, ms]) => at + ms > ready && ready > 0);
  console.info(`[boot] requests: ${requests.join(', ')}${late.length ? `; busy since ready ${late.map(([at, ms]) => `${at}+${ms}`).join(' ')}` : ''}`);
}
export const bootNow = now;

export function bootMarksForTest(): readonly [string, number][] { return marks; }
export function resetBootMarksForTest(): void { marks.length = 0; requests.length = 0; requestsPrinted = false; requestsTimer = false; }
