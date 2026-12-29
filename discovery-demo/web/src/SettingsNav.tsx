import { NextPage } from './NextPage';
import { usePageBack } from './navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SIMILAR_PATHS } from './icons';
import { collectSettings, navSections, revealSetting, searchSettings, type NavSection, type SettingEntry, type SettingsIcon } from './settings-index';
import { CategoryStrip } from './CategoryStrip';

/**
 * SETTINGS-NAV-001: the top of Settings — a search field that finds a setting as you type, and under it the
 * sections as an icon menu. Both take you to the place on the page; neither hides or moves a setting.
 */
const ICONS: Record<SettingsIcon | 'search' | 'close', readonly string[]> = {
  account: ['M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0', 'M4.5 20a7.5 6 0 0 1 15 0z'],
  search: ['M10.5 4.5a6 6 0 1 0 0 12a6 6 0 0 0 0-12z', 'M15 15l4.5 4.5'],
  close: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'],
  volume: ['M4 9.5h3l4-3.5v12l-4-3.5H4z', 'M15.5 9a4 4 0 0 1 0 6', 'M18 6.5a7.5 7.5 0 0 1 0 11'],
  discover: ['M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z', 'M15.5 8.5l-2 5-5 2 2-5z'],
  artists: ['M12 4l2.35 4.9 5.4.7-3.95 3.75 1 5.35L12 16.1 7.2 18.7l1-5.35L4.25 9.6l5.4-.7z'],
  similar: SIMILAR_PATHS,
  audio: ['M5 7h8', 'M19 7h0', 'M5 12h1', 'M12 12h7', 'M5 17h8', 'M19 17h0', 'M16 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M9 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M16 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4z'],
  eq: ['M6 20V11', 'M12 20V4', 'M18 20v-6'],
  algorithm: ['M17 5H8l5 7-5 7h9'],
  data: ['M8 19V6', 'M4.5 9.5L8 6l3.5 3.5', 'M16 5v13', 'M12.5 14.5L16 18l3.5-3.5'],
  history: ['M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z', 'M12 7.5V12l3 2'],
  mic: ['M12 3.5A2.5 2.5 0 0 0 9.5 6v5a2.5 2.5 0 0 0 5 0V6A2.5 2.5 0 0 0 12 3.5z', 'M6.5 11a5.5 5.5 0 0 0 11 0', 'M12 16.5V20'],
  music: ['M9 18V6l10-2v12', 'M9 18a2.5 2.5 0 1 1-5 0a2.5 2.5 0 0 1 5 0z', 'M19 16a2.5 2.5 0 1 1-5 0a2.5 2.5 0 0 1 5 0z'],
  folder: ['M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z'],
  youtube: ['M4.5 6.5h15A1.5 1.5 0 0 1 21 8v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16V8a1.5 1.5 0 0 1 1.5-1.5z', 'M10.5 9.5v5l4-2.5z'],
  car: ['M5 11l1.5-4.2a1.5 1.5 0 0 1 1.4-1h8.2a1.5 1.5 0 0 1 1.4 1L19 11', 'M4 11h16a1 1 0 0 1 1 1v4.5H3V12a1 1 0 0 1 1-1z', 'M6.5 16.5v2', 'M17.5 16.5v2'],
  sources: ['M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1', 'M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1'],
  storage: ['M4 14.5l2.2-8a1.5 1.5 0 0 1 1.45-1.1h8.7a1.5 1.5 0 0 1 1.45 1.1l2.2 8', 'M4 14.5h16v3a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z', 'M16.5 16.75h.01'],
  gear: ['M5 7h14', 'M5 12h14', 'M5 17h14', 'M9 5v4', 'M15 10v4', 'M11 15v4'],
};

