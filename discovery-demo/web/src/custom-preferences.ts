import { CUSTOM_MAX_SONGS, normaliseCriteria, type CustomCriteria } from './engine/custom-discovery';

export const CUSTOM_KEY = 'jplay.custom-discovery';

// The main screen checks for custom choices on every queue update. Parse
// only when the saved selection changes, including edits in another tab.
let saved: {raw:string; criteria:CustomCriteria}|undefined;
export function readCustom(defaults: { count: number; adventurous: number; era?: number }): CustomCriteria {
  try {
    const raw = window.localStorage.getItem(CUSTOM_KEY);
    if (raw) {
      if(saved?.raw!==raw)saved={raw,criteria:normaliseCriteria(JSON.parse(raw))};
      return saved.criteria;
    }
    saved=undefined;
  } catch { /* fall through to the defaults */ }
  return normaliseCriteria({ count: Math.min(CUSTOM_MAX_SONGS, defaults.count), adventurous: defaults.adventurous, era: defaults.era ?? 0 });
}
