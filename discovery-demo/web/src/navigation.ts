import { appleTouch } from './engine/apple-touch';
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
  const actions=useRef({detail, previous});
  useLayoutEffect(()=>{actions.current={detail,previous}});
  useLayoutEffect(() => {
    const back = () => {
      const {detail,previous}=actions.current;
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
    const standalone = !!window.AirwaveNative?.docker && appleTouch() && (
      (navigator as Navigator & {standalone?:boolean}).standalone || window.matchMedia?.('(display-mode: standalone)').matches);
    let start: {x:number;y:number;time:number}|undefined;
    const touch=(e:TouchEvent)=>{
      start=undefined;
      const t=e.touches[0];
      if (!t || e.touches.length!==1 || t.clientX>20 || e.defaultPrevented ||
          (e.target instanceof Element && e.target.closest('input,textarea,select,.rail,.tpick,.rec,.track,[role=slider],[role=dialog],dialog'))) return;
      start={x:t.clientX,y:t.clientY,time:e.timeStamp};
    };
    const cancel=()=>{start=undefined};
    const end=(e:TouchEvent)=>{
      const from=start, t=e.changedTouches[0];
      cancel();
      if(!from||!t||e.defaultPrevented||e.touches.length||e.timeStamp-from.time>700)return;
      const dx=t.clientX-from.x;
      if(dx>70 && dx>2*Math.abs(t.clientY-from.y))back();
    };
    if(standalone){
      window.addEventListener('touchstart',touch,{passive:true});
      window.addEventListener('touchcancel',cancel);
      window.addEventListener('touchend',end,{passive:true});
    }
    const key = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && (event.key === 'GoBack' || event.key === 'BrowserBack' ||
        (standalone && event.metaKey && event.key==='[') || (event.altKey && event.key === 'ArrowLeft')) && back()) event.preventDefault();
    };
    window.__jplayBack = back;
    window.addEventListener('keydown', key);
    return () => {
      if (window.__jplayBack === back) delete window.__jplayBack;
      window.removeEventListener('keydown', key);
      window.removeEventListener('touchstart',touch);
      window.removeEventListener('touchend',end);
      window.removeEventListener('touchcancel',cancel);
    };
  }, []);
}
