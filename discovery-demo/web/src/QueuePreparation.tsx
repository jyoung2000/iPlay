import { useEffect } from 'react';
import type { Track } from './api';
import { downloadsAvailable } from './engine/downloads';
import { queueAudio } from './engine/queue-audio';
import { parallelRange, type PreloadSetting } from './engine/queue-controls';
import { shellPlatform } from './engine/shell';

/** Fetch the selected preload count before Play; only deck audio becomes an in-memory Blob. */
export function QueuePreparation({ tracks, parallel, preload }: {
  tracks: Track[];
  /** 0 or absent = this device's own default (see parallelRange), stated to the shell explicitly. */
  parallel?: number;
  preload?: PreloadSetting;
}) {
  const enabled = downloadsAvailable();
  // PARALLEL-STATE-001: an unset setting is the device's default, and the shell is told the number either
  // way. This page's loader defaults to two slots while a phone's shell defaults to one, so leaving the
  // value unstated left the phone preloading a single song at a time behind a slider that read two.
  const slots = parallel && parallel > 0 ? parallel : parallelRange(shellPlatform()).def;
  useEffect(() => {
    queueAudio.update(enabled ? tracks : []);
  }, [enabled, tracks]);
  useEffect(() => {
    // Settings arrive after the first paint, so the limits are applied when they land.
    void queueAudio.limits({ parallel: slots, ...(preload ? { preload } : {}) }).catch(() => undefined);
  }, [slots, preload?.target, preload?.count]);
  useEffect(() => {
    const online = () => queueAudio.retryFailed();
    window.addEventListener('online', online);
    return () => { window.removeEventListener('online', online); queueAudio.update([]); };
  }, []);
  // DISCOVER-TIDY-001 (owner, 2026-11-19): the count shows once, as the small line above the Now playing queue
  // (ListLoadedNote). This keeps preparing the songs and draws nothing above the player.
  return null;
}
