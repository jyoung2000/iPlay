import { useEffect, useId, useState } from 'react';
import { appleTouch } from './engine/apple-touch';
import './home-screen-install.css';

const installed = () => typeof window !== 'undefined' && (
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  window.matchMedia?.('(display-mode: standalone)').matches === true
);

/** Safari handles installation in its Share sheet. This disclosure never
 * copies the current URL, which can include a temporary recovery parameter. */
export function HomeScreenInstall() {
  const [standalone, setStandalone] = useState(installed);
  const [open, setOpen] = useState(false);
  const heading = useId(), steps = useId();
  const eligible = typeof window !== 'undefined' && !!window.AirwaveNative?.docker && appleTouch();

  useEffect(() => {
    if (!eligible) return;
    const mode = window.matchMedia?.('(display-mode: standalone)');
    const update = () => setStandalone(installed());
    const added = () => setStandalone(true);
    mode?.addEventListener?.('change', update);
    window.addEventListener('appinstalled', added);
    return () => {
      mode?.removeEventListener?.('change', update);
      window.removeEventListener('appinstalled', added);
    };
  }, [eligible]);

  if (!eligible || standalone) return null;
  const device = /iPhone|iPod/i.test(navigator.userAgent) ? 'iPhone' : 'iPad';
  return (
    <section className="discovery-settings home-install" aria-labelledby={heading}>
      <div className="home-install__row">
        <img src="/brand/apple-touch-icon.png" width="44" height="44" alt="" />
        <div className="home-install__copy">
          <h3 id={heading}>jPlay for {device}</h3>
          <p className="note">Open jPlay in its own window from your Home Screen.</p>
        </div>
        <button type="button" className="push" aria-expanded={open} aria-controls={steps}
          onClick={() => setOpen(value => !value)}>
          {open ? 'Hide steps' : 'Add to Home Screen'}
        </button>
      </div>
      <ol id={steps} hidden={!open} className="home-install__steps">
        <li>Open this page in <strong>Safari</strong> and tap <strong>Share</strong>{' '}
          <svg aria-hidden="true" viewBox="0 0 20 22" width="17" height="19" fill="none"
            stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 8H3a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-3M10 14V2m-4 4 4-4 4 4" />
          </svg>.</li>
        <li>Choose <strong>Add to Home Screen</strong>. Scroll down in the menu if needed.</li>
        <li>Turn on <strong>Open as Web App</strong> if shown, then tap <strong>Add</strong>.</li>
      </ol>
    </section>
  );
}
