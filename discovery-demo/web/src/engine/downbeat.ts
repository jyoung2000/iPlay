import { dl } from './downloads';

/** Discard playlist context, timestamps and share tokens before crossing a bridge. */
export function downbeatUrl(input: string): string | null {
  const raw = input.trim();
  if (raw.length > 2048 || /[\s\\\x00-\x1f]/.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const short = u.hostname === 'youtu.be' || u.hostname === 'www.youtu.be';
    if (!short && !['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com'].includes(u.hostname)) return null;
    const ids = u.searchParams.getAll('v');
    const id = short ? u.pathname.slice(1) : u.pathname === '/watch' && ids.length === 1 ? ids[0]
      : /^\/(?:shorts|live|embed)\/([\w-]{11})\/?$/.exec(u.pathname)?.[1];
    if (!id || !/^[\w-]{11}$/.test(id) || ((short || u.pathname !== '/watch') && ids.length)) return null;
    return (u.hostname === 'music.youtube.com' ? 'https://music.youtube.com/watch?v=' : 'https://www.youtube.com/watch?v=') + id;
  } catch { return null; }
}

/** Capture once for the entire export, including any wait for the ZIP ticket. */
export function exportGuard(signal?: AbortSignal) {
  const bridge = window.AirwaveNative;
  const library = () => bridge?.localMusicScope ?? bridge?.libraryScope?.();
  const scope = library(), mode = bridge?.hubMode;
  return () => {
    signal?.throwIfAborted();
    if (!bridge || window.AirwaveNative !== bridge || bridge.changingSession || mode !== bridge.hubMode ||
        scope !== library()) throw Error('Library changed. Start the download again.');
  };
}

export class DownloadPaused extends Error {}

/** Preserve the original stream in the queue cache. The explicit save uses the
 * same local-only MP3 exporters as the rest of jPlay, including the OS picker. */
export async function prepareDownbeat(input: string, title?: string, signal?: AbortSignal, paused?: DownloadPaused) {
  const url = downbeatUrl(input);
  if (!url) throw Error('Paste a link to one YouTube or YouTube Music recording.');
  const check = exportGuard(signal);
  check();
  const id = url.slice(-11);
  const aliases = [...new Set([url, 'https://music.youtube.com/watch?v='+id, 'https://www.youtube.com/watch?v='+id,
    'https://youtube.com/watch?v='+id, 'https://m.youtube.com/watch?v='+id, 'https://youtu.be/'+id])];
  const fallback = 'YouTube ' + id;
  try {
    const {items} = await dl.localBatch(aliases);
    check();
    const existing = aliases.find(u => items[u]?.kept || items[u]?.cached);
    if (!existing && paused) throw paused;
    const key = existing ?? url;
    if (!existing) await dl.downbeat(url, title || fallback);
    // Only poll local file status. Never retry a provider request on a timer.
    const deadline = Date.now() + 30 * 60_000;
    for (;;) {
      check();
      const status = await dl.local(key, 'downbeat');
      check();
      if (status.file && status.file.bytes > 0) {
        const name = status.file.name.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
        const label = title || (name && !/^(?:[0-9a-f-]{32,}|audio|song|\d+)$/i.test(name) ? name : fallback);
        return { url:key, label, check };
      }
      if (!status.running) throw Error(status.error || 'No audio file was saved.');
      if (Date.now() >= deadline) throw Error('Still downloading. Try saving again when the file is ready.');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } catch (error) {
    check();
    if (error instanceof DownloadPaused) throw error;
    const message = error instanceof Error ? error.message : '';
    if ((error as {retryAt?:number})?.retryAt || /429|rate limit|temporarily paused|too many requests|cooldown/i.test(message))
      throw new DownloadPaused('YouTube requests are paused. Try again later.');
    if (/sign in|age.restricted|confirm your age|private video|403/i.test(message))
      throw Error('YouTube requires access to this recording. Downbeat only downloads public audio.');
    if (/cache limit|storage|disk full/i.test(message)) throw new DownloadPaused('Make room in jPlay storage and try again.');
    if (/^Still downloading/.test(message)) throw error;
    throw Error('Could not download this recording. Check its availability and your connection.');
  }
}
