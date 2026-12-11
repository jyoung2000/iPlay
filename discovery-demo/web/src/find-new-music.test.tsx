// @vitest-environment happy-dom
// PRESS-PROGRESS-001 / FIND-NEW-MUSIC-001 (owner, 2026-12-10): "Can we give find your favorites a progress bar that
// accurately updates and gives the user a real expectation of how long it will take to find the 50 songs. Also instead
// of find your favorite call the button find new music".
//
// The bar is drawn from the run's own report (job.found), not from a page-side guess, so the count and the time can be
// believed: songs of the target, seconds left from what finished passes cost, and a pass counter while it chains.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = (f: string) => readFileSync(resolve(process.cwd(), 'src', f), 'utf8');
const between = (text: string, from: string, to: string) => {
  const i = text.indexOf(from);
  expect(i, from).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(to, i);
  expect(j, `${to} after ${from}`).toBeGreaterThan(i);
  return text.slice(i, j);
};

describe('Find new music: the name and its progress bar (PRESS-PROGRESS-001 / FIND-NEW-MUSIC-001)', () => {
  const app = src('App.tsx');

  it('the button says Find new music, and the old name is gone from what the listener reads', () => {
    const pair = between(app, 'className="go__pair"', 'id="go-why"');
    expect(pair).toMatch(/Find new music/);
    expect(pair).toMatch(/'Finding…'/); // still says what it is doing while it runs
    const visible = app.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(visible).not.toMatch(/Find my next favorite/);
  });

  it('draws a real progress bar: songs of the target, from the run\'s own report', () => {
    const block = between(app, 'className="go__progress"', 'go__progline');
    expect(block).toMatch(/role="progressbar"/);
    expect(block).toMatch(/aria-valuemin=\{0\}/);
    expect(block).toMatch(/aria-valuemax=\{job\.found\.target\}/);
    expect(block).toMatch(/aria-valuenow=\{Math\.min\(job\.found\.added, job\.found\.target\)\}/);
    expect(block).toMatch(/aria-valuetext=\{`\$\{job\.found\.added\} of \$\{job\.found\.target\} songs`\}/);
    // The fill is the fraction of the target, so the bar cannot read past full or stop short of it.
    expect(block).toMatch(/width: `\$\{Math\.min\(100, Math\.round\(\(job\.found\.added \/ job\.found\.target\) \* 100\)\)\}%`/);
  });

  it('tells the time in plain words, and says nothing it cannot back up', () => {
    const line = between(app, 'className="go__progline"', '</p>');
    expect(line).toMatch(/\{job\.found\.added\} of \{job\.found\.target\} songs/);
    // No estimate yet: be honest until the live run provides enough data.
    expect(line).toMatch(/estimating remaining time/);
    // An estimate: rounded to something a person reads.
    expect(line).toMatch(/about \$\{about\(job\.found\.eta_s\)\} left/);
    // While it chains, say which pass is running — the reason songs arrive in bursts.
    expect(line).toMatch(/pass \$\{job\.found\.pass\} of \$\{job\.found\.passes\}/);
    expect(app).toMatch(/function about\(seconds: number\): string/);
  });

  it('only shows while a press is running, so the Discover screen is quiet otherwise', () => {
    const guard = app.slice(app.indexOf('className="go__progress"') - 400, app.indexOf('className="go__progress"'));
    expect(guard).toMatch(/running && job\?\.found && job\.found\.target > 0/);
    // and the engine's chatter is not printed twice underneath it
    expect(app).toMatch(/running \? \(job\?\.found \? '' : job\?\.progress\)/);
  });

  it('the bar uses the kit\'s meter rather than a new look of its own', () => {
    const css = src('styles.css');
    const meter = between(css, '.go__progress {', '.go__meter');
    expect(meter).toMatch(/flex-basis:\s*100%/);
    expect(css).toMatch(/\.go__meter \{\s*height:\s*8px;/);
    expect(between(css, '.go__progline {', '}')).toMatch(/font-variant-numeric:\s*tabular-nums/);
    const block = between(app, 'className="go__progress"', 'go__progline');
    expect(block).toMatch(/className="meter go__meter"/);
  });
});
