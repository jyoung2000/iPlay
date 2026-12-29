import { useEffect, useRef } from 'react';

/** Remains keyboard accessible and works in WebViews without an observer.
 * One automatic request per cursor. A failed page waits for manual retry. */
export function NextPage({cursor, load, children, disabled, scrollOnly=false}: {
  cursor:string|number; load:()=>void; children:React.ReactNode; disabled?:boolean; scrollOnly?:boolean;
}) {
  const button=useRef<HTMLButtonElement>(null);
  const action=useRef(load);
  const requested=useRef<string|number|null>(null);
  action.current=load;
  useEffect(()=>{
    const el=button.current;
    if(requested.current!==cursor)requested.current=null;
    if(!el||disabled||requested.current===cursor||typeof IntersectionObserver!=='function')return;
    let live=true;
    const observer=new IntersectionObserver(entries=>{
      if(!live||!entries.some(e=>e.isIntersecting)||el.disabled||requested.current===cursor)return;
      requested.current=cursor;
      observer.disconnect();
      action.current();
    },{rootMargin:'0px 0px 100px 0px'});
    const observe=()=>observer.observe(el);
    // A short settings page must not advance without a scroll gesture.
    if(scrollOnly)window.addEventListener('scroll',observe,{capture:true,once:true});
    else observe();
    return ()=>{live=false;observer.disconnect();window.removeEventListener('scroll',observe,true)};
  },[cursor,disabled,scrollOnly]);
  return <button ref={button} type="button" className="push next-page" disabled={disabled}
    onClick={()=>{requested.current=cursor;load()}}>{children}</button>;
}
