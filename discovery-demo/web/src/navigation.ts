import { useLayoutEffect, useRef } from 'react';

declare global {
  interface Window { __jplayBack?: () => boolean }
}

const PAGE_BACK = 'jplay-page-back';

/** A tab can unwind its own temporary UI before the application pops the tab. */
export function usePageBack(action: () => boolean) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; });
  useLayoutEffect(() => {
    const handle = (event: Event) => {
      if (!event.defaultPrevented && latest.current()) event.preventDefault();
    };
    window.addEventListener(PAGE_BACK, handle);
    return () => window.removeEventListener(PAGE_BACK, handle);
  }, []);
}

export function useAppBack(detail: (() => void) | null, previous: () => boolean) {
  useLayoutEffect(() => {
    const back = () => {
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],dialog[open]');
      const dialog = Array.from(dialogs).reverse().find(d => !d.closest('[hidden]'));
      if (dialog) {
        const target = dialog.contains(document.activeElement) ? document.activeElement! : dialog;
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        return true;
      }
      if (detail) { detail(); return true; }
      if (!window.dispatchEvent(new Event(PAGE_BACK, { cancelable: true }))) return true;
      return previous();
    };
    const key = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && (event.key === 'GoBack' || event.key === 'BrowserBack' ||
        (event.altKey && event.key === 'ArrowLeft')) && back()) event.preventDefault();
    };
    window.__jplayBack = back;
    window.addEventListener('keydown', key);
    return () => {
      if (window.__jplayBack === back) delete window.__jplayBack;
      window.removeEventListener('keydown', key);
    };
  }, [detail, previous]);
}
