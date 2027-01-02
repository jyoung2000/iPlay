import type { Track } from '../api';
import { dl, targetFor, urlAllowedFor } from './downloads';
import { queueAudio } from './queue-audio';
import { readySources } from './ready-source';
import { songSources } from './song-sources';
import { appleBrowser } from './apple-touch';
import { saveAppleMp3, type Mp3Result } from './apple-download';
import { DownloadPaused, downbeatUrl, exportGuard, prepareDownbeat } from './downbeat';

// These are identifiers for files the current library already holds. Never
// send a local file path, signed stream, private sharing URL or bearer token.
function publicSource(raw: string | undefined | null): raw is string {
  if (!raw || !urlAllowedFor('yt-dlp', raw)) return false;
  const u = new URL(raw);
  if (u.port || u.hash) return false;
  if (u.hostname.endsWith('youtube.com')) return u.pathname === '/watch' && /^\?v=[\w-]{11}$/.test(u.search);
  if (u.search) return false;
  if (u.hostname.endsWith('soundcloud.com')) return u.hostname !== 'on.soundcloud.com' && /^\/[\w-]+\/[\w-]+\/?$/.test(u.pathname);
  return true;
}

// A direct recording always wins over a previously resolved queue hint.
// Only use a resolved match for catalogue rows without their own audio URL.
function recordingFor(track: Track, hint: string | null) {
  if (track.provider === 'youtube' || track.provider === 'ytmusic') {
    const key = /^(?:youtube|ytmusic):([\w-]{11})$/.exec(track.key)?.[1];
    const direct = targetFor(track)?.url;
    return (direct && downbeatUrl(direct)) || (track.url && downbeatUrl(track.url)) ||
      (key ? 'https://' + (track.provider === 'youtube' ? 'www' : 'music') + '.youtube.com/watch?v=' + key : null);
  }
  if (String(track.provider) === 'imported' || track.url?.startsWith('imported:')) return null;
  return !targetFor(track) && hint ? downbeatUrl(hint) : null;
}

function entry(track: Track) {
  if (String(track.provider) === 'imported' || track.url?.startsWith('imported:')) {
    return { key: '', url: null, label: 'Local song' };
  }
  const key = /^[\w.:-]{1,512}$/.test(track.key) ? track.key : '';
  const url = [queueAudio.sourceHint(track), songSources.get(track.key), readySources.get(track.key), targetFor(track)?.url].find(publicSource) ?? null;
  const artist = track.artists?.join(', ') || track.artist;
  const label = [track.title, artist].filter(Boolean).join(' — ').slice(0, 200) || 'Song';
  return { key, url, label };
}

async function request(path: '/hub/mp3' | '/hub/queue-zip', body: unknown) {
  const response = await fetch(path, {
    method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-jPlay': window.AirwaveNative?.hubMode ?? 'guest' },
    body: JSON.stringify(body),
  }).catch(() => { throw Error('Could not reach jPlay. Check your connection and try again.'); });
  if (response.status === 404) throw Error(path === '/hub/mp3'
    ? 'Wait for this song to finish caching in jPlay, then try again.'
    : 'No songs are ready yet. Wait for the queue to preload, then try again.');
  if (response.status === 429) throw Error('The converter is busy. Try again shortly.');
  if (!response.ok) throw Error(path === '/hub/mp3' ? 'Could not prepare this MP3.' : 'Could not prepare this ZIP.');
  return response;
}

function save(href: string, name: string) {
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  link.referrerPolicy = 'no-referrer';
  document.body.append(link);
  try { link.click(); } finally { link.remove(); }
}

function mp3Name(label:string) {
  const safe = label.normalize().replace(/[^\p{L}\p{M}\p{N} _.,()—-]+/gu,' ').replace(/\s+/g,' ')
    .replace(/^[ .]+/,'').replace(/\.mp3$/i,'');
  // Files limits path components in bytes. Never truncate inside a codepoint.
  const encoder = new TextEncoder();
  let name = '', bytes = 0;
  for (const point of safe) {
    bytes += encoder.encode(point).length;
    if (bytes > 240 || name.length + point.length > 155) break;
    name += point;
  }
  return (name.replace(/[ .]+$/,'') || 'Song') + '.mp3';
}

export async function downloadMp3(track: Track): Promise<Mp3Result> {
  const item = entry(track);
  // A selected YouTube recording supplies its own ID. A stale source hint
  // for an older queue row must never replace it on a manual download.
  const recording = recordingFor(track, item.url);
  if (recording && window.AirwaveNative?.docker) return saveDownbeat(recording, item.label);
  const res = await request('/hub/mp3', item);
  return saveMp3(res, item.label);
}

export async function saveDownbeat(input: string, title?: string, signal?: AbortSignal): Promise<Mp3Result> {
  const { url, label, check } = await prepareDownbeat(input, title, signal);
  check();
  if (!window.AirwaveNative?.docker) {
    const output = await dl.exportAudio(false, [{url, title:label, artist:'', n:1}], 1, 'downbeat');
    if (output.cancelled) return 'cancelled';
    if (output.saved !== 1) throw Error('Could not save this MP3. Check the destination and free space.');
    return 'sent';
  }
  const res = await request('/hub/mp3', {url,label,source:'downbeat'});
  return saveMp3(res, label, check);
}

