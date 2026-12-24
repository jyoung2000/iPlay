// @vitest-environment happy-dom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {beginRadioSync,readRadioStars,readRadioFilters,saveRadioFilters,storeRadioStars} from './radio-library';
import {readPlaces,savePlaces,type RadioPlace} from './radio-places';
import type {RadioStation} from './radio';
import * as client from './radio-client';
import * as downloads from './downloads';
import {syncHub} from './hub-sync';
import {MemoryBackend,Store} from './store';

const station=(id:string):RadioStation=>({id,name:id,url:'https://radio.example/'+id,image:'',homepage:'',country:'',countryCode:'',
  region:'',language:'',tags:['jazz'],codec:'',bitrate:0,latitude:null,longitude:null});
const place:RadioPlace={id:'us',label:'USA',query:'USA',countryCode:'US',lat:40,lon:-90,radiusKm:0,city:'',region:'',kind:'country',selected:true};
const presets={language:'english',country:'',tag:'jazz'};
const clear={language:'',country:'',tag:''};
const snap={version:'1',stations:[station('a')],places:[place],filters:presets};
function nativeRadioFixture(){
  const state:{stations:RadioStation[];places:Omit<RadioPlace,'selected'>[];ops:string[]}={stations:[],places:[],ops:[]};
  vi.spyOn(globalThis,'fetch').mockImplementation(async input=>{
    const request=JSON.parse(new URL(String(input),'https://local.test').searchParams.get('q')!);
    state.ops.push(request.op);
    if(request.stations)state.stations=request.stations;
    if(request.places)state.places=request.places;
    return Response.json({stations:state.stations,places:state.places});
  });
  return state;
}
beforeEach(()=>{
  localStorage.clear();
  vi.stubGlobal('AirwaveNative',{docker:true,linked:true});
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();localStorage.clear()});

describe('radio station and filter sync',()=>{
  it('starts with device saves, skips acknowledged values and reports explicit clears',async()=>{
    const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('offline'));
    await client.saveFavouriteStations(snap.stations);
    expect(await client.favouriteStations()).toEqual(snap.stations);
    expect(fetch).not.toHaveBeenCalled();
    savePlaces([place]);
    saveRadioFilters(presets);
    const first=await beginRadioSync('one',false);
    expect(first?.delta).toMatchObject({stations:snap.stations,places:[place],filters:{language:'english',tag:'jazz'}});
    await first?.receive(undefined); // legacy server
    expect((await beginRadioSync('one',false))?.delta).toEqual(first?.delta);
    await first?.receive(snap);
    expect((await beginRadioSync('one',false))?.delta).toMatchObject({version:'1',stations:[],places:[],filters:{}});
    await client.saveFavouriteStations([]);
    savePlaces([]);
    saveRadioFilters(clear);
    expect((await beginRadioSync('one',false))?.delta).toMatchObject({removedStations:['a'],removedPlaces:['us'],filters:{language:'',tag:''}});
  });
  it('hydrates Android native favorites and car places, and sends later car edits back',async()=>{
    vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
    const native=nativeRadioFixture();
    const {selected:_selected,...carPlace}=place;
    await (await beginRadioSync('one',true))?.receive(snap);
    expect(native.stations).toEqual(snap.stations);
    expect(native.places).toEqual([carPlace]);
    expect(readRadioFilters()).toEqual(presets);
    native.stations=[station('b')];
    expect((await beginRadioSync('one',true))?.delta).toMatchObject({stations:[station('b')],removedStations:['a']});
    const other=await beginRadioSync('two',true);
    expect(other?.delta).toEqual({});
    await other?.receive({version:'2',stations:[],places:[],filters:clear});
    expect(native.stations).toEqual([]);
    expect(native.places).toEqual([]);
    expect(readPlaces()).toEqual([]);
    expect(readRadioFilters()).toEqual(clear);
  });
  it('does not overwrite a newer local edit or copy account data into a guest session',async()=>{
    const first=await beginRadioSync('one',false);
    storeRadioStars([station('late')]);
    await first?.receive(snap);
    expect(readRadioStars()).toEqual([station('late')]);
    vi.stubGlobal('AirwaveNative',{docker:true,linked:false});
    await (await beginRadioSync('one',false))?.receive(snap);
    expect(readRadioStars()).toEqual([station('late')]);
    expect(readPlaces()).toEqual([]);
  });
  it('tracks an unstar while the initial star request is in flight',async()=>{
    storeRadioStars(snap.stations);
    const pending=await beginRadioSync('one',false);
    storeRadioStars([]);
    await pending?.receive(snap);
    expect(readRadioStars()).toEqual([]);
    expect((await beginRadioSync('one',false))?.delta).toMatchObject({removedStations:['a']});
  });
  it('uses the desktopHub sync dispatcher and writes Windows native favorites before re-opening the tab',async()=>{
    vi.stubGlobal('AirwaveNative',{desktopHub:true});
    const native=nativeRadioFixture();
    const hub=vi.spyOn(downloads,'hubRequest').mockImplementation(async action=>action==='info'
      ?{connected:true,web:true,library:'windows',viewer:true}
      :{radio:snap,rev:0,records:{},deleted:[],feedback:[],conflicts:[]});
    const store=await Store.open(new MemoryBackend());
    await syncHub(store);
    expect(hub).toHaveBeenCalledWith('sync',expect.objectContaining({radio:expect.objectContaining({stations:[]})}));
    expect(native.ops).toEqual(['favourites','favourites']);
    expect(await client.favouriteStations()).toEqual(snap.stations);
    await client.saveFavouriteStations([]);
    await syncHub(store);
    expect(hub).toHaveBeenLastCalledWith('sync',expect.objectContaining({radio:expect.objectContaining({removedStations:['a']})}));
  });
});
