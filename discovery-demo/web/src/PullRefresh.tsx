import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { RefreshGlyph } from './icons';
import './pull-refresh.css';

/** MOBILE-PULL-REFRESH-001: pulling down from the top of a phone screen shows a
 * rotating refresh arrow; releasing past the threshold reloads the page so it
 * picks up the latest deployed build. The page itself keeps scrolling normally
 * (the touch listeners are passive), so a pull only starts at the very top. */
const THRESHOLD = 64;
const MAX_PULL = 96;

export function PullRefresh() {
  const [distance, setDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const state = useRef({ startX: 0, startY: 0, tracking: false, dragging: false, distance: 0 });
  const busy = useRef(false);

  useEffect(() => {
    const isMobile = () => window.matchMedia?.('(pointer: coarse)')?.matches || window.innerWidth <= 899;
    const start = (e: TouchEvent) => {
      if (busy.current || !isMobile() || window.scrollY > 0 || e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (!touch) return;
      state.current = { startX: touch.clientX, startY: touch.clientY, tracking: true, dragging: false, distance: 0 };
    };
    const move = (e: TouchEvent) => {
      const s = state.current;
      if (!s.tracking || e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (!touch) return;
      const dx = touch.clientX - s.startX;
      const dy = touch.clientY - s.startY;
      if (!s.dragging) {
        if (dy < 8 || Math.abs(dx) > Math.abs(dy) || window.scrollY > 0) return;
        s.dragging = true;
      }
      const next = Math.min(MAX_PULL, Math.max(0, dy * 0.45));
      s.distance = next;
      setDistance(next);
    };
    const finish = () => {
      const s = state.current;
      if (!s.tracking) return;
      s.tracking = false;
      s.dragging = false;
      if (s.distance >= THRESHOLD) {
        busy.current = true;
        setRefreshing(true);
        setDistance(MAX_PULL);
        window.setTimeout(() => window.location.reload(), 650);
      } else {
        setDistance(0);
      }
    };
    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', finish);
    window.addEventListener('touchcancel', finish);
    return () => {
      window.removeEventListener('touchstart', start);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', finish);
      window.removeEventListener('touchcancel', finish);
    };
  }, []);

  const shown = refreshing || distance > 0;
  const ready = refreshing || distance >= THRESHOLD;
  return (
    <div className={`pullref${shown ? ' is-on' : ''}`} data-refreshing={refreshing || undefined}
      data-ready={ready || undefined} aria-live="polite" aria-hidden={!shown}
      style={{ '--pull': `${distance}px`, '--pull-turn': `${distance * 3}deg` } as CSSProperties}>
      <span className="pullref__disc" aria-hidden="true">
        <RefreshGlyph size={18} />
      </span>
      <span className="pullref__label">{refreshing ? 'Refreshing…' : ready ? 'Release to refresh' : 'Pull to refresh'}</span>
    </div>
  );
}
