import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { MoodManualState } from './api';
import { familyIdentity, subIdentity, subShortName } from './engine/genre-identity';
import { FAMILIES, SUBS } from './engine/genre-table';
import { MOOD_MANUAL_MAX, moodKeyLabel, normaliseMoodGenres } from './engine/mood-manual';
import { LockGlyph, PencilGlyph } from './icons';
import './custom-discovery.css';
import './mood-panel.css';

/**
 * MOOD-SET-001 (owner, 2026-12-05): "on the discover page allow the listener to see and manually set & lock / unlock
 * their listening mood, the user should be able to pick genres and subgernes to define their listening mood ... and
 * the user can lock or unlock their listening mood if they dont want it being passively changed as they listen to
 * music. The user should be able to leave it blank".
 *
 * One quiet row on Discover: what the mood is, whose it is (listening's, yours, locked), and three things to do —
 * lock or unlock it, choose its genres, hand it back to listening. Choosing opens the same sheet/dialog shape as
 * Customize discovery, with the same genre list.
 */
export type MoodPatchBody = { genres?: string[]; locked?: boolean; blank?: boolean; auto?: boolean };

interface Props {
  /** null until the engine has answered. */
  state: MoodManualState | null;
  onPatch: (body: MoodPatchBody) => Promise<unknown>;
  /** Settings > Follow my listening mood is off: the way to switch it back on. */
  onTurnOn?: () => void;
}

const badge = (s: MoodManualState): string => (s.blank ? 'Blank' : s.mode === 'locked' ? 'Locked' : s.mode === 'set' ? 'Set by you' : 'Follows your listening');

/** The one line under the mood that says what will happen to it. */
export function moodNote(s: MoodManualState): string {
  if (s.mode === 'locked') {
    if (s.blank) return 'No mood, and listening won\u2019t build one. Songs keep discovery\u2019s order.';
    return s.genres.length ? 'Listening won\u2019t change it until you unlock it.' : 'Kept as it was when you locked it. Listening won\u2019t change it.';
  }
  if (s.mode === 'set') return s.blank ? 'Cleared. A new mood builds from what you play next.' : 'Listening can still move it. Lock it to keep it.';
  if (!s.leading.length && !s.confidence) return 'No mood yet. It builds as you listen, or choose genres to set it.';
  if (s.confidence < 0.35) return 'Learning from recent plays. Like a song or use Find similar to steer your next picks.';
  if (s.confidence < 0.75) return 'Recent plays are shaping Discover. Likes and replays count more than a single listen.';
  return 'Your mood is guiding Discover. Lock it to keep it, or play something different to change it.';
}

const familyName = (name: string) => moodKeyLabel(`family:${FAMILIES.find((f) => f.name === name)?.slug ?? ''}`);
const fold = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();

/** MOOD-EDIT-001: a shown genre name back to its mood key (the mood listening built carries names only). */
let byLabel: Map<string, string> | null = null;
function keyOfLabel(label: string): string | null {
  if (!byLabel) {
    byLabel = new Map();
    for (const f of FAMILIES) byLabel.set(fold(moodKeyLabel(`family:${f.slug}`)), `family:${f.slug}`);
    for (const s of SUBS) { const k = `sub:${s.key}`; const l = fold(moodKeyLabel(k)); if (!byLabel.has(l)) byLabel.set(l, k); }
  }
  return byLabel.get(fold(label)) ?? null;
}

/** MOOD-EDIT-001: the tags the panel shows, with the key each one stands for (null when it maps to none). */
export function moodTags(s: MoodManualState): { key: string | null; label: string; color: string | null; mine: boolean }[] {
  if (s.genres.length) return s.genres.map((g) => ({ key: g.key, label: g.label, color: g.color, mine: true }));
  return s.leading.map((label) => ({ key: keyOfLabel(label), label, color: subIdentity(label)?.color ?? familyIdentity(label)?.color ?? null, mine: false }));
}

