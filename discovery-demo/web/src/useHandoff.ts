import { useEffect, useRef, useState } from 'react';
import { hubRequest } from './engine/downloads';
import { listeningId } from './engine/session';
import { watchLinkedQueue } from './engine/queue-watch';
import { engineState } from './engine/native-engine';
import { HandoffClient, type Handoff, type PlayOrder, type Progress } from './engine/handoff';

const client='page-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
export function useHandoff(library:string|undefined, playback:Omit<PlayOrder,'session'>, blocked:boolean,localPlayingKey?:string) {
  const latest=useRef(playback);
  latest.current=playback;
  const [incoming,setIncoming]=useState<Handoff|null>(null);
  const phone=!!window.AirwaveNative?.hubAvailable?.() && !window.AirwaveNative?.docker;
  const playbackClient=useRef<HandoffClient|null>(null);
  useEffect(()=>{
    if(!library||(!window.AirwaveNative?.docker&&!window.AirwaveNative?.desktopHub&&!phone))return;
    return watchLinkedQueue(library,client,body=>hubRequest('playhead',body),
      revision=>playbackClient.current?.remoteChanged(revision),()=>phone&&!!engineState());
  },[library,phone]);
  const priorSong=useRef('');
  useEffect(()=>{
    if(!library){priorSong.current='';return}
    if(blocked||!localPlayingKey||localPlayingKey.startsWith('imported:'))return;
    const identity=library+'\n'+localPlayingKey;
    if(priorSong.current===identity)return;
    priorSong.current=identity;
    window.dispatchEvent(new Event('jplay-queue-edited'));
  },[library,localPlayingKey,blocked]);
  const context=()=>({...latest.current,session:listeningId()});
  const signature=phone&&library?JSON.stringify(playback):'';
  useEffect(()=>{
    if(!library || !phone)return;
    const id=setTimeout(()=>{
      void hubRequest('session-control',{library,automatic:true,...context()}).catch(()=>{});
    },200);
    return ()=>clearTimeout(id);
  },[signature,phone,library]);
  useEffect(()=>{
    setIncoming(null);
    if(!library||(!window.AirwaveNative?.docker&&!window.AirwaveNative?.desktopHub)||blocked)return;
    const controller=new HandoffClient(library,client,context,request=>hubRequest('playhead',request),
      (point,takeover)=>{
        if(takeover)window.dispatchEvent(new Event('jplay-yield-playback'));
        setIncoming(point);
      });
    playbackClient.current=controller;
    const progress=(event:Event)=>{
      const {value,seek}=(event as CustomEvent<{value:Progress;seek:boolean}>).detail;
      if(value.playing)setIncoming(null);
      controller.observe(value,seek);
    };
    const clear=()=>{controller.clear();setIncoming(null)};
    const tick=()=>{if(!document.hidden)void controller.poll()};
    const timer=setInterval(tick,8000);
    window.addEventListener('jplay-progress',progress);
    window.addEventListener('jplay-clear-playback',clear);
    document.addEventListener('visibilitychange',tick);
    tick();
    return ()=>{
      controller.dispose();
      playbackClient.current=null;
      clearInterval(timer);
      window.removeEventListener('jplay-progress',progress);
      window.removeEventListener('jplay-clear-playback',clear);
      document.removeEventListener('visibilitychange',tick);
    };
  },[library,blocked]);
  return {incoming};
}
