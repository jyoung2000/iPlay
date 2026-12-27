import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Marquee, TAG_MARQUEE_SPEED } from './Marquee';
import './tag-strip.css';

/** Width that shows the first two tags whole; null when there are two or fewer (they fit as they are). */
export function twoTagCap(rects: readonly Pick<DOMRect, 'left' | 'right'>[]): number | null {
  if (rects.length <= 2) return null;
  return Math.ceil(rects[1]!.right - rects[0]!.left);
}

/**
 * TAG-STRIP-001 (owner, 2026-11-19): "only show 1-2 tags at a time depending on screen space, the tags should be inline
 * and scroll or marquis through all tags if it goes past 2 tags". One line, as wide as the first two tags (narrower if
 * the row is), and the rest glide into view with the same marquee as cut-off song names (paused under reduced motion).
 */
export function TagStrip({ children, className, label = 'Song details', title }: { children: ReactNode; className?: string; label?: string; title?: string }) {
  // Wrapped listing badges need neither duplicate marquee content nor layout reads.
  if (className === 'rec__facts' || className === 'radio-station__tags' || className === 'track__facts') {
    return <span className={(className + ' tag-strip tag-strip--wrapped')} aria-label={label} title={title}>{children}</span>;
  }
  return <MovingTags className={className} label={label} title={title}>{children}</MovingTags>;
}

function MovingTags({ children, className, label = 'Song details', title }: { children: ReactNode; className?: string; label?: string; title?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [cap, setCap] = useState<number | null>(null);
  // PLAY-FAST-WIN-001 (owner, 2026-12-06: starting a downloaded song took too long): this used to re-measure every
  // tag of every row on EVERY render, because `children` is a new array each time — a forced layout of the whole
  // list (~250 ms on a long queue) on each press of Play. Now a row is measured when its tags change (read from the
  // DOM, which costs no layout) and, as before, when its size changes (ResizeObserver).
  const seen = useRef<string | null>(null);
  const ro = useRef<ResizeObserver | null>(null);
  const watched = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    const measure = () => {
      const now = box.current;
      if (now) setCap(twoTagCap([...now.querySelectorAll('.mq__inner > *')].map((t) => t.getBoundingClientRect())));
    };
    const inner = b.querySelector('.mq__inner');
    if (typeof ResizeObserver === 'function' && inner !== watched.current) {
      ro.current ??= new ResizeObserver(measure);
      ro.current.disconnect();
      if (inner) ro.current.observe(inner);
      watched.current = inner;
    }
    const sig = `${inner?.childElementCount ?? 0}\u0000${inner?.textContent ?? ''}`;
    if (sig === seen.current) return;
    seen.current = sig;
    measure();
  });
  useEffect(() => () => { ro.current?.disconnect(); ro.current = null; watched.current = null; }, []);
  return (
    <span ref={box} className={`${className ? `${className} ` : ''}tag-strip`} aria-label={label} title={title}
      style={cap ? ({ '--tag-cap': `${cap}px` } as CSSProperties) : undefined}>
      <Marquee speed={TAG_MARQUEE_SPEED}>{children}</Marquee>
    </span>
  );
}
