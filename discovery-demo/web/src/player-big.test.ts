// PLAYER-BIG-001 (owner, 2026-11-19: "make the player taller and bigger and ensure the volume popup doesnt
// get cut off"). The desktop bar no longer clips what opens out of it, the volume card opens up and to the
// left of its icon (it sits at the bar's right end), and the bar's parts grow with the window.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./player-big.css', import.meta.url), 'utf8');
const player = readFileSync(new URL('./Player.tsx', import.meta.url), 'utf8');
const block = (sel: string) => {
  const i = css.indexOf(`${sel} {`);
  expect(i, sel).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf('}', i));
};

describe('the desktop player is bigger and the volume card is never cut off', () => {
  it('keeps Play and both timelines centered when Up next or station actions change', () => {
    const rail = readFileSync(new URL('./player-rail.css', import.meta.url), 'utf8');
    const ratio = rail.match(/minmax\(220px, 1fr\) minmax\(224px, ([\d.]+)fr\) minmax\(220px, 1fr\)/);
    const center = Number(ratio?.[1]);
    expect(center / (center + 2)).toBeCloseTo((3 - Math.sqrt(5)) / 2, 6);
    expect(rail).toContain("'main prog upcoming' 'main tx side'");
    expect(rail).toContain("'main timeline channel' 'main controls side'");
    expect(rail).toContain('44px 44px var(--deck-size) 44px 44px');
    expect(rail).toContain('minmax(4ch, 1fr) minmax(0, 12fr) minmax(4ch, 1fr)');
  });
  it('shares the full rail between music and radio and wraps radio credits on tablets and desktops', () => {
    const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
    const radio = readFileSync(new URL('./radio.css', import.meta.url), 'utf8');
    const shell = readFileSync(new URL('./responsive-shell.css', import.meta.url), 'utf8');
    expect(styles).toMatch(/\.rail > \.np \{[^}]*width: 100%;[^}]*max-width: none;/);
    expect([styles, css, shell, radio].join('\n')).not.toMatch(/\.rail \.(?:np--panel|radio-player)\s*\{[^}]*max-width:\s*\d+px/);
    const wide = radio.slice(radio.indexOf('@media (min-width:740px) and (min-height:520px), (min-width:900px)'));
    expect(wide).toMatch(/\.radio-player__identity \.mq__inner \{[^}]*white-space:normal;[^}]*animation:none;/);
    expect(wide).toContain('.radio-player__identity .mq__echo { display:none; }');
    expect(wide).toMatch(/\.radio-player__tags \.mq__inner \{[^}]*flex-wrap:wrap/);
  });
  it('is loaded after the earlier player rules', () => {
    expect(player.indexOf("import './player-big.css'")).toBeGreaterThan(player.indexOf("import './player-inline.css'"));
  });
  it('the bar does not clip the volume card', () => {
    expect(block('.np.np--panel')).toMatch(/overflow:\s*visible/);
  });
  it('the volume card is anchored to the right of its icon on the bar', () => {
    const pop = block('.np.np--panel .vol__pop');
    expect(pop).toMatch(/right:\s*-?\d+px/);
    expect(pop).toMatch(/left:\s*auto/);
    expect(pop).toMatch(/transform:\s*none/);
  });
  it('the cover, title, play disc and progress bar are larger than before (64px, 14px, 44px, 4px)', () => {
    expect(block('.np.np--panel .np__main .art')).toMatch(/clamp\(64px, [\d.]+vw, (8\d|9\d|1\d\d)px\)/);
    expect(block('.np.np--panel .np__title')).toMatch(/font-size:\s*clamp\(14px, [\d.]+vw, 1[6-9]px\)/);
    expect(block('.np.np--panel .tbtn.tbtn--main')).toMatch(/width:\s*clamp\(44px, [\d.]+vw, 5\dpx\)/);
    expect(block('.np.np--panel .prog__bar')).toMatch(/height:\s*6px/);
  });
});
