import { useEffect, useState } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';

/**
 * QUEUE-TOP-001 (owner, 2026-12-08): "On the now playing queue can we make a button that takes the user back to the
 * top".
 * A round button with the up chevron, fixed above the player in the bottom-right corner. It is there only once the
 * queue's heading has scrolled away above the screen, so it never sits over the top of the page for nothing. A press
 * brings the page back to the top — instantly when the listener asked for less motion — and puts keyboard focus on
 * the queue's heading, so focus does not vanish with the button.
 */
export function QueueTop({ headingId }: { headingId: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let frame = 0;
    const check = () => {
      frame = 0;
      const h = document.getElementById(headingId);
      setShown(!!h && h.getBoundingClientRect().bottom < 0);
    };
    const onScroll = () => { if (!frame) frame = (window.requestAnimationFrame ?? ((f: FrameRequestCallback) => window.setTimeout(f, 16)))(check); };
    check();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) (window.cancelAnimationFrame ?? window.clearTimeout)(frame);
    };
  }, [headingId]);
  if (!shown) return null;
  return (
    <button
      className="queue-top"
      type="button"
      aria-label="Back to the top"
      title="Back to the top"
      onClick={() => {
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
        window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
        const h = document.getElementById(headingId);
        if (h) {
          if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
          h.focus({ preventScroll: true });
        }
      }}
    >
      <Glyph name="chevron-up" size={20} />
    </button>
  );
}
