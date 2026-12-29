/**
 * SETTINGS-NAV-001 (owner, 2026-12-05): "In the settings menu have an search bar with icon menu at the top that lets
 * you live search for specific settings and a list of icons and labels that will take you to the specific settings
 * sections".
 *
 * The index is read from the Settings page as it is drawn — every section heading, every labelled control, every
 * button — so a setting added to any card is found without being listed here, and one this device does not show
 * (Android Auto on Windows, folders in a browser) is never offered. Only the section menu's icons and short names
 * are a table.
 */
export type SettingsIcon =
  | 'volume' | 'discover' | 'artists' | 'similar' | 'audio' | 'eq' | 'algorithm' | 'data' | 'history' | 'mic'
  | 'music' | 'folder' | 'youtube' | 'car' | 'sources' | 'storage' | 'gear' | 'account';

export interface NavSection { key: string; label: string; short: string; icon: SettingsIcon; el: HTMLElement }

export interface SettingEntry {
  label: string;
  /** The headings it sits under, outermost first ("Audio", "10-band equalizer"). */
  path: string[];
  help: string;
  kind: 'section' | 'setting' | 'action';
  /** What to scroll to and mark. */
  el: HTMLElement;
  /** What takes the keyboard after the jump (the control itself), when there is one. */
  focus: HTMLElement | null;
  icon: SettingsIcon;
  order: number;
}

/** The section menu, in the order the page draws them. A heading not listed here is still found by search. */
export const SECTION_TABLE: readonly { test: RegExp; short: string; icon: SettingsIcon }[] = [
  { test: /^(profile|account settings)$/i, short: 'Profile', icon: 'account' },
  { test: /^app updates$/i, short: 'Updates', icon: 'storage' },
  { test: /^android app$/i, short: 'Android', icon: 'storage' },
  { test: /^volume$/i, short: 'Volume', icon: 'volume' },
  { test: /^discovery$/i, short: 'Discovery', icon: 'discover' },
  { test: /^similar sound$/i, short: 'Similar sound', icon: 'similar' },
  { test: /^audio$/i, short: 'Audio', icon: 'audio' },
  { test: /equali[sz]er$/i, short: 'Equalizer', icon: 'eq' },
  { test: /^discovery algorithm$/i, short: 'Algorithm', icon: 'algorithm' },
  { test: /^(?:mobile )?data allowance$/i, short: 'Data allowance', icon: 'data' },
  { test: /^listening history$/i, short: 'Listening history', icon: 'history' },
  { test: /^spotify$/i, short: 'Spotify', icon: 'music' },
  { test: /^youtube music$/i, short: 'YouTube Music', icon: 'youtube' },
  { test: /^import listening history/i, short: 'History import', icon: 'history' },
  { test: /^microphone$/i, short: 'Microphone', icon: 'mic' },
  { test: /^live logs$/i, short: 'Live logs', icon: 'data' },
  { test: /^local music$/i, short: 'Local music', icon: 'music' },
  { test: /^local music folders$/i, short: 'Folders', icon: 'folder' },
  { test: /^youtube sign-in$/i, short: 'YouTube', icon: 'youtube' },
  { test: /^android auto$/i, short: 'Android Auto', icon: 'car' },
  { test: /^sources$/i, short: 'Sources', icon: 'sources' },
  { test: /^storage and downloads$/i, short: 'Storage', icon: 'storage' },
];

const HEADINGS = 'h2, h3, h4, .pref > .k';
const OWN = '.snav';
const fold = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const skipped = (el: Element) => Boolean(el.closest(`${OWN}, [hidden], [aria-hidden="true"]`));

/** A label's own words: without the control inside it, its options, its current value or its small print. */
function ownText(el: Element): string {
  const c = el.cloneNode(true) as Element;
  c.querySelectorAll('select, input, textarea, output, button, small, .box, svg, [aria-hidden="true"]').forEach((n) => n.remove());
  return clean(c.textContent);
}