async function saveMp3(res: Response, label: string, check?: () => void): Promise<Mp3Result> {
  if (!/^audio\/mpeg(?:\s*;|$)/i.test(res.headers.get('Content-Type') ?? '')) throw Error('Could not prepare this MP3.');
  const blob = await res.blob();
  check?.();
  if (!blob.size) throw Error('The MP3 was empty. Please try again.');
  const name = mp3Name(label);
  const appleFile = appleBrowser() ? new File([blob],name,{type:'audio/mpeg'}) : null;
  const href = URL.createObjectURL(appleFile ?? blob);
  let result: Mp3Result = 'cancelled';
  try {
    if (appleFile) result = await saveAppleMp3(appleFile,href);
    else { save(href,name); result = 'sent'; }
    return result;
  } finally {
    if (result === 'sent') window.setTimeout(() => URL.revokeObjectURL(href), 60000);
    else URL.revokeObjectURL(href);
  }
}

export type QueueExportOptions = {
  signal?: AbortSignal;
  progress?: (done: number, total: number) => void;
  unavailable?: (rows: string[]) => void;
};

export async function exportQueueAudio(tracks: Track[], zip: boolean, options: QueueExportOptions = {}) {
  if (!tracks.length) throw Error('The now playing queue is empty.');
  if (tracks.length > 10000) throw Error('Choose a queue of 10,000 songs or fewer to download a ZIP.');
  const check = exportGuard(options.signal);
  check();
  const rows = readySources.withSnapshot(() => tracks.map(track => {
    const item = entry(track);
    const recording = recordingFor(track, item.url);
    return { track, item, recording, local: recording ? null : queueAudio.readyUrl(track) };
  }));
  if (!zip && rows[0]!.recording) {
    const row = rows[0]!;
    const result = await saveDownbeat(row.recording!, row.item.label, options.signal);
    return result === 'cancelled' ? 'Export cancelled.' : result === 'shared' ? 'MP3 shared.'
      : window.AirwaveNative?.docker ? 'MP3 sent to your browser.' : 'MP3 saved.';
  }
  // Snapshot every visible row, independent of the preload window. One job
  // per recording, even when several positions use different watch hosts.
  const resolved = new Map<string, {url: string | null; reason?: string}>();
  const missing: string[] = [];
  const total = rows.filter(row => row.recording).length;
  let done = 0, paused: DownloadPaused | undefined;
  for (const [i,row] of rows.entries()) {
    if (!row.recording) continue;
    check();
    options.progress?.(done, total);
    const id = row.recording.slice(-11);
    let result = resolved.get(id);
    if (!result) {
      try {
        const audio = await prepareDownbeat(row.recording, row.item.label, options.signal, paused);
        result = { url: audio.url };
      } catch (error) {
        check();
        if (error instanceof DownloadPaused) paused = error;
        result = { url: null, reason: (error as Error).message };
      }
      check();
      resolved.set(id,result);
    }
    // Never let a stale server key supply another recording for a failed ID.
    row.item = { ...row.item, url: result.url };
    row.local = result.url;
    if (result.reason) missing.push((i+1) + '. ' + row.item.label + ' — ' + result.reason);
    done++;
  }
  check();
  if (total) options.progress?.(done,total);
  if (missing.length) {
    options.unavailable?.(missing);
    if (missing.length === tracks.length) throw Error(paused?.message || 'No YouTube recordings could be downloaded.');
  }
  check();
  if (!window.AirwaveNative?.docker) {
    // Pass only references to files held locally. The shell rechecks these
    // identifiers against its own cache before opening the save dialog.
    const songs = rows.flatMap(({track, local: url}, i) => {
      return url ? [{url, title: track.title, artist: track.artists?.join(', ') || track.artist || '', n:i+1}] : [];
    });
    if (!songs.length) throw Error('No local audio is ready. Keep the music offline first, then retry.');
    const result = await dl.exportAudio(zip,songs,tracks.length);
    if (result.cancelled) return 'Export cancelled.';
    if (!result.saved) throw Error('Could not export the local music. Check available storage and try again.');
    if (!zip) return 'MP3 saved.';
    return result.saved === tracks.length ? 'Queue ZIP saved.'
      : 'Saved ' + result.saved + ' of ' + tracks.length + ' songs. Keep missing songs offline and retry to include them.';
  }
  if (!zip) {
    const result = await downloadMp3(tracks[0]!);
    return result==='cancelled' ? 'Export cancelled.' : result==='shared' ? 'MP3 shared.' : 'MP3 sent to your browser.';
  }
  const res = await request('/hub/queue-zip', { tracks: rows.map(row => row.recording
    ? { ...row.item, source: 'downbeat' } : row.item) });
  const info = await res.json().catch(() => null);
  check();
  if (typeof info?.download !== 'string' || !/^\/hub\/queue-zip\/[A-Za-z0-9_-]{43}$/.test(info.download) ||
    info.total !== tracks.length || !Number.isInteger(info.available) || info.available < 1 || info.available > info.total) {
    throw Error('Could not prepare this ZIP.');
  }
  // Stream the archive straight to the browser, even for a multi-GB queue.
  save(info.download, 'jPlay-now-playing.zip');
  const skipped = info.total - info.available;
  return skipped
    ? 'Downloading ' + info.available + ' of ' + info.total + ' songs. ' + skipped + ' skipped. Check the ZIP list and retry after preloading.'
    : 'Queue ZIP sent to your browser.';
}
