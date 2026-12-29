import { useState } from 'react';
import type { Settings } from './api';
import { allAlgorithms, findAlgorithm } from './engine/algorithms';
import { clearAlgorithmDrafts } from './useAlgorithmDraft';
import { saveAlgorithmSettings } from './useAlgorithms';

export function SoundPreset({settings,onSaved,manage}:{
  settings:Settings|null;onSaved:(next:Settings)=>void;manage:()=>void;
}){
  const [pending,setPending]=useState('');
  const [error,setError]=useState(false);
  const presets=settings?.algorithms??[];
  const active=findAlgorithm(presets,settings?.active_algorithm);
  async function change(id:string){
    if(!id){manage();return}
    if(!settings || id===active.id || pending)return;
    setPending(id);
    setError(false);
    try{
      const saved=await saveAlgorithmSettings({active_algorithm:id});
      clearAlgorithmDrafts();
      onSaved(saved);
    }catch{setError(true)}
    finally{setPending('')}
  }
  return <>
    <label className="sound__preset">Listening preset
      <select className="field" value={pending||active.id} disabled={!settings||!!pending}
        aria-label="Listening algorithm preset" onChange={e=>void change(e.target.value)}>
        {allAlgorithms(presets).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
        <option value="">Manage presets…</option>
      </select>
    </label>
    {error&&<span role="alert">Could not switch listening presets. Try again.</span>}
  </>;
}
