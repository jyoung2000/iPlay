/**
 * SPEAKER-SILENT-001 (owner, 2026-12-08): "give a check box to have the app play music at 0% volume when on speakers
 * and not connected to headphones, USB c audio, bluetooth audio, or Android auto".
 *
 * The second switch beside SPEAKER-QUIET-002's 95% one: nothing at all out of the phone's own speaker. OFF by
 * default -- only a saved `true` turns it on, so no one is silenced by surprise -- remembered on the device, and sent
 * to the native engine (Player.tsx), which also saves it so a car that starts the app with no phone page open obeys
 * it. When both switches are on this one wins: silence is what was asked for, not 5%.
 */
const KEY = 'airwave.speakerSilent';
type Listener = () => void;

function load(): boolean {
  try { return window.localStorage.getItem(KEY) === 'true'; } catch { return false; }
}
let on = load();
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

export const speakerSilentStore = {
  subscribe(l: Listener): () => void { listeners.add(l); return () => listeners.delete(l); },
  /** True while the phone's own speaker plays nothing at all. */
  on: (): boolean => on,
  set(next: boolean): void {
    if (next === on) return;
    on = next;
    try { window.localStorage.setItem(KEY, String(next)); } catch { /* private mode: the choice just is not remembered */ }
    emit();
  },
  /** Settings' Reset: back to off, the owner's default. */
  reset(): void {
    try { window.localStorage.removeItem(KEY); } catch { /* private mode */ }
    if (on) { on = false; emit(); }
  },
  /** Read the saved choice again (tests, and a page that wakes after storage changed). */
  reload(): void {
    const next = load();
    if (next !== on) { on = next; emit(); }
  },
};
