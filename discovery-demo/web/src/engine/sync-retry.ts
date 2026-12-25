// The service can finish an exchange after the foreground bridge times out.
// Retry through the normal sync owner, which re-reads the durable cursor and
// checks the pairing and automatic-sync preference before sending anything.
const delays = [2000, 5000, 15000];

function transient(error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  const status = Number(/\bHTTP (\d{3})\b/.exec(reason)?.[1] ?? (error as {status?: number})?.status);
  return [408, 502, 503, 504].includes(status) ||
    /timed? ?out|network|failed to fetch|connection|did not answer|unavailable/i.test(reason);
}

// The Android service can still be starting when the page asks for /last.
// A 404 means there is no saved result. Only retry a transient read failure.
export async function readQueueOnLaunch<T>(read: () => Promise<T>) {
  try { return await read(); }
  catch (error) {
    if (!transient(error)) throw error;
    await new Promise(resolve => setTimeout(resolve, delays[0]));
    return read();
  }
}

export class SyncRetry {
  private attempt = 0;
  private timer?: ReturnType<typeof setTimeout>;

  cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  reset() {
    this.cancel();
    this.attempt = 0;
  }

  schedule(error: unknown, run: () => void) {
    const delay = delays[this.attempt];
    if (delay === undefined || this.timer !== undefined) return;
    if (error && !transient(error)) return;
    this.attempt++;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      run();
    }, delay);
  }
}