function Icon({ name, size = 20 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg className="glyph glyph--stroke" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICONS[name].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

export function SettingsTopic({title, icon, hint, initial, children}: {
  title: string; icon: SettingsIcon; hint: string; initial?: boolean; children: React.ReactNode;
}) {
  const [startOpen] = useState(initial);
  return <details className="settings-topic" open={startOpen}>
    <summary data-topic={title} data-icon={icon}>
      <Icon name={icon} size={21} />
      <span><strong>{title}</strong><small>{hint}</small></span>
      <span className="topic-indicator" aria-hidden="true" />
    </summary>
    <div className="topic-body">{children}</div>
  </details>;
}

export function SettingsNav({home, showTitle}: {home?: React.ReactNode; showTitle?: boolean}) {
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const [q, setQ] = useState('');
  const [sections, setSections] = useState<NavSection[]>([]);
  const [tick, setTick] = useState(0);
  const [active, setActive] = useState('Playback');
  useEffect(() => {
    const r = root();
    if (!r) return;
    // The next section mounts before it is visible. Follow the heading
    // at the sticky bar, even when scrolling back up through loaded sections.
    const track = () => {
      const edge = (host.current?.getBoundingClientRect().bottom ?? 0) + 1;
      const topics = [...r.querySelectorAll<HTMLElement>('.settings-topic[open]')];
      const current = topics.find(topic => topic.getBoundingClientRect().bottom > edge) ?? topics[0];
      if (current) setActive(current.querySelector<HTMLElement>('summary')?.dataset.topic ?? '');
    };
    track();
    r.addEventListener('toggle', track, true);
    window.addEventListener('scroll', track, true);
    window.addEventListener('resize', track);
    return () => {
      r.removeEventListener('toggle', track, true);
      window.removeEventListener('scroll', track, true);
      window.removeEventListener('resize', track);
    };
  }, []);
  const root = () => host.current?.closest<HTMLElement>('.settings') ?? null;

  // The page fills in after it opens (storage, sources, the car card), so the menu is read again when it changes.
  useEffect(() => {
    const r = root();
    if (!r) return;
    const scan = () => {
      const next = navSections(r);
      setSections((prev) => (prev.length === next.length && prev.every((p, i) => p.el === next[i]!.el) ? prev : next));
      setTick((t) => t + 1);
    };
    scan();
    if (typeof MutationObserver !== 'function') return;
    let timer = 0;
    const mo = new MutationObserver((records) => {
      if (records.every((m) => (m.target as Element).closest?.('.snav') || (m.target.parentElement?.closest('.snav') ?? null))) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(scan, 200);
    });
    mo.observe(r, { childList: true, subtree: true });
    return () => { mo.disconnect(); window.clearTimeout(timer); };
  }, []);

  const asked = q.trim();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const directory=useMemo(()=>collectSettings(root()),[tick]);
  const results = useMemo<SettingEntry[]>(() => (asked ? searchSettings(directory, asked, Infinity) : []), [asked, directory]);
  const returnTo = useRef<number | null>(null);
  usePageBack(() => {
    if (returnTo.current !== null) {
      window.scrollTo?.({ top: returnTo.current });
      returnTo.current = null;
    } else if (q) setQ('');
    else return false;
    return true;
  });
  const choose = (el:HTMLElement) => {
    const topic=el.closest('.settings-topic');
    if(!topic)return;
    for(const item of root()?.querySelectorAll<HTMLDetailsElement>('.settings-topic')??[]){
      item.open=item===topic;
      item.removeAttribute('data-continued');
    }
    setActive(topic.querySelector<HTMLElement>('summary')?.dataset.topic??'');
  };
  const go = (e: SettingEntry) => {
    setQ('');
    choose(e.el);
    returnTo.current = window.scrollY;
    revealSetting(e.el, e.focus, e.kind === 'section' ? 'start' : 'center');
  };
  const buttons = () => [...(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];

  return (
    <div className="snav" ref={host}>
      <div className="settings-toolbar">
        {home}
        {showTitle && <h2 id="set-h" aria-label="Settings">
          <button type="button" className="page-title-reset" aria-label="Show default settings view" title="Show default settings view" onClick={() => {
            returnTo.current = null;
            setQ('');
            setActive('Playback');
            const page = root();
            page?.scrollIntoView?.({block: 'start'});
            for (const detail of page?.querySelectorAll<HTMLDetailsElement>('.settings-topic') ?? []) {
              detail.removeAttribute('data-continued');
              detail.open = detail.querySelector('summary')?.dataset.topic === 'Playback';
            }
            requestAnimationFrame(() => {
              const strip = host.current?.querySelector('.snav__menu ul');
              if (strip) strip.scrollLeft = 0;
            });
          }}>Settings</button>
        </h2>}
      <div className="snav__search" role="search">
        <span className="snav__glass"><Icon name="search" size={18} /></span>
        <input
          ref={input}
          className="snav__input"
          type="search"
          value={q}
          placeholder="Search settings"
          aria-label="Search settings"
          aria-controls={asked ? listId : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && q) { e.preventDefault(); setQ(''); }
            else if (e.key === 'Enter' && results[0]) { e.preventDefault(); go(results[0]); }
            else if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); buttons()[0]?.focus(); }
          }}
        />
        {q && (
          <button type="button" className="snav__clear" aria-label="Clear search" onClick={() => { setQ(''); input.current?.focus(); }}>
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      </div>
      <p className="sr" aria-live="polite">{asked ? (results.length ? `${results.length} ${results.length === 1 ? 'setting' : 'settings'} found` : 'No settings found') : ''}</p>
      {asked ? (
        results.length ? (
          <ul
            className="snav__results"
            id={listId}
            ref={list}
            aria-label="Matching settings"
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Escape') return;
              e.preventDefault();
              if (e.key === 'Escape') { setQ(''); input.current?.focus(); return; }
              const all = buttons();
              const at = all.indexOf(document.activeElement as HTMLButtonElement);
              if (e.key === 'ArrowUp' && at <= 0) input.current?.focus();
              else all[Math.min(all.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))]?.focus();
            }}
          >
            {results.map((r) => (
              <li key={`${r.order}:${r.label}`}>
                <button type="button" className="snav__result" onClick={() => go(r)}>
                  <span className="snav__ricon"><Icon name={r.icon} size={18} /></span>
                  <span className="snav__rtext">
                    <span className="snav__rlabel">{r.label}</span>
                    {r.path.length > 0 && <span className="snav__rpath">{r.path.join(' \u203a ')}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="snav__none" id={listId}>No settings match &ldquo;{asked}&rdquo;.</p>
        )
      ) : (
        sections.length > 0 && (
          <CategoryStrip label="Settings sections">
              {sections.map((s) => (
                <li key={s.key}>
                  <button type="button" className="snav__tile" aria-current={s.el.dataset.topic === active ? 'true' : undefined} aria-label={`Go to ${s.label}`} title={s.label} onClick={event => {
                    if (s.el.dataset.topic && s.el.parentElement instanceof HTMLDetailsElement) {
                      choose(s.el);
                      root()?.scrollIntoView?.({block: 'start'});
                      setActive(s.label);
                      event.currentTarget.scrollIntoView?.({block:'nearest', inline:'nearest'});
                      return;
                    }
                    const opener = s.icon === 'account' && s.el.closest('#music-server')?.querySelector<HTMLButtonElement>('[data-profile-open]');
                    if (opener) { opener.click(); return }
                    returnTo.current = window.scrollY;
                    revealSetting(s.el, null, 'start');
                  }}>
                    <Icon name={s.icon} />
                    <span>{s.short}</span>
                  </button>
                </li>
              ))}
          </CategoryStrip>
        )
      )}
    </div>
  );
}

export function MoreSettings(){
  const host=useRef<HTMLDivElement>(null);
  const [next,setNext]=useState<HTMLDetailsElement>();
  useEffect(()=>{
    const content=host.current?.parentElement;
    if(!content)return;
    const scan=()=>{
      const topics=[...content.querySelectorAll<HTMLDetailsElement>('.settings-topic')];
      const last=topics.filter(t=>t.open).at(-1);
      setNext(last?topics[topics.indexOf(last)+1]:undefined);
    };
    scan();
    const observer=new MutationObserver(scan);
    observer.observe(content,{childList:true,attributes:true,attributeFilter:['open'],subtree:true});
    return ()=>observer.disconnect();
  },[]);
  const label=next?.querySelector<HTMLElement>('summary')?.dataset.topic;
  return <div ref={host}>{next&&label&&<NextPage cursor={label} scrollOnly load={()=>{
    next.dataset.continued='true';
    next.open=true;
  }}>Continue to {label}</NextPage>}</div>;
}
