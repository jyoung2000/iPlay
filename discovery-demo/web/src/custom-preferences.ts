import { CUSTOM_MAX_SONGS, normaliseCriteria, type CustomCriteria } from './engine/custom-discovery';

export const CUSTOM_KEY = 'jplay.custom-discovery';

export function readCustom(defaults: { count: number; adventurous: number; era?: number }): CustomCriteria {
  try {
    const raw = window.localStorage.getItem(CUSTOM_KEY);
    if (raw) return normaliseCriteria(JSON.parse(raw));
  } catch { /* fall through to the defaults */ }
  return normaliseCriteria({ count: Math.min(CUSTOM_MAX_SONGS, defaults.count), adventurous: defaults.adventurous, era: defaults.era ?? 0 });
}
