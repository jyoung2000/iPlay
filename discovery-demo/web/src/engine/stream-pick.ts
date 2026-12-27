/**
 * STREAM-DL-001. Owner: "can we listen to a song while downloading it from source platforms".
 *
 * Whether the player plays the song it was asked for straight from its source while the download
 * runs. The stream and the download race; the first to make the song playable wins:
 *   - nothing streams once the file is here, or where the shell cannot stream (the Android app's
 *     native engine streams for itself), or for a source that offers no single audio file;
 *   - a stream starts while the song's download is running or about to start;
 *   - a stream that has not made a sound yet gives way to a file that lands first;
 *   - a stream that has started keeps playing to the end of the song: swapping to the file then
 *     would restart the song from zero;
 *   - a stream that failed is not tried again for that song; the player waits for the file.
 */
import type { LocalStatus } from './local-audio';
import { urlAllowedFor } from './downloads';

export interface StreamInputs {
  /** The shell serves /stream-audio and this player plays through its own deck. */
  canStream: boolean;
  /** /stream-audio checks the private library before contacting a provider. */
  checksLibrary?: boolean;
  /** The download link the player would fetch (null when there is none yet). */
  source: string | null;
  localStatus: LocalStatus;
  /** The finished file's playable address, once held. */
  localSrc: string | null;
  /** This song's stream so far, if one was chosen. */
  current: { url: string | null; started: boolean; failed: boolean } | null;
}

/** Only links the existing yt-dlp downloader accepts may be sent to the shell's stream endpoint. */
export function streamableSource(source: string | null | undefined): boolean {
  return Boolean(source && urlAllowedFor('yt-dlp', source));
}

export const STREAM_AUDIO_PATH = '/stream-audio';
export const streamAudioUrl = (source: string): string => `${STREAM_AUDIO_PATH}?u=${encodeURIComponent(source)}`;

export function pickStream(i: StreamInputs): string | null {
  if (!i.canStream || i.current?.failed) return null;
  if (i.current?.url && i.current.started) return i.current.url;
  if (!i.source || !streamableSource(i.source)) return null;
  // A held file is 'ready', so this also lets a file that landed first win.
  if (i.localStatus === 'unknown' && i.checksLibrary && !i.localSrc &&
      /^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(i.source)) return streamAudioUrl(i.source);
  if (i.localStatus !== 'running' && i.localStatus !== 'missing') return null;
  return streamAudioUrl(i.source);
}

/**
 * SC-STREAM-001: a SoundCloud song page offers only HLS now (measured: no progressive file on any track), so the
 * single-file attempt above always failed after 4-5 s before HLS was tried. Such a song starts on HLS.
 */
export function hlsFirst(source: string | null | undefined): boolean {
  if (!source || !streamableSource(source)) return false;
  try {
    const u = new URL(source);
    return ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'].includes(u.hostname.toLowerCase()) && u.pathname.split('/').filter(Boolean).length >= 2;
  } catch {
    return false;
  }
}

/** The HLS stream a song starts on (see [hlsFirst]); the page's deck attaches it with startHls. */
export const hlsInfoUrl = (source: string): string => `/hls-info?u=${encodeURIComponent(source)}`;
