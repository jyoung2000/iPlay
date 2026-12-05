/**
 * PRESS-FEEL-001 (owner, 2026-12-05): "the player controls dont feel responsive or have any indicator or feel for
 * when controls on the player have been pressed".
 *
 * Measured on the phone: a tap is often 1-40 ms from finger down to finger up. `:active` lasts exactly that long,
 * which is less than one frame, so the pressed look was never drawn. This marks the control under the finger with
 * `data-press` the moment it goes down and keeps the mark for at least PRESS_MIN_MS, so every tap is seen; the
 * stylesheet (press-feel.css) draws it. Player controls also give the phone's own touch tick.
 */
import './press-feel.css';

export const PRESS_MIN_MS = 140;
const PRESSABLE = 'button, [role="button"], [role="tab"], a.push, summary';
/** Where a press also ticks: the player (docked, full size, radio). */
const TICKS = '.np, .radio-player';

interface Opts {
  /** The phone's touch tick, when there is one. */
  haptic?: () => void;
  now?: () => number;
}

export function nativeHaptic(): (() => void) | undefined {
  const n = (globalThis as { AirwaveNative?: { haptic?: () => void } }).AirwaveNative;
  return typeof n?.haptic === 'function' ? () => { try { n.haptic!(); } catch { /* an older shell */ } } : undefined;
}

/** Starts marking presses in `doc`. Returns the way to stop. */
export function installPressFeel(doc: Document = document, opts: Opts = {}): () => void {
  const now = opts.now ?? (() => performance.now());
  let held: { el: HTMLElement; at: number } | null = null;
  let fading: { el: HTMLElement; timer: number } | null = null;
  const drop = (el: HTMLElement) => el.removeAttribute('data-press');
  const endFade = () => { if (fading) { window.clearTimeout(fading.timer); drop(fading.el); fading = null; } };

  const down = (e: Event) => {
    const pe = e as PointerEvent;
    if (pe.isPrimary === false || (pe.button ?? 0) > 0) return;
    const el = (e.target as Element | null)?.closest?.<HTMLElement>(PRESSABLE);
    if (!el || (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return;
    endFade();
    if (held) drop(held.el);
    held = { el, at: now() };
    el.setAttribute('data-press', '');
    if (opts.haptic && el.closest(TICKS)) opts.haptic();
  };
  /** The finger left: the mark stays until it has been seen. A cancelled touch (a scroll began) drops it at once. */
  const up = (e: Event) => {
    if (!held) return;
    const { el, at } = held;
    held = null;
    const left = e.type === 'pointerup' ? PRESS_MIN_MS - (now() - at) : 0;
    if (left <= 0) { drop(el); return; }
    fading = { el, timer: window.setTimeout(() => { drop(el); fading = null; }, left) };
  };
  const o = { capture: true, passive: true } as const;
  doc.addEventListener('pointerdown', down, o);
  doc.addEventListener('pointerup', up, o);
  doc.addEventListener('pointercancel', up, o);
  return () => {
    doc.removeEventListener('pointerdown', down, o);
    doc.removeEventListener('pointerup', up, o);
    doc.removeEventListener('pointercancel', up, o);
    endFade();
    if (held) drop(held.el);
    held = null;
  };
}
