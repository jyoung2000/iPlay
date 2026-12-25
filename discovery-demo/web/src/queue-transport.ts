import { createContext, useContext, useSyncExternalStore } from 'react';

// Row, cover and list buttons use the live player. Replacing a callback on
// a clock tick must not redraw every song in the queue.
type State = { key:string; list:string|null; paused:boolean; toggle:()=>void };
export class QueueTransport {
  private state: State | null = null;
  private listeners = new Set<()=>void>();
  subscribe = (fn:()=>void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  read = () => this.state;
  publish(next: State | null) {
    const prev=this.state;
    this.state=next;
    if (prev?.key!==next?.key || prev?.paused!==next?.paused || prev?.list!==next?.list)
      for (const fn of this.listeners) fn();
  }
}

export const TransportContext=createContext<QueueTransport|null>(null);
const inert=()=>()=>{};
export function useQueueControl(key:string | undefined, start:()=>void, list?:string|null) {
  const transport=useContext(TransportContext);
  const selected=()=>{
    const state=transport?.read();
    if (!state || (key !== undefined ? state.key!==key : state.list!==list)) return;
    return state;
  };
  const paused=useSyncExternalStore(transport?.subscribe??inert,()=>selected()?.paused);
  return {playing:paused===false, press:()=>{
    const current=selected();
    if (current) current.toggle();
    else start();
  }};
}