export function MoodPanel({ state, onPatch, onTurnOn }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // MOOD-EDIT-001: the pencil turns edit mode on and off; tags can then be taken off one by one, and (unlocked) added.
  const [editing, setEditing] = useState(false);
  const send = (body: MoodPatchBody) => { setBusy(true); void Promise.resolve(onPatch(body)).catch(() => undefined).finally(() => setBusy(false)); };

  if (state && state.following === false) {
    return (
      <section className="moodset moodset--off" aria-labelledby={`${id}-h`}>
        <div className="moodset__head"><h3 id={`${id}-h`}>Listening mood</h3></div>
        <p className="moodset__note">Following your listening mood is switched off in Settings.</p>
        {onTurnOn && <div className="moodset__actions"><button type="button" className="push" onClick={onTurnOn}>Turn on</button></div>}
      </section>
    );
  }

  const chips = state ? moodTags(state) : [];
  const keys = chips.flatMap((c) => (c.key ? [c.key] : []));
  // MOOD-EDIT-001: taking a tag off saves the rest as the mood (the lock is kept); taking the last one off leaves it blank.
  const remove = (key: string) => {
    const rest = keys.filter((k) => k !== key);
    send(rest.length ? { genres: rest } : { genres: [], blank: true });
  };
  const canAdd = editing && state != null && !state.locked;
  return (
    <section className="moodset" aria-labelledby={`${id}-h`} data-mode={state?.mode ?? 'loading'} data-editing={editing || undefined}>
      <div className="moodset__head">
        <h3 id={`${id}-h`}>Listening mood</h3>
        {state && <span className={`moodset__badge moodset__badge--${state.blank ? 'blank' : state.mode}`}>{state.locked && <LockGlyph size={12} />}{badge(state)}</span>}
        {/* MOOD-ICONS-001 (owner, 2026-12-06): "the lock button should just be an icon with a lock and edit listening mood should
            just be pencil ensure these are both inline". Icons only, side by side on the heading's line, named for screen readers. */}
        <div className="moodset__tools">
          <button type="button" className="iconbtn moodset__lock" disabled={!state || busy} data-on={state?.locked || undefined}
            aria-label={state?.locked ? 'Unlock mood' : 'Lock mood'} title={state?.locked ? 'Unlock mood' : 'Lock mood'} onClick={() => send({ locked: !state?.locked })}>
            <LockGlyph size={16} open={!state?.locked} />
          </button>
          <button type="button" className="iconbtn moodset__edit" disabled={!state} aria-pressed={editing}
            aria-label="Edit listening mood" title={editing ? 'Done editing' : 'Edit listening mood'} onClick={() => setEditing((e) => !e)}>
            <PencilGlyph size={16} />
          </button>
        </div>
      </div>
      {(chips.length > 0 || canAdd) && (
        <ul className="moodset__chips" aria-label="Current mood">
          {chips.map((c) => (
            <li key={c.label} className={`gchip${c.mine ? ' is-chosen' : ' gchip--context'}`} style={{ ['--c' as string]: c.color ?? undefined }}>
              {c.label}
              {editing && c.key && (
                <button type="button" className="moodset__x" aria-label={`Remove ${c.label}`} disabled={busy} onClick={() => remove(c.key!)}>
                  <Glyph name="close" size={10} />
                </button>
              )}
            </li>
          ))}
          {/* MOOD-EDIT-001: unlocked and editing, a + after the last tag adds a genre or subgenre. */}
          {canAdd && (
            <li className="moodset__addli">
              <button type="button" className="gchip moodset__add" aria-label="Add genre or subgenre" aria-haspopup="dialog" aria-expanded={open} disabled={busy} onClick={() => setOpen(true)}>
                <Glyph name="add" size={12} />
              </button>
            </li>
          )}
        </ul>
      )}
      <p className="moodset__note" aria-live="polite">{state ? moodNote(state) : '\u00a0'}</p>
      {state && state.mode !== 'auto' && (
        <div className="moodset__actions">
          <button type="button" className="linkbtn moodset__auto" disabled={busy} onClick={() => send({ auto: true })}>Follow my listening</button>
        </div>
      )}
      {open && state && <MoodPicker state={state} initial={keys} onClose={() => setOpen(false)} onSave={(body) => { setOpen(false); send(body); }} />}
    </section>
  );
}

