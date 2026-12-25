import type { Settings } from '../api';

const key = 'jplay.pending-discovery-dials';
const names = ['adventurous', 'newness', 'popularity'] as const;
type Dials = Partial<Pick<Settings, typeof names[number]>>;
export const DEFAULT_DIALS = { adventurous: 1, popularity: 0.5, newness: 0.5 } as const;
/** The Reset control puts all three discovery sliders back to their midpoint. */
export const RESET_DIALS = { adventurous: 0.5, popularity: 0.5, newness: 0.5 } as const;

// Only outstanding writes belong here. Once acknowledged, the shared settings store
// is authoritative, including changes made from the car or an imported profile.
export function pendingDials(): Dials {
  const dials: Dials = {};
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '{}');
    for (const name of names) {
      const value = data?.[name];
      if (Number.isFinite(value) && value >= 0 && value <= 1) dials[name] = value;
    }
  } catch { /* use the last committed settings */ }
  return dials;
}

export function rememberDials(patch: Dials, acknowledged = false) {
  if (!names.some(name => name in patch)) return;
  const dials = pendingDials();
  for (const name of names) {
    const value = patch[name];
    if (value === undefined) continue;
    if (!acknowledged) dials[name] = value;
    else if (dials[name] === value) delete dials[name];
  }
  try {
    if (Object.keys(dials).length) localStorage.setItem(key, JSON.stringify(dials));
    else localStorage.removeItem(key);
  } catch { /* the normal settings write still runs */ }
}

export async function recoverDials(read: () => Promise<Settings>, save: (patch: Dials) => Promise<Settings>) {
  const patch = pendingDials();
  if (!Object.keys(patch).length) return read();
  try {
    const saved = await save(patch);
    rememberDials(patch, true);
    return saved;
  } catch { return read(); }
}
