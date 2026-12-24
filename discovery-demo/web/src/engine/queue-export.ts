import type { Track } from '../api';
import { dl, targetFor, urlAllowedFor } from './downloads';
import { queueAudio } from './queue-audio';
import { readySources } from './ready-source';
import { songSources } from './song-sources';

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

export async function downloadMp3(track: Track) {
  const item = entry(track);
  const res = await request('/hub/mp3', item);
  if (!/^audio\/mpeg(?:\s*;|$)/i.test(res.headers.get('Content-Type') ?? '')) throw Error('Could not prepare this MP3.');
  const blob = await res.blob();
  if (!blob.size) throw Error('The MP3 was empty. Please try again.');
  const href = URL.createObjectURL(blob);
  const name = item.label.replace(/[^\p{L}\p{N} _.,()—-]/gu, ' ').slice(0, 155).trim() || 'Song';
  try { save(href, name + '.mp3'); }
  finally { window.setTimeout(() => URL.revokeObjectURL(href), 60000); }
}

export async function exportQueueAudio(tracks: Track[], zip: boolean) {
  if (!tracks.length) throw Error('The now playing queue is empty.');
  if (tracks.length > 10000) throw Error('Choose a queue of 10,000 songs or fewer to download a ZIP.');
  if (!window.AirwaveNative?.docker) {
    // Pass only references to files held locally. The shell rechecks these
    // identifiers against its own cache before opening the save dialog.
    const songs = tracks.flatMap((track, i) => {
      const url = queueAudio.readyUrl(track);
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
    await downloadMp3(tracks[0]!);
    return 'MP3 sent to your browser.';
  }
  const res = await request('/hub/queue-zip', { tracks: tracks.map(entry) });
  const info = await res.json().catch(() => null);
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
