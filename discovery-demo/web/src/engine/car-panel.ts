import { api, type Settings, type Track } from '../api';
import { dl, hubRequest } from './downloads';
import { algorithmLabel, allAlgorithms, findAlgorithm } from './algorithms';
import { phoneProfile } from './phone-profile';
import { recentPlays } from './listening-history';
import { decodeCarAlbumId, decodePlaylistMediaId, songFromTrack } from './media-native';
import { RESET_DIALS } from './dial-recovery';
import { listeningId } from './session';
import { writePlays } from './session-state';
import { clearResume } from './resume';

export interface PanelActions {
  resolvePick?: (key: string) => Promise<Track | null>;
  preparePick?: (t: Track) => void;
  save?: (patch: Partial<Settings>) => Promise<unknown>;
  selectAlgorithm?: (id: string) => Promise<void>;
  onChange?: () => void;
  mood?: (patch: Parameters<typeof api.setMoodManual>[0]) => Promise<unknown>;
  clear?: (idle?: boolean) => Promise<unknown>;
}

async function linkedName() {
  // Android answers info from local preferences, even without a network.
  if (typeof window === 'undefined' || !window.AirwaveNative?.hubAvailable?.()) return;
  const link = await hubRequest<{connected:boolean; library?:string}>('info').catch(() => null);
  if (link?.connected) return phoneProfile(link.library)?.name;
}

export async function carPanel(action: string, actions: PanelActions = {}, pick?: { key: string; after: string | null; track?: Track }) {
  if (action === 'queue-pick' && pick) {
    const { saveCarPick } = await import('./car-picks');
    await saveCarPick(pick.key, pick.after, pick.track, actions.resolvePick, actions.preparePick);
    return { queued: true };
  }
  const grid = /^(quick|starred)(-refresh)?$/.exec(action);
  if (grid) return (await import('./car-picks')).carPicks(grid[1] as 'quick' | 'starred', !!grid[2]);
  if (action === 'history') {
    const plays = recentPlays((await dl.listeningHistory(false)).plays);
    const keys = plays.flatMap(p => p.id ? [decodePlaylistMediaId(p.id)?.key ?? decodeCarAlbumId(p.id)?.key ?? p.id] : []);
    const { tracks } = await api.historyQueue(keys);
    return { songs: tracks.map(t => songFromTrack(t, false)) };
  }
  const dial = /^(adventurous|popularity|newness)\/(100|[1-9]0|0)$/.exec(action);
  const save = actions.save ?? api.putSettings;
  const mood = actions.mood ?? api.setMoodManual;
  const selection = action.startsWith('algorithm/') ? action.slice('algorithm/'.length) : null;
  if (selection !== null) {
    // A cached car menu can outlive a deletion or an account change.
    const current = await api.settings();
    if (!allAlgorithms(current.algorithms ?? []).some(a => a.id === selection)) throw new Error('Algorithm unavailable');
    if (selection !== current.active_algorithm) {
      if (actions.selectAlgorithm) await actions.selectAlgorithm(selection);
      else await save({ active_algorithm: selection });
    }
  } else if (dial) await save({ [dial[1]!]: Number(dial[2]) / 100 });
  else if (action === 'reset') await save(RESET_DIALS);
  else if (action === 'lock' || action === 'unlock') await mood({ locked: action === 'lock' });
  else if (action === 'clear-mood') await mood({ genres: [], blank: true, locked: false });
  else if (action === 'clear-queue' || action === 'idle-refresh') {
    const idle = action === 'idle-refresh';
    if (idle && (!window.AirwaveNative?.sessionDue?.() || window.AirwaveNative.musicPaused?.())) throw new Error('Session active');
    if (actions.clear) await actions.clear(idle);
    else await api.clearQueue(idle);
    if (idle) {
      clearResume();
      listeningId(true);
      writePlays(localStorage, {});
      return { cleared: true, fresh: true };
    }
    return { cleared: true };
  } else if (action !== 'read') throw new Error('Unknown car control');
  if (action !== 'read') actions.onChange?.();
  const [s, m, name] = await Promise.all([api.settings(), api.moodManual().catch(() => null), linkedName()]);
  const active = findAlgorithm(s.algorithms ?? [], s.active_algorithm);
  if (selection !== null && active.id !== selection) throw new Error('Algorithm change was not saved');
  return {
    changed: action !== 'read',
    algorithms: allAlgorithms(s.algorithms ?? []).map(a => ({ id:a.id, name:algorithmLabel(a, name), active:a.id === active.id })),
    adventurous: s.adventurous, popularity: s.popularity, newness: s.newness,
    locked: m?.locked, following: s.mood_queue !== false,
    leading: m ? (m.genres.length ? m.genres.map(g => g.label) : m.leading).slice(0, 4) : [],
  };
}
