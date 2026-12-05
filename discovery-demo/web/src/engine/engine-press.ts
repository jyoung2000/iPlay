/**
 * AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): the engine asks this page to answer a car's Next/Previous and waits
 * 1.2 s before moving on itself. A slow page's answer, arriving after that, played the song the engine had just left.
 * The engine names each press; the first load after it carries that name so the engine can drop a late answer.
 */
const ANSWER_WINDOW_MS = 30_000;
let answering: { press: number; at: number } | null = null;

/** The engine asked this page to answer press [press]. Anything but a non-negative integer clears it. */
export function answeringEnginePress(press: unknown): void {
  answering = typeof press === 'number' && Number.isSafeInteger(press) && press >= 0 ? { press, at: Date.now() } : null;
}

/** The press the next load answers, used once; undefined when there is none (a tap) or it is too old. */
export function takeEnginePress(): number | undefined {
  const a = answering;
  answering = null;
  return a && Date.now() - a.at <= ANSWER_WINDOW_MS ? a.press : undefined;
}