function MoodPicker({ state, initial, onClose, onSave }: { state: MoodManualState; initial?: string[]; onClose: () => void; onSave: (body: MoodPatchBody) => void }) {
  const heading = useId();
  // MOOD-EDIT-001: opened from the + it starts from the tags shown, so a new genre is added to them, not instead of them.
  const [picked, setPicked] = useState<string[]>(() => normaliseMoodGenres(initial ?? state.genres.map((g) => g.key)));
  const [lock, setLock] = useState(state.locked);
  const [q, setQ] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set((initial ?? state.genres.map((g) => g.key)).filter((k) => k.startsWith('sub:')).map((k) => SUBS.find((s) => s.key === k.slice(4))?.family ?? '')));
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const qRef = useRef(q);
  qRef.current = q;

  // Focus moves in on open and back to the button that opened it on close; Tab stays inside; Escape clears a search first.
  useEffect(() => {
    opener.current = document.activeElement;
    box.current?.querySelector<HTMLElement>('.cdisc__close')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (qRef.current) { setQ(''); return; } onCloseRef.current(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const f = [...box.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')];
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1]!.focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0]!.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); (opener.current as HTMLElement | null)?.focus?.(); };
  }, []);

  const has = useMemo(() => new Set(picked), [picked]);
  const full = picked.length >= MOOD_MANUAL_MAX;
  const toggle = (key: string) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : normaliseMoodGenres([...p, key])));
  const needle = fold(q);
  const visible = useMemo(() => FAMILIES.map((f) => {
    const subs = SUBS.filter((s) => s.family === f.slug);
    if (!needle) return { f, subs };
    if (fold(f.name).includes(needle)) return { f, subs };
    const hit = subs.filter((s) => fold(s.name).includes(needle) || fold(subShortName(s)).includes(needle));
    return hit.length ? { f, subs: hit } : null;
  }).filter((x): x is { f: (typeof FAMILIES)[number]; subs: typeof SUBS } => x !== null), [needle]);

  return (
    <div className="cdisc-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cdisc moodpick" role="dialog" aria-modal="true" aria-labelledby={heading} ref={box}>
        <header className="cdisc__head">
          <h2 id={heading}>Set listening mood</h2>
          <button type="button" className="cdisc__close" aria-label="Close" title="Close" onClick={onClose}><Glyph name="close" size={16} /></button>
        </header>
        <div className="cdisc__body">
          <p className="cdisc__intro">Pick the genres and subgenres your recommendations should lean on. Leave it empty for a blank mood.</p>
          <div className="cdisc__sec-head moodpick__chosen-head">
            <p className="moodpick__count" aria-live="polite">{picked.length ? `${picked.length} of ${MOOD_MANUAL_MAX} chosen` : 'Nothing chosen: a blank mood.'}</p>
            {picked.length > 0 && <button type="button" className="linkbtn moodpick__clear" onClick={() => setPicked([])}>Clear all</button>}
          </div>
          {picked.length > 0 && (
            <ul className="moodpick__chips" aria-label="Chosen genres">
              {picked.map((k) => {
                const sub = k.startsWith('sub:') ? SUBS.find((s) => s.key === k.slice(4)) : null;
                const fam = k.startsWith('family:') ? FAMILIES.find((f) => f.slug === k.slice(7)) : null;
                const color = sub ? subIdentity(sub.name)?.color : fam ? familyIdentity(fam.name)?.color : undefined;
                return (
                  <li key={k}>
                    <button type="button" className="gchip is-chosen moodpick__chip" style={{ ['--c' as string]: color }} aria-label={`Remove ${moodKeyLabel(k)}`} onClick={() => toggle(k)}>
                      {moodKeyLabel(k)}
                      <Glyph name="close" size={10} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <input className="cdisc__search" type="search" value={q} placeholder="Search genres or subgenres" aria-label="Search genres or subgenres" onChange={(e) => setQ(e.target.value)} />
          {visible.length === 0 && <p className="cdisc__empty">No matching genres.</p>}
          <ul className="cdisc__fams">
            {visible.map(({ f, subs }) => {
              const famKey = `family:${f.slug}`;
              const fam = has.has(famKey);
              const isOpen = Boolean(needle) || expanded.has(f.slug);
              const shown = familyName(f.name);
              const count = SUBS.filter((s) => s.family === f.slug && has.has(`sub:${s.key}`)).length;
              return (
                <li key={f.slug} className="cdisc__fam">
                  <div className="cdisc__famrow">
                    <label className="cdisc__check">
                      <input type="checkbox" checked={fam} disabled={!fam && full && count === 0} onChange={() => toggle(famKey)} aria-label={shown} />
                      <span className="gdot" style={{ ['--c' as string]: familyIdentity(f.name)?.color }} aria-hidden="true" />
                      <span className="cdisc__famname">{shown}</span>
                      {!fam && count > 0 && <span className="cdisc__count">{count} chosen</span>}
                    </label>
                    <button type="button" className="cdisc__expand" aria-expanded={isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} ${shown} subgenres`}
                      onClick={() => setExpanded((s) => { const n = new Set(s); if (n.has(f.slug)) n.delete(f.slug); else n.add(f.slug); return n; })}>
                      <Glyph name={isOpen ? 'chevron-up' : 'chevron-down'} size={14} />
                    </button>
                  </div>
                  {isOpen && (
                    <ul className="cdisc__subs">
                      {subs.map((s) => {
                        const k = `sub:${s.key}`;
                        const on = fam || has.has(k);
                        return (
                          <li key={s.key}>
                            <label className="cdisc__check cdisc__check--sub">
                              <input type="checkbox" checked={on} disabled={fam || (!on && full)} onChange={() => toggle(k)} aria-label={subShortName(s)} />
                              <span className="gchip" style={{ ['--c' as string]: subIdentity(s.name)?.color }}>{subShortName(s)}</span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
        <footer className="cdisc__foot moodpick__foot">
          <label className="cdisc__check moodpick__lock">
            <input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} />
            <span>Lock this mood <small>Listening won&rsquo;t change it</small></span>
          </label>
          <div className="moodpick__buttons">
            <button type="button" className="push push--big" onClick={onClose}>Cancel</button>
            <button type="button" className="push push--default push--big" onClick={() => onSave(picked.length ? { genres: picked, locked: lock } : { genres: [], blank: true, locked: lock })}>
              {picked.length ? 'Save mood' : 'Save blank mood'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