/** A sentence used as a label (over 70 letters) is shown by its opening: up to the first colon or full stop. */
function short(s: string): string {
  if (s.length <= 70) return s;
  const cut = s.split(/(?<=[a-z)])[:.]\s/i)[0] ?? s;
  return cut.length > 70 ? `${cut.slice(0, 67).trimEnd()}\u2026` : cut;
}

function iconFor(path: readonly string[], label: string): SettingsIcon {
  for (const name of [...path, label]) { const hit = SECTION_TABLE.find((s) => s.test.test(name)); if (hit) return hit.icon; }
  return 'gear';
}

/** The headings above an element, outermost first; the page's own title ("Settings") is left out. */
function pathOf(el: Element, root: HTMLElement): string[] {
  const out: string[] = [];
  // the old two-column grid: a row's name is the .k cell before it
  let cell: Element | null = el;
  while (cell && cell.parentElement && !cell.parentElement.classList.contains('pref')) cell = cell.parentElement;
  if (cell?.parentElement?.classList.contains('pref') && !cell.classList.contains('k')) {
    let k: Element | null = cell.previousElementSibling;
    while (k && !k.classList.contains('k')) k = k.previousElementSibling;
    if (k) out.unshift(clean(k.textContent));
  }
  for (let s: Element | null = el.parentElement?.closest('section[aria-labelledby], details, fieldset') ?? null; s && root.contains(s); s = s.parentElement?.closest('section[aria-labelledby], details, fieldset') ?? null) {
    const h = s.tagName === 'FIELDSET' ? s.querySelector(':scope > legend') : s.tagName === 'DETAILS' ? s.querySelector(':scope > summary') : root.ownerDocument.getElementById(s.getAttribute('aria-labelledby') ?? '');
    const t = h && h !== el ? h.getAttribute('data-topic') || clean(h.textContent) : '';
    if (t && t !== 'Settings' && !out.includes(t)) out.unshift(t);
  }
  return out;
}

function helpOf(control: Element | null, el: Element, root: HTMLElement): string {
  const ids = clean(control?.getAttribute('aria-describedby')).split(' ').filter(Boolean);
  const said = ids.map((id) => clean(root.ownerDocument.getElementById(id)?.textContent)).join(' ');
  const next = el.nextElementSibling?.matches('p.note, .note') ? clean(el.nextElementSibling.textContent) : '';
  return clean(`${said} ${next}`).slice(0, 400);
}

