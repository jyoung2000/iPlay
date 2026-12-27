import {useEffect,useState} from 'react';
import {api, type CapabilityState} from './api';
import type { CatalogMatches } from './engine/catalog-recovery';
import './catalog-status.css';

/** Do not spend the shared search allowance on health polling. */
export function CatalogStatus({observed, directFailed}:{observed?:CapabilityState|undefined;directFailed?:boolean|undefined}){
  const [checking,setChecking]=useState(false);
  const [result,setResult]=useState<CatalogMatches>();
  const [error,setError]=useState(false);
  useEffect(()=>{setResult(undefined);setError(false)},[observed?.detail,observed?.state]);
  const check=async()=>{
    setChecking(true);setError(false);
    try{setResult(await api.catalog('Daft Punk'));}
    catch{setError(true);setResult(undefined);}
    finally{setChecking(false)}
  };
  const active=result?result.status==='ok'&&!result.cached:observed?.state==='working';
  return <div className="catalog-check">
    <div><strong>YouTube public catalog</strong>
      <p role="status">{error?'Catalog check failed. Try again later.':result?.detail??observed?.detail??'Not tested. A manual check may use one search.'}</p>
      {directFailed && active && <p>Fallback available for search. Direct access is still limited.</p>}
    </div>
    <button className="push" type="button" disabled={checking} onClick={()=>void check()}>{checking?'Checking…':'Check catalog'}</button>
  </div>;
}

/** Metadata navigation stays independent of the playable list and cannot delay other providers. */
export function CatalogResults({query}:{query:string}){
  const [reply,setReply]=useState<CatalogMatches>();
  useEffect(()=>{
    setReply(undefined);
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{
      if(document.hidden||navigator.onLine===false)return;
      void api.catalog(query,controller.signal).then(r=>{if(!controller.signal.aborted)setReply(r)}).catch(()=>{});
    },850);
    return ()=>{window.clearTimeout(timer);controller.abort()};
  },[query]);
  if(!reply?.items.length)return null;
  return <section className="catalog-results" aria-label="YouTube catalog matches">
    <strong>YouTube · {reply.cached?'Cached matches':'Catalog matches'}</strong>
    <p>Open on YouTube. Playback in jPlay hasn’t been verified.</p>
    {reply.items.slice(0,6).map(item=><a key={item.id} target="_blank" rel="noopener noreferrer" href={'https://www.youtube.com/watch?v='+item.id}>
      <span>{item.title}<small>{item.artist}</small></span><span aria-hidden="true">↗</span>
    </a>)}
  </section>;
}
