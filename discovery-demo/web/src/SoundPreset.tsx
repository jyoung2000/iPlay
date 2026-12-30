import { useState } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { Settings } from './api';
import { allAlgorithms, findAlgorithm } from './engine/algorithms';
import { clearAlgorithmDrafts } from './useAlgorithmDraft';
import { saveAlgorithmSettings, useAlgorithmLabel } from './useAlgorithms';

export function SoundPreset({settings,onSaved,manage}:{
  settings:Settings|null;onSaved:(next:Settings)=>void;manage:()=>void;
}){
  const [pending,setPending]=useState('');
  const [error,setError]=useState(false);
  const label=useAlgorithmLabel();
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
    <label className="sound__preset">
      <span>Current algorithm</span>
      <span className="sound__choice">
        <select value={pending||active.id} disabled={!settings||!!pending}
          onChange={e=>void change(e.target.value)}>
          {allAlgorithms(presets).map(a=><option key={a.id} value={a.id}>{label(a)}</option>)}
          <option value="">Manage algorithms…</option>
        </select>
        <span aria-hidden="true"><Glyph name="chevron-down" size={14}/></span>
      </span>
    </label>
    {error&&<span role="alert">Could not switch algorithms. Try again.</span>}
  </>;
}