/** Everything on the Settings page a listener could be looking for. */
export function collectSettings(root: HTMLElement | null): SettingEntry[] {
  if (!root) return [];
  const out: SettingEntry[] = [];
  const seen = new Set<string>();
  let order = 0;
  const add = (kind: SettingEntry['kind'], raw: string, el: HTMLElement, focus: HTMLElement | null, control: Element | null) => {
    const label = short(clean(raw));
    if (!label || label === 'Settings' || el.matches('.next-page') || skipped(el)) return;
    const path = pathOf(el, root).filter((p) => p !== label);
    const id = `${fold(label)}|${fold(path.join(' '))}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ label, path, help: helpOf(control, el, root), kind, el, focus, icon: iconFor(path, label), order: order++ });
  };
  const walk = root.querySelectorAll<HTMLElement>(`${HEADINGS}, label, summary, button, input, select, textarea`);
  for (const el of walk) {
    if (el.matches(HEADINGS)) { add('section', el.textContent ?? '', el, null, null); continue; }
    if (el.tagName === 'SUMMARY') {
      const topic = el.dataset.topic;
      add(topic ? 'section' : 'setting', topic ?? ownText(el), el, el, null);
      continue;
    }
    if (el.tagName === 'LABEL') {
      const lab = el as HTMLLabelElement;
      const control = (lab.htmlFor ? root.ownerDocument.getElementById(lab.htmlFor) : null) ?? lab.querySelector<HTMLElement>('input, select, textarea');
      add('setting', ownText(lab) || control?.getAttribute('aria-label') || '', lab, control, control);
      continue;
    }
    if (el.tagName === 'BUTTON') {
      if (el.closest('label')) continue;
      add(el.getAttribute('role') === 'switch' ? 'setting' : 'action', ownText(el) || el.getAttribute('aria-label') || '', el, el, el);
      continue;
    }
    // a control with no <label>: its accessible name is the setting
    const input = el as HTMLInputElement;
    if (input.type === 'hidden' || input.type === 'file' || el.closest('label')) continue;
    if (el.id && root.querySelector(`label[for="${CSS.escape(el.id)}"]`)) continue;
    const name = el.getAttribute('aria-label');
    if (name) add('setting', name, el, el, el);
  }
  return out;
}

/** The section menu: the headings the table knows, in page order. */
export function navSections(root: HTMLElement | null): NavSection[] {
  if (!root) return [];
  const topics = [...root.querySelectorAll<HTMLElement>('.settings-topic > summary[data-topic]')];
  if (topics.length) return topics.map(el => {
    const label = el.dataset.topic!;
    const short: Record<string, string> = {
      'Listening history':'History', 'App and devices':'Devices', 'Music sources':'Sources',
    };
    return { key: label, label, short: short[label] ?? label, icon: el.dataset.icon as SettingsIcon, el };
  });
  const out: NavSection[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(HEADINGS)) {
    if (skipped(el)) continue;
    const label = clean(el.textContent);
    const hit = SECTION_TABLE.find((s) => s.test.test(label));
    if (hit && !out.some((s) => s.short === hit.short)) out.push({ key: hit.short, label, short: hit.short, icon: hit.icon, el });
  }
  return out;
}

/**
 * Live search: every word typed must be somewhere in the setting's name, its section or its help line. A name that
 * starts with the word comes first, then a word inside the name, then the section, then the help line.
 */
export function searchSettings(entries: readonly SettingEntry[], query: string, limit = 8): SettingEntry[] {
  const words = fold(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const scored: { e: SettingEntry; score: number }[] = [];
  for (const e of entries) {
    const L = fold(e.label), P = fold(e.path.join(' ')), H = fold(e.help);
    let score = 0;
    let ok = true;
    for (const w of words) {
      if (L.startsWith(w)) score += 100;
      else if (L.split(' ').some((x) => x.startsWith(w))) score += 60;
      else if (L.includes(w)) score += 40;
      else if (P.split(' ').some((x) => x.startsWith(w))) score += 20;
      else if (P.includes(w)) score += 14;
      else if (H.split(' ').some((x) => x.startsWith(w))) score += 8;
      else if (H.includes(w)) score += 5;
      else { ok = false; break; }
    }
    if (!ok) continue;
    if (e.kind === 'section') score += 6;
    scored.push({ e, score: score - Math.min(5, L.length / 20) });
  }
  return scored.sort((a, b) => b.score - a.score || a.e.order - b.e.order).slice(0, limit).map((x) => x.e);
}

/**
 * Bring a setting into view: open what hides it, go to it, hand it the keyboard, and mark it for a moment. The page
 * is thousands of pixels long, so it goes there at once (a glide that long is slow and stalls when the window is
 * not in front); the mark shows where it landed.
 */
export function revealSetting(el: HTMLElement, focus: HTMLElement | null, block: 'start' | 'center'): void {
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) (d as HTMLDetailsElement).open = true;
  if (el.matches('.settings-topic > summary')) {
    const button = [...(el.closest('.settings')?.querySelectorAll<HTMLButtonElement>('.snav__tile') ?? [])]
      .find(item => item.title === el.dataset.topic);
    if (button) { button.scrollIntoView?.({block:'nearest', inline:'nearest'}); button.focus(); return; }
  }
  el.scrollIntoView?.({ block, behavior: 'auto' });
  const target = focus ?? el;
  if (!focus && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  target.focus?.({ preventScroll: true });
  const doc = el.ownerDocument;
  doc.querySelectorAll('.snav-found').forEach((x) => x.classList.remove('snav-found'));
  el.classList.add('snav-found');
  window.setTimeout(() => el.classList.remove('snav-found'), 2200);
}
