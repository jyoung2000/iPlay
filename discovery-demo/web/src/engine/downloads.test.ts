// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { playbackActive } from './downloads';

describe('native playback state', () => {
  afterEach(() => { delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative; });

  it('keeps device-only links out of Docker cache plans, starts and status polls',async()=>{
    const {dl,spotifySearchAvailable}=await import('./downloads');
    const calls:unknown[]=[];
    const downloads=(id:number,json:string)=>{calls.push(JSON.parse(json));window.__awDl!(id,'{}')};
    Object.assign(window,{AirwaveNative:{docker:true,downloads}});
    const good='https://soundcloud.com/fixture/audio';
    await dl.cacheConfig(2,['imported:device',good],[good,'file:///tmp/unavailable']);
    expect(await dl.local('imported:device')).toMatchObject({running:false,file:null});
    await expect(dl.start('imported:device','yt-dlp','original','test')).rejects.toThrow('Source unavailable');
    expect(spotifySearchAvailable()).toBe(false);
    expect(calls).toEqual([{op:'cache-config',limitGb:2,protected:[good],wanted:[good]}]);
  });

  it('asks Docker only about transferable links and retains a numeric retry deadline', async () => {
    const {dl} = await import('./downloads');
    const url = 'https://soundcloud.com/fixture/audio';
    const retryAt = Date.now() + 900000;
    const downloads = vi.fn((id: number, json: string) => {
      const request = JSON.parse(json);
      window.__awDl!(id, JSON.stringify(request.op === 'start'
        ? {error: 'Background retry deferred.', retryAt}
        : {items: {[url]: {cached:true, kept:false}}}));
    });
    Object.assign(window, {AirwaveNative:{docker:true,downloads}});
    const missing = {cached:false,kept:false};
    expect(await dl.localBatch(['imported:device',url,'file:///tmp/unavailable'])).toEqual({
      items:{'imported:device':missing,[url]:{cached:true,kept:false},'file:///tmp/unavailable':missing}
    });
    expect(JSON.parse(downloads.mock.calls[0]![1])).toEqual({op:'local-batch',urls:[url]});
    await dl.localBatch(['imported:device']);
    expect(downloads).toHaveBeenCalledTimes(1);
    await expect(dl.start(url,'yt-dlp','original','test',true,true)).rejects.toMatchObject({retryAt});
  });

  it('reports the deck state and song title to the Android notification bridge', () => {
    const playbackState = vi.fn();
    (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { playbackState };
    playbackActive(true, 'Local full song');
    expect(playbackState).toHaveBeenCalledWith('{"playing":true,"title":"Local full song"}');
    playbackActive(false);
    expect(playbackState).toHaveBeenCalledWith('{"playing":false,"title":"jPlay"}');
  });

  it('sends playing state and title to the Android bridge, falling back to Windows', async () => {
    const { playbackActive } = await import('./downloads');
    const playbackState = vi.fn();
    const playback = vi.fn();
    (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { playbackState, playback };
    playbackActive(true, 'Carefree');
    expect(playbackState).toHaveBeenCalledWith('{"playing":true,"title":"Carefree"}');
    expect(playback).not.toHaveBeenCalled();
    (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { playback };
    playbackActive(false);
    expect(playback).toHaveBeenCalledWith(false);
  });

  it('reports playing state to the Windows suspension blocker', () => {
    const playback = vi.fn();
    (window as unknown as { AirwaveNative: unknown }).AirwaveNative = { playback };
    playbackActive(true);
    playbackActive(false);
    expect(playback.mock.calls).toEqual([[true], [false]]);
  });
});
