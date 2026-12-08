/**
 * SPEAKER-QUIET-002 (owner, 2026-12-08): "Add a toggle button for the 95% volume reduction when playing from speakers".
 * SPEAKER-QUIET-001 plays the Android phone's own speaker 95% quieter; this is the listener's switch for it. On by
 * default, remembered on the device, and sent to the native engine (Player.tsx), which also saves it so a car that
 * starts the app with no phone page open obeys it. Only a saved `false` turns it off.
 */
const KEY = 'airwave.speakerQuiet';
type Listener = () => void;

function load(): boolean {
  try { return window.localStorage.getItem(KEY) !== 'false'; } catch { return true; }
}
let on = load();
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

export const speakerQuietStore = {
  subscribe(l: Listener): () => void { listeners.add(l); return () => listeners.delete(l); },
  /** True while the phone's own speaker plays 95% quieter. */
  on: (): boolean => on,
  set(next: boolean): void {
    if (next === on) return;
    on = next;
    try { window.localStorage.setItem(KEY, String(next)); } catch { /* private mode: the choice just is not remembered */ }
    emit();
  },
  /** Settings' Reset: back to on, the owner's default. */
  reset(): void {
    try { window.localStorage.removeItem(KEY); } catch { /* private mode */ }
    if (!on) { on = true; emit(); }
  },
  /** Read the saved choice again (tests, and a page that wakes after storage changed). */
  reload(): void {
    const next = load();
    if (next !== on) { on = next; emit(); }
  },
};
