import { radioNative } from './radio-transport';
import { publicUrl, type RadioStation } from './radio';
import { readPlaces, savePlaces, type RadioPlace } from './radio-places';

const starsKey = 'airwave:radio-stations';
const filtersKey = 'airwave:radio-filters';
const cursorKey = 'jplay.radio-cursor';
export const radioViewChanged = 'jplay-radio-view';
const same = (a:unknown,b:unknown) => JSON.stringify(a) === JSON.stringify(b);
export type RadioFilters = {country:string; tag:string; language:string};
type RadioState = {stations:RadioStation[]; places:RadioPlace[]; filters:RadioFilters};
type RadioCursor = {library:string; version:string; ids:string[]; places:RadioPlace[]; filters:RadioFilters};
export type RadioReply = {version:string} & Partial<RadioState>;

function parse<T>(key:string):T|undefined {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined; } catch { return; }
}
const filters = (v?:Partial<RadioFilters>):RadioFilters => ({
  country:typeof v?.country==='string'?v.country.slice(0,100):'',
  tag:typeof v?.tag==='string'?v.tag.slice(0,100):'',
  language:typeof v?.language==='string'?v.language.slice(0,100):'',
});
export const readRadioFilters=()=>filters(parse<RadioFilters>(filtersKey));
export function saveRadioFilters(value:RadioFilters) {
  const next=filters(value);
  if(same(next,readRadioFilters()))return;
  try { localStorage.setItem(filtersKey,JSON.stringify(next)); } catch { return; }
  window.dispatchEvent(new Event('jplay-settings-saved'));
}
function stations(value:unknown):RadioStation[] {
  return Array.isArray(value)?value.filter(s=>s && typeof s.id==='string' && typeof s.name==='string' &&
    typeof s.url==='string' && publicUrl(s.url) && Array.isArray(s.tags)).slice(0,500):[];
}
export const readRadioStars=()=>stations(parse(starsKey));
export function storeRadioStars(list:RadioStation[],edited=false) {
  localStorage.setItem(starsKey,JSON.stringify(list));
  if(edited)window.dispatchEvent(new Event('jplay-settings-saved'));
}

export async function favouriteStations(): Promise<RadioStation[]> {
  if(!window.AirwaveNative?.docker) {
    try { const v = await radioNative<{ stations: RadioStation[] }>({ op: 'favourites' }); if (Array.isArray(v.stations)) { storeRadioStars(v.stations); return v.stations; } } catch { /* older shells retain local stations */ }
  }
  return readRadioStars();
}
export async function saveFavouriteStations(stations: RadioStation[],edited=true): Promise<RadioStation[]> {
  const v = window.AirwaveNative?.docker ? {stations:stations.slice(0,500)} : await radioNative<{ stations: RadioStation[] }>({ op: 'favourites', stations });
  if (!Array.isArray(v.stations)) throw Error('The station list could not be saved');
  storeRadioStars(v.stations,edited); window.dispatchEvent(new Event('airwave-radio-favourites')); return v.stations;
}
/** CAR-RADIO-FILTERS-001: the places saved in the Radio tab, so Android Auto can offer them as location presets.
 *  Best effort: a shell without the op (Windows, older Android) simply has no car to tell. */
export async function shareRadioPlaces(places: readonly RadioPlace[]): Promise<void> {
  if(window.AirwaveNative?.docker)return;
  try { await radioNative({ op: 'places', places: places.map(({ selected: _s, ...p }) => p) }); } catch { /* no car on this shell */ }
}

/** Android's foreground and playback WebViews share localStorage and one
 * native favorites list with Auto. Docker already scopes storage to the
 * current signed-in session, with separate persistent guest storage. */
export async function beginRadioSync(library:string,phone:boolean) {
  if(typeof window==='undefined'||typeof localStorage==='undefined')return;
  const native=phone||window.AirwaveNative?.desktopHub;
  if(native)await favouriteStations();
  const local=():RadioState=>({stations:readRadioStars(),places:readPlaces(),filters:readRadioFilters()});
  const before=local();
  const previous=parse<RadioCursor>(cursorKey);
  const switching=previous!=null&&previous.library!==library;
  const base=switching?undefined:previous;
  const ids=new Set(base?.ids);
  const priorPlaces=new Map(base?.places?.map(p=>[p.id,p]));
  const dirtyFilters:Partial<RadioFilters>={};
  for(const key of ['country','tag','language'] as const) {
    if(before.filters[key] !== (base?.filters[key]??''))dirtyFilters[key]=before.filters[key];
  }
  const delta=switching?{}:{
    version:base?.version,
    stations:before.stations.filter(s=>!ids.has(s.id)),
    removedStations:[...ids].filter(id=>!before.stations.some(s=>s.id===id)),
    places:before.places.filter(p=>!same(priorPlaces.get(p.id),p)),
    removedPlaces:[...priorPlaces.keys()].filter(id=>!before.places.some(p=>p.id===id)),
    filters:dirtyFilters,
  };
  async function receive(reply?:RadioReply) {
    // Older hubs ignore the optional section. Keep this device's changes for
    // the next compatible sync. Never copy a linked library to guest storage.
    if(!reply?.version||!Array.isArray(reply.stations)||!Array.isArray(reply.places)||!reply.filters)return;
    if(window.AirwaveNative?.docker&&!window.AirwaveNative.linked)return;
    if(!same(local(),before)){
      // A star followed by an unstar during this request must produce a
      // removal on the next one. Acknowledge the sent snapshot only, then
      // ask for the full result again to retain other devices' changes.
      if(!switching)localStorage.setItem(cursorKey,JSON.stringify({
        library,version:'pending',ids:before.stations.map(s=>s.id),places:before.places,filters:before.filters,
      } satisfies RadioCursor));
      return;
    }
    const next=stations(reply.stations);
    const starUpdate=!same(next.map(s=>s.id),before.stations.map(s=>s.id));
    if(starUpdate){
      if(native)await saveFavouriteStations(next,false);
      else {
        storeRadioStars(next);
        window.dispatchEvent(new Event('airwave-radio-favourites'));
      }
    }
    const places=savePlaces(reply.places);
    const selected=filters(reply.filters);
    localStorage.setItem(filtersKey,JSON.stringify(selected));
    const cursor:RadioCursor={library,version:reply.version,ids:next.map(s=>s.id),places,filters:selected};
    localStorage.setItem(cursorKey,JSON.stringify(cursor));
    if(!same(before.places,places)||!same(before.filters,selected)) {
      window.dispatchEvent(new Event(radioViewChanged));
      if(phone&&native)await shareRadioPlaces(places);
    }
  }
  return {delta,receive};
}

// A sync applied in Android's service also updates a mounted Radio tab.
export function radioStorageChanged(e:StorageEvent) {
  if(e.key===starsKey)window.dispatchEvent(new Event('airwave-radio-favourites'));
  if(e.key===filtersKey||e.key==='airwave:radio-places')window.dispatchEvent(new Event(radioViewChanged));
}
