// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Track } from './api';
import { QueueTransport, TransportContext } from './queue-transport';
import { RowPlayButton, ListPlayButton } from './RowPlay';

afterEach(cleanup);
it('switches only the current song and list controls and sends a second tap to the active deck',()=>{
  const a={key:'a',title:'One'} as Track,b={key:'b',title:'Two'} as Track;
  const t=new QueueTransport(), start=vi.fn(),toggle=vi.fn();
  render(<TransportContext.Provider value={t}>
    <RowPlayButton track={a} cache={null} onPlay={start}/>
    <RowPlayButton track={b} cache={null} onPlay={start}/>
    <ListPlayButton className="list" tracks={[a,b]} list={null} label="Play now playing queue" onClick={start}>Play</ListPlayButton>
    <ListPlayButton className="list" tracks={[a,b]} list="road" label="Play Road" onClick={start}>Play</ListPlayButton>
  </TransportContext.Provider>);
  const button=(name:string)=>screen.getByRole('button',{name});
  fireEvent.click(button('Play One'));
  act(()=>t.publish({key:'a',list:null,paused:false,toggle}));
  expect(button('Pause now playing queue').getAttribute('aria-pressed')).toBe('true');
  expect(button('Play Road')).toBeTruthy();
  fireEvent.click(button('Pause One'));
  act(()=>t.publish({key:'a',list:null,paused:true,toggle}));
  fireEvent.click(button('Play One'));
  act(()=>t.publish({key:'b',list:'road',paused:false,toggle}));
  expect(button('Play now playing queue')).toBeTruthy();
  expect(button('Pause Two')).toBeTruthy();
  expect(button('Play One')).toBeTruthy();
  fireEvent.click(button('Pause Road'));
  expect(toggle).toHaveBeenCalledTimes(3);
  expect(start).toHaveBeenCalledOnce();
  act(()=>t.publish(null));
  expect(screen.queryByRole('button',{name:/^Pause/})).toBeNull();
});
