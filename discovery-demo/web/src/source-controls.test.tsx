// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {api,type Settings,type SearchResponse} from './api';
import {SoundPreset} from './SoundPreset';
import {SoundCard} from './SoundCard';
import {QueueHistory} from './QueueHistory';
import {BUILT_IN_ALGORITHM,createFrom} from './engine/algorithms';
import {favArtistsStore} from './fav-artists-store';

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()});

it('keeps Current algorithm visible and accessible in Your sound before the first play and when collapsed',()=>{
  const settings={algorithms:[createFrom(BUILT_IN_ALGORITHM,'Drive','drive')],active_algorithm:'drive'} as Settings;
  render(<SoundCard taste={null} listening={false} preset={
    <SoundPreset settings={settings} onSaved={vi.fn()} manage={vi.fn()}/>
  }/>);
  const toggle=screen.getByRole('button',{name:/Your sound/});
  for(const [step,expanded] of [false,true,false].entries()){
    if(step)fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe(String(expanded));
    const picker=screen.getByRole('combobox',{name:'Current algorithm'}) as HTMLSelectElement;
    expect(screen.getByText('Current algorithm').closest('label')?.control).toBe(picker);
    expect(screen.queryByText(/preset/i)).toBeNull();
    expect(picker.selectedOptions[0]?.textContent).toBe('Drive');
    expect(picker.disabled).toBe(false);
  }
});

it('changes the real algorithm, refreshes its artists and keeps the previous preset on failure',async()=>{
  const settings={algorithms:[createFrom(BUILT_IN_ALGORITHM,'Drive','drive')],active_algorithm:BUILT_IN_ALGORITHM.id} as Settings;
  const active={...settings,active_algorithm:'drive'};
  const save=vi.spyOn(api,'putSettings').mockResolvedValueOnce(active).mockRejectedValueOnce(Error());
  const artists=vi.spyOn(favArtistsStore,'reload').mockResolvedValue(undefined);
  const onSaved=vi.fn(),manage=vi.fn();
  const {rerender}=render(<SoundPreset settings={settings} onSaved={onSaved} manage={manage}/>);
  const select=screen.getByLabelText('Current algorithm') as HTMLSelectElement;
  fireEvent.change(select,{target:{value:'drive'}});
  await waitFor(()=>expect(onSaved).toHaveBeenCalledWith(active));
  expect(save).toHaveBeenCalledWith({active_algorithm:'drive'});
  expect(artists).toHaveBeenCalledOnce();
  rerender(<SoundPreset settings={active} onSaved={onSaved} manage={manage}/>);
  fireEvent.change(select,{target:{value:BUILT_IN_ALGORITHM.id}});
  await screen.findByRole('alert');
  expect(select.value).toBe('drive');
  fireEvent.change(select,{target:{value:''}});
  expect(manage).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledTimes(2);
});

it('uses imported artwork outside the queue and shares a matching lookup for repeated bare notifications',async()=>{
  vi.stubGlobal('IntersectionObserver',undefined);
  const title='First',artist='Author',artwork='https://i.scdn.co/image/a12345678901234567890';
  const row={at:Date.now()-10,id:'a',title,artist,imported:true};
  vi.spyOn(api,'youtubeHistory').mockResolvedValue({plays:[row,{...row,at:row.at-1},{...row,at:row.at-2,id:'b',title:'Second',artwork}]});
  const right='https://i.ytimg.com/vi/12345678901/hqdefault.jpg';
  const search=vi.spyOn(api,'search').mockResolvedValue({results:[
    {title,artists:['Someone else'],artwork:'https://example.org/wrong'},
    {title,artists:[artist],artwork:right}
  ]} as SearchResponse);
  const play=vi.fn();
  const {container}=render(<QueueHistory items={[]} play={play} actions={null}/>);
  await waitFor(()=>expect(Array.from(container.querySelectorAll('img'),img=>img.src)).toEqual([right,right,artwork]));
  expect(search).toHaveBeenCalledOnce();
  expect(search).toHaveBeenCalledWith('First Author',expect.anything(),['apple','deezer'],undefined,true);
  fireEvent.click(screen.getAllByRole('button',{name:'Play First'})[0]!);
  expect(play).toHaveBeenCalledWith(row,undefined);
});
