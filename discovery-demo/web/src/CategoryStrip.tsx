import { useEffect, useRef, useState, type ReactNode } from 'react';
import './settings-nav.css';

/** Single row on every device. Keep whole labels visible when scrolling by touch or keyboard. */
export function CategoryStrip({label, children, group = false}: {
  label: string; children: ReactNode; group?: boolean;
}) {
  const strip = useRef<HTMLUListElement>(null);
  const [edge, setEdge] = useState<'next' | 'previous' | null>(null);
  useEffect(() => {
    const row = strip.current!;
    const measure = () => {
      const total = row.parentElement!.clientWidth;
      setEdge(row.scrollWidth <= total + 1 ? null :
        row.scrollWidth - row.clientWidth - row.scrollLeft > 1 ? 'next' : 'previous');
    };
    measure();
    row.addEventListener('scroll', measure, {passive: true});
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(row);
    return () => { row.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, [children]);

  return <div className="snav__menu" role={group ? 'group' : 'navigation'} aria-label={label}>
    <ul ref={strip} onKeyDown={e => {
      if (!['ArrowRight','ArrowLeft','Home','End'].includes(e.key)) return;
      const items = [...e.currentTarget.querySelectorAll('button')];
      const index = items.indexOf(e.target as HTMLButtonElement);
      if (index < 0) return;
      e.preventDefault();
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 :
        (index + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
      items[to]?.focus();
    }}>{children}</ul>
    {edge && <button type="button" className="snav__scroll" aria-label={edge === 'next' ? 'More sections' : 'First sections'}
      onClick={() => {
        const row = strip.current!;
        row.scrollLeft = edge === 'next' ? row.scrollLeft + row.clientWidth * .85 : 0;
      }}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path d={edge === 'next' ? 'm9 5 7 7-7 7' : 'm15 5-7 7 7 7'} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    </button>}
  </div>;
}
