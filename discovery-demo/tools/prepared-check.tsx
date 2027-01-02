// Entry point for prepared-check.mjs. Only the device's library and network are fixtures.
import { useRef, useState, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { Player } from '../web/src/Player';
import { RowPlayButton } from '../web/src/RowPlay';
import { QueuePreparation } from '../web/src/QueuePreparation';
import { useCardCache } from '../web/src/useCardCache';
import { useSongCard } from '../web/src/card-cache-context';
import { localLibrary } from '../web/src/engine/local-audio';
import { receiveSources, requestSources } from '../web/src/engine/hub-sources';
import { readySources } from '../web/src/engine/ready-source';

const noop = () => {};
const tracks = Array.from({length: window.trackCount}, (_,i) => ({
  key:'test-'+i, title:'Test '+i, artist:'Probe', provider:'deezer', platform_id:String(i), duration:6
}));
const pairs = tracks.map((t,i) => [t.key, 'https://soundcloud.com/probe/test-'+i]);
if (window.AirwaveNative.docker) {
  requestSources('test');
  receiveSources('test',{cachedSources:pairs, sourceVersion:'1'});
} else {
  readySources.rememberMany(pairs.map(([key,url]) => ({key,url})));
  localLibrary.observe(pairs.map(([,url])=>url));
}
const props = {
  docked:false, canPrev:true, canNext:true, shuffle:false, repeat:'off',
  actions:{flags:{},downloadState:'idle',downloadAvailable:true,onFeedback:noop,onDownload:noop,onDownloads:noop},
  onShuffle:noop,onRepeat:noop,onPrev:noop,onNext:noop,onListen:noop,onWheel:noop,onSelect:noop,onMenu:noop,onPickUpNext:noop,
};
function Row({track,cache,press}) {
  return <RowPlayButton track={track} cache={useSongCard(track.key,cache)} onPlay={press} />;
}
function Check() {
  const [index, set] = useState(-1);
  const readyTap = useRef(null);
  const cache = useCardCache(tracks, new Set());
  const current = tracks[index];
  const playing = useMemo(() => current ? {track:current,playback:{open:[],preview:null,embed:null}} : null, [current]);
  const upNext = useMemo(() => tracks.slice(index+1).map(track=>({...track,track})), [index]);
  const ahead = useMemo(() => tracks.slice(Math.max(index,0)), [index]);
  function press(i) {
    window.started = performance.now();
    window.presses.push(i);
    readyTap.current(tracks[i]);
    set(i);
  }
  return <>
    <div id="rows" data-current={index}>{tracks.map((track,i) => <Row key={track.key} track={track} cache={cache} press={()=>press(i)} />)}</div>
    <QueuePreparation tracks={ahead} playingKey={current?.key} windowsPreload cacheGb={1}
      preload={{target:'count',count:ahead.length,shared:true}}/>
    <Player {...props} playing={playing} upNext={upNext} readyTap={readyTap} canPrev={index > 0} canNext={index < tracks.length-1}
      onNext={()=>press(index+1)} onPrev={()=>press(index-1)}/>
  </>;
}
createRoot(document.getElementById('app')).render(<Check/>);
