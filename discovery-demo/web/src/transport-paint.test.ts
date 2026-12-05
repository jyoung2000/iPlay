import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * TRANSPORT-FAST-001 — owner, 2026-12-05: "player controls have a bit a lag on them and they dont work
 * immediately when pressed ... like on youtube and spotify".
 *
 * A real queue is hundreds of rows. Measured on the packaged app with an isolated 300-row queue, 4x CPU
 * throttle: a tap reached the audio in 195 ms (Pause) to 474 ms (Previous), and the frame gap while it
 * played sat at 60 ms; the same taps on a 30-row queue were 22-102 ms with 16.7 ms frames. Nothing about
 * the press itself was slow (the click reaches the native bridge in about 3 ms) — the page had no paint
 * isolation, so the player's progress tick (three times a second) and every press made the browser
 * reconsider every row. This is the contract that keeps the isolation in place: the list boxes own their
 * layout and paint, so a row's mark or the player's tick cannot dirty the rest of the page. It is on the
 * list rather than on each row because a row's download mark deliberately overhangs its own box by 4 px
 * (`right:-4px; bottom:-4px`), and a paint box on the row would cut that mark in half.
 *
 * How the rows really paint is measured on the app (`scratch/jplay/controls-scale.mjs`), not here.
 */
const here = dirname(fileURLToPath(import.meta.url));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const css = strip(readFileSync(join(here, 'styles.css'), 'utf8').replace(/\r\n/g, '\n'));

/** Every style rule with the @media it sits in, so a rule buried in a phone query is not mistaken for the base one. */
function rules(text: string): { media: string; selector: string; body: string }[] {
  const out: { media: string; selector: string; body: string }[] = [];
  const stack: string[] = [];
  const re = /([^{}]+)\{|\}/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(text))) {
    if (m[0] === '}' || m[1] === undefined) { stack.pop(); last = re.lastIndex; continue; }
    const head = m[1].trim();
    if (head.startsWith('@media') || head.startsWith('@supports')) { stack.push(head); last = re.lastIndex; continue; }
    const body = text.slice(re.lastIndex, text.indexOf('}', re.lastIndex));
    out.push({ media: stack.join(' and '), selector: head, body });
    last = re.lastIndex;
  }
  return out;
}

const all = rules(css);
const containOf = (row: string) =>
  all.filter((r) => !r.media && r.selector.split(',').map((s) => s.trim()).includes(row)).map((r) => r.body);

describe('a long queue cannot make the player controls wait (TRANSPORT-FAST-001)', () => {
  it('gives the queue list its own layout and paint box', () => {
    const bodies = containOf('.recs');
    expect(bodies.length, 'no base rule for .recs').toBeGreaterThan(0);
    expect(bodies.some((b) => /contain:\s*layout\s+paint/.test(b)), 'the queue list has no paint isolation').toBe(true);
  });

  it('does the same for the search and saved lists, which are just as long', () => {
    const bodies = containOf('.tracks');
    expect(bodies.length, 'no base rule for .tracks').toBeGreaterThan(0);
    expect(bodies.some((b) => /contain:\s*layout\s+paint/.test(b)), 'the search list has no paint isolation').toBe(true);
  });

  it('leaves the row free to draw its own overhanging mark', () => {
    const rowPaint = all.filter((r) => !r.media && r.selector.split(',').map((s) => s.trim()).includes('.rec') && /contain:\s*paint/.test(r.body));
    expect(rowPaint.length, 'paint containment on the row would clip its download mark').toBe(0);
  });

  it('says why, so the rule is not deleted as dead styling', () => {
    const raw = readFileSync(join(here, 'styles.css'), 'utf8');
    expect(raw).toMatch(/TRANSPORT-FAST-001/);
  });
});
