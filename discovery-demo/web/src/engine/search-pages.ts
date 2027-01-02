import { Cancelled, CancelToken, FetchError } from './net';

interface PendingPage<T> {
  token: CancelToken;
  result: Promise<T>;
  listeners: number;
}

/** One transport owner per active page, scoped to a single provider instance.
 * Each caller can leave independently. Only the owner charges the transfer. */
export class SearchPages<T> {
  private readonly pending = new Map<string, PendingPage<T>>();

  async get(key: string, listener: CancelToken | undefined, joinTimeout: number,
            load: (token: CancelToken) => Promise<T>): Promise<T> {
    listener?.check();
    let page = this.pending.get(key);
    const joined = !!page;
    if (!page) {
      const token = new CancelToken();
      page = { token, result: load(token), listeners: 0 };
      this.pending.set(key, page);
    }
    page.listeners++;
    const current = page;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const leave = (cancel: boolean) => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      if (--current.listeners === 0) {
        this.pending.delete(key);
        if (cancel) current.token.cancel();
      }
    };
    let abort: () => void;
    try {
      return await new Promise<T>((resolve, reject) => {
        abort = () => {
          leave(true);
          reject(new Cancelled(listener?.reason));
        };
        listener?.signal.addEventListener('abort', abort, { once: true });
        if (joined && joinTimeout > 0) {
          timer = setTimeout(() => {
            leave(true);
            reject(new FetchError('Search timed out'));
          }, joinTimeout);
        }
        current.result.then(resolve, reject);
      });
    } finally {
      listener?.signal.removeEventListener('abort', abort!);
      leave(false);
    }
  }
}
