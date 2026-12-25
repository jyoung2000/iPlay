// RADIO-REFRESH-ICON-001 (owner, 2026-11-22): "on radio the refresh stations button should just be a spining arrow icon
// thats inline with the label".
// DISCOVER-QUIET-001 (owner, 2026-11-22): "get rid of labels under a mix of familar and new and the label under prefer
// new releases button but keep the spacing".
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the Radio refresh is an arrow on the heading\u2019s line', () => {
  const src = read('Radio.tsx');
  const h1 = /<h1 id="radio-h"[^>]*>([\s\S]*?)<\/h1>/.exec(src)?.[1] ?? '';
  it('sits inside the heading, named for screen readers, with no words printed', () => {
    expect(h1).toMatch(/<button className="iconbtn radio-page__refresh" type="button" aria-label="Refresh stations"/);
    const button = /<button className="iconbtn radio-page__refresh"[\s\S]*?<\/button>/.exec(h1)![0];
    expect(button.replace(/\{[\s\S]*\}/g, '').replace(/<[^>]*>/g, '').trim()).toBe('');
    expect(src).not.toMatch(/>Refresh stations<\/button>/);
  });
  it('turns only while the stations are being read again', () => {
    expect(h1).toMatch(/<RadioRefreshGlyph size=\{16\} className=\{busy \|\| refreshing \? 'radio-refresh__icon' : 'radio-refresh__still'\} \/>/);
    const css = read('radio.css');
    expect(css).toMatch(/\.radio-refresh__icon \{ animation: radio-spin/);
    expect(css).not.toMatch(/\.radio-refresh__still[^{]*\{[^}]*animation/);
    expect(css).toMatch(/\.radio-page__title \{ display:flex; align-items:center;/);
    expect(css).toMatch(/\.iconbtn\.radio-page__refresh:hover:not\(:disabled\)/);
    // Just the arrow: no ring, no fill.
    expect(css).toMatch(/\.iconbtn\.radio-page__refresh \{ flex:none; color:var\(--ink-2\); border:0; background:transparent; box-shadow:none; \}/);
  });
});

// AGE-SLIDER-001 / POP-SLIDER-001 (owner, 2026-12-06): two more dials under Familiar↔Adventurous, and the
// Older↔Newer one "can replace the prefer new releases check box" (supersedes FRESH-INLINE-001 — no checkbox).
describe('the three discovery dials stand together, with no checkbox left', () => {
  const app = read('App.tsx');
  it('Underground↔Mainstream and Older↔Newer sit under the Familiar dial, wired to their settings', () => {
    const go = /<section className="go"[\s\S]*?<MoodPanel/.exec(app)?.[0] ?? '';
    const dials = go.match(/<label className="dial">/g) ?? [];
    expect(dials).toHaveLength(3);
    expect(go).toMatch(/aria-label="Underground to mainstream"[\s\S]*?patchSettings\(\{ popularity:/);
    expect(go).toMatch(/aria-label="Older to newer releases"[\s\S]*?patchSettings\(\{ newness:/);
    expect(go).toMatch(/<span className="dial__end">Underground<\/span>/);
    expect(go).toMatch(/<span className="dial__end">Mainstream<\/span>/);
    expect(go).toMatch(/<span className="dial__end">Older<\/span>/);
    expect(go).toMatch(/<span className="dial__end">Newer<\/span>/);
    expect(go).not.toMatch(/type="checkbox"/);
    expect(app).not.toMatch(/Prefer new releases/);
    // The one level line now reads all three leans.
    const line = /<div className="go__line">([\s\S]*?)<\/div>/.exec(app)?.[1] ?? '';
    expect(line).toMatch(/adventureLabel\(adventurous\), popularityLabel\(popularity\), newnessLabel\(newness\)/);
    expect(app).not.toMatch(/go__gone/);
  });
});

// QUEUE-QUIET-001 / TASTE-LINE-OFF-001 (owner, 2026-12-06): the two lines circled on the screenshot are gone.
describe('the queue heading carries no standing explanations', () => {
  const app = read('App.tsx');
  it('no "Order refined by sound" or "Matched by metadata" line, and no "Learned from" line above the queue', () => {
    expect(app).not.toMatch(/Order refined by sound/);
    expect(app).not.toMatch(/Matched by metadata/);
    expect(app).not.toMatch(/note--taste/);
    expect(app).not.toMatch(/<TasteSpinner/);
  });
  it('a discovery in progress still says what it is doing', () => {
    expect(app).toMatch(/running && \(result\.phase === 'gathering' \|\| result\.phase === 'metadata'\) && \(/);
    expect(app).toMatch(/First songs found; still asking the other services…/);
  });
});

// QUEUE-PLAY-ALL-001 (owner, 2026-12-06): "Add a play button on top of now playing queue in line with the download and clear button".
describe('the now playing queue has a Play button beside Download and Clear', () => {
  const app = read('App.tsx');
  it('is the first of the queue actions in both queue headers, an icon button named for screen readers', () => {
    const groups = app.match(/<div className="queue__actions">[\s\S]*?<\/div>/g) ?? [];
    expect(groups).toHaveLength(2);
    for (const g of groups) {
      expect(g).toMatch(/^<div className="queue__actions">\s*<ListPlayButton tracks=\{queueTracks\} className="iconbtn queue__play" list=\{null\} label="Play now playing queue"[^>]*onClick=\{playQueue\}>\s*<Glyph name="play"/);
      expect(g.indexOf('<ListPlayButton')).toBeLessThan(g.indexOf('<ListDownloadButton'));
      expect(g.indexOf('<ListDownloadButton')).toBeLessThan(g.indexOf('Clear now playing queue'));
    }
  });
  it('plays grid picks first, then unmatched starting songs and the rest of the queue', async () => {
    expect(app).toContain('linkedQueueBase(queueRows, visibleSeeds)');
    const {linkedQueueBase} = await import('./engine/linked-order');
    const track = (key:string) => ({key,title:key,artist:'Fixture'} as import('./api').Track);
    const rows = [{track:track('pick'),pickedFirst:true},{track:track('last')}] as import('./api').RecItem[];
    expect(linkedQueueBase(rows,[track('seed'),track('last')]).map(r=>r.track.key)).toEqual(['pick','seed','last']);
  });
});
