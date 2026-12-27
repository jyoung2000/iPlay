// @vitest-environment happy-dom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,expect,it,vi} from 'vitest';
import {api,type Track} from './api';
import {Search} from './Search';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()});
const id='A123456789012345678901';
const spotify='https://open.spotify.com/track/'+id;
const sc='https://soundcloud.com/artist/fixture';
const base={key:'example',title:'Downstream',artist:'River',artists:['River'],duration:149};
const cases=[
  {provider:'spotify',input:'spotify:track:'+id,url:spotify,player:'https://open.spotify.com/embed/track/'+id},
  {provider:'soundcloud',input:'m.soundcloud.com/artist/fixture',url:sc,player:'https://w.soundcloud.com/player/'},
] as const;
for(const entry of cases)for(const shell of ['docker','windows','android']){
 it(shell+' uses the canonical '+entry.provider+' link and only loads a web player on request',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  // Keep both iframe navigation and ancillary component requests inside this fixture.
  const {settings}=(window as unknown as {happyDOM:{settings:{fetch:{interceptor:unknown}}}}).happyDOM;
  const previous=settings.fetch.interceptor;
  settings.fetch.interceptor={beforeAsyncRequest:async()=>new Response('{}',{headers:{'Content-Type':'text/html'}})};
  const host=document.createElement('div');
  document.body.append(host);
  const root=createRoot(host);
  const track:Track={...base,id,platform_id:id,provider:entry.provider,url:entry.url};
  vi.stubGlobal('AirwaveNative',{docker:shell==='docker',downloads:()=>{}});
  if(shell==='android')vi.spyOn(navigator,'userAgent','get').mockReturnValue('Android');
  const resolve=vi.spyOn(api,'resolve').mockResolvedValue(entry.provider==='spotify'?
    {kind:'choice',choice:'artist',message:'Choose',track,tracks:[]}:{kind:'track',track,ms:1});
  try{
    await act(async()=>root.render(<Search seeds={[]} onAdd={()=>{}} onPreview={()=>{}} />));
    const input=host.querySelector('input')!;
    await act(async()=>{
     Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,entry.input);
     input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await act(async()=>{input.form!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))});
    expect(resolve).toHaveBeenCalledWith(entry.input,expect.anything());
    expect(host.querySelector('a.openlink')?.getAttribute('href')).toBe(entry.url);
    expect(host.querySelector('iframe')).toBeNull();
    const button=Array.from(host.querySelectorAll('button')).find(b=>b.textContent?.includes(' player'));
    if(shell==='docker'){
      await act(async()=>button!.click());
      expect(host.querySelector('iframe')?.getAttribute('src')).toContain(entry.player);
      await act(async()=>button!.click());
      expect(host.querySelector('iframe')).toBeNull();
    }else expect(button).toBeUndefined();
  }finally{
    await act(async()=>root.unmount());
    host.remove();
    settings.fetch.interceptor=previous;
  }
 });
}
