import { useEffect } from 'react';
import type { Track } from './api';
import { downloadsAvailable } from './engine/downloads';
import { queueAudio } from './engine/queue-audio';
import { NEXT_TRACKS, parallelRange, type PreloadSetting } from './engine/queue-controls';
import { preloadAllowed, shellPlatform } from './engine/shell';
import { browserAudio, localLibrary } from './engine/local-audio';
import { readySources } from './engine/ready-source';

/** The server prepares its library. Each browser owns its playable window. */
export function QueuePreparation({ tracks, playingKey, passive, parallel, preload, cacheGb, windowsPreload }: {
  tracks: Track[];
  playingKey?: string | null;
  passive?: boolean;
  windowsPreload?: boolean;
  /** 0 or absent = this device's own default (see parallelRange), stated to the shell explicitly. */
  parallel?: number;
  preload?: PreloadSetting;
  /** The queue-audio storage limit from Settings, in GB. */
  cacheGb?: number;
}) {
  const enabled = downloadsAvailable() && preloadAllowed(windowsPreload);
  // PARALLEL-STATE-001: an unset setting is the device's default, and the shell is told the number either
  // way. This page's loader defaults to two slots while a phone's shell defaults to one, so leaving the
  // value unstated left the phone preloading a single song at a time behind a slider that read two.
  const slots = parallel && parallel > 0 ? parallel : parallelRange(shellPlatform()).def;
  // The current song occupies one slot in the ordered list. Keep the saved
  // bulk preference when it exceeds the 50-song playback reserve.
  const count = preload?.target === 'count' && !preload.shared
    ? Math.max(NEXT_TRACKS + (playingKey ? 1 : 0), preload.count) : preload?.count;
  useEffect(() => {
    if (enabled) queueAudio.update(tracks);
    else queueAudio.update([], { stopAutomatic: true });
  }, [enabled, tracks]);
  useEffect(() => {
    if (!window.AirwaveNative?.docker) return;
    const connection = (navigator as Navigator & {connection?: EventTarget & {saveData?: boolean}}).connection;
    const refresh = () => {
      const urls: string[] = [];
      let playing: string | null = null;
      if (enabled && !connection?.saveData) readySources.withSnapshot(() => {
        // Slice before looking for files. A later hit cannot fill a hole
        // in the ordered window or displace the actual successor.
        const limit = preload?.shared ? count : NEXT_TRACKS + (playingKey ? 1 : 0);
        for (const track of tracks.slice(0, limit)) {
          const url = queueAudio.readyUrl(track);
          if (!url || url.startsWith('imported:') || !localLibrary.verified(url)) continue;
          urls.push(url);
          if (track.key === playingKey && !passive) playing = url;
        }
      });
      browserAudio.plan(urls, cacheGb ?? 1, playing);
    };
    const off = [queueAudio.subscribe(refresh), localLibrary.subscribe(refresh)];
    connection?.addEventListener('change', refresh);
    refresh();
    return () => {
      off.forEach(stop => stop());
      connection?.removeEventListener('change', refresh);
    };
  }, [tracks, playingKey, passive, cacheGb, enabled, count, preload?.shared]);
  useEffect(() => () => {
    if (window.AirwaveNative?.docker) browserAudio.plan([], 0);
  }, []);
  useEffect(() => {
    // Settings arrive after the first paint, so the limits are applied when they land.
    void queueAudio.limits({ parallel: slots, ...(preload ? { preload: {...preload, count: count!} } : {}) }).catch(() => undefined);
  }, [slots, preload?.target, count, preload?.shared]);
  useEffect(() => {
    // QUEUE-CACHE-LIMIT-001 (owner, 2026-12-09): the queue-audio storage limit is a Settings value, so it reaches
    // the shell as soon as the app knows it — with nothing playing as much as while a song plays. Measured before
    // this: raising it left the shell at its old size while the queue preloaded, so songs were refused as "Cache
    // full · Raise the cache limit" even after it had been raised. A size names no decks, so the player's own
    // protection of the live decks is untouched.
    if (cacheGb === undefined) return;
    void queueAudio.protect(cacheGb).catch(() => undefined);
  }, [cacheGb]);
  useEffect(() => {
    const online = () => {
      queueAudio.retryFailed();
      if (enabled && window.AirwaveNative?.docker) browserAudio.online();
    };
    // WebKit can freeze pending status requests when leaving a guest tab.
    // Returning to it doesn't necessarily generate an online event.
    const resume = () => {
      if (enabled && !document.hidden && window.AirwaveNative?.hubMode==='guest') online();
    };
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [enabled]);
  useEffect(() => () => queueAudio.update([]), []);
  // DISCOVER-TIDY-001 (owner, 2026-11-19): the count shows once, as the small line above the Now playing queue
  // (ListLoadedNote). This keeps preparing the songs and draws nothing above the player.
  return null;
}
