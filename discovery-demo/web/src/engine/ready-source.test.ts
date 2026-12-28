import { expect, it, vi } from 'vitest';
import { DiscoveryExpiryMap, ReadySourceMap } from './ready-source';

function storage() {
  const saved = new Map<string, string>();
  return {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
    removeItem: (key: string) => { saved.delete(key); },
  };
}

it('reads shared storage once per bulk write and sees external changes after a list scan', () => {
  const s = storage();
  const get = vi.spyOn(s, 'getItem');
  const sources = new ReadySourceMap(s);
  const url = 'https://soundcloud.com/user/test-song';
  sources.rememberMany(Array.from({length: 500}, (_, i) => ({key: String(i), url})));
  expect(get).toHaveBeenCalledTimes(1);
  get.mockClear();
  const keys = Array.from({length: 500}, (_, i) => String(i));
  expect(sources.withSnapshot(() => keys.every(key => sources.get(key) === url))).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
  expect(() => sources.withSnapshot(() => { throw Error('stop'); })).toThrow('stop');
  new ReadySourceMap(s).forget('1', url);
  expect(sources.get('1')).toBeNull();
});

it('keeps a long active queue while bounding the persisted lookup history',()=>{
  const s=storage();
  const sources=new ReadySourceMap(s);
  const url='https://soundcloud.com/user/test-song';
  sources.rememberMany(Array.from({length:1000},(_,i)=>({key:String(i),url})));
  expect(sources.get('0')).toBe(url);
  expect(sources.get('999')).toBe(url);
  expect(new ReadySourceMap(s).snapshot().size).toBe(500);
});

it('restores a verified source link on a cold launch instead of repeating a network search', () => {
  const s = storage();
  const one = new ReadySourceMap(s);
  const link = 'https://soundcloud.com/user/real-song';
  one.remember('deezer:123', link);
  expect(new ReadySourceMap(s).get('deezer:123')).toBe(link);
  expect(new ReadySourceMap(s).get('deezer:other')).toBeNull();
});

it('keeps the current page’s confirmed links in memory if Safari revokes storage access', () => {
  const s = storage();
  const sources = new ReadySourceMap(s);
  const url = 'https://soundcloud.com/test/held';
  sources.remember('first',url);
  vi.spyOn(s,'getItem').mockImplementation(() => { throw new Error('Denied'); });
  const write = vi.spyOn(s,'setItem');
  sources.remember('second',url);
  expect(sources.get('first')).toBe(url);
  expect(sources.get('second')).toBe(url);
  expect(write).not.toHaveBeenCalled();
});

it('a Docker guest starts fresh after a reload without losing resume, taste or positive hints', () => {
  const s = storage();
  const url = 'https://soundcloud.com/test/held';
  new ReadySourceMap(s).remember('held',url);
  new DiscoveryExpiryMap(s).remember('held',true);
  s.setItem('airwave.resume','position');
  s.setItem('taste','preferences');
  vi.stubGlobal('window',{localStorage:s});
  try {
    const page = DiscoveryExpiryMap.forQueue(true);
    expect(page.keys()).toEqual([]);
    page.remember('another',true);
    expect(page.keys()).toEqual(['another']);
    expect(DiscoveryExpiryMap.forQueue(true).keys()).toEqual([]);
    expect(new DiscoveryExpiryMap(s).keys()).toEqual([]);
    expect(new ReadySourceMap(s).get('held')).toBe(url);
    expect(s.getItem('airwave.resume')).toBe('position');
    expect(s.getItem('taste')).toBe('preferences');
    DiscoveryExpiryMap.forQueue(false).remember('desktop',true);
    expect(DiscoveryExpiryMap.forQueue(false).keys()).toEqual(['desktop']);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps negative results page-local if private storage is inaccessible or read-only', () => {
  const s = storage();
  new DiscoveryExpiryMap(s).remember('stale',true);
  vi.stubGlobal('window',{localStorage:{...s,removeItem:()=>{throw new Error('Denied');}}});
  try {
    expect(DiscoveryExpiryMap.forQueue(true).keys()).toEqual([]);
    vi.stubGlobal('window',{get localStorage(){throw new Error('Disabled');}});
    expect(DiscoveryExpiryMap.forQueue(true).keys()).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps a missing discovery song out across relaunch, but not forever or after a manual retry', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-06T12:00:00Z'));
    const s = storage();
    new DiscoveryExpiryMap(s).remember('missing', true);
    expect(new DiscoveryExpiryMap(s).keys()).toContain('missing');
    new DiscoveryExpiryMap(s).remember('missing', false);
    expect(new DiscoveryExpiryMap(s).keys()).not.toContain('missing');
    new DiscoveryExpiryMap(s).remember('missing', true);
    vi.advanceTimersByTime(24 * 60 * 60_000 + 1);
    expect(new DiscoveryExpiryMap(s).keys()).not.toContain('missing');
  } finally { vi.useRealTimers(); }
});

it('refuses unsupported URLs even if local storage was tampered with', () => {
  const s = storage();
  s.setItem('airwave.ready-source.v1', JSON.stringify([['deezer:123', 'https://evil.example/song']]));
  expect(new ReadySourceMap(s).get('deezer:123')).toBeNull();
  new ReadySourceMap(s).remember('deezer:123', 'https://evil.example/song');
  expect(new ReadySourceMap(s).get('deezer:123')).toBeNull();
});

/**
 * SOURCE-HEARTHIS-002: a creator can withdraw a download or change a license at any time, and this
 * map has no TTL. A remembered link on a revocable host is therefore never a standing permission —
 * it has to go back through the source chain so the license is re-read before yt-dlp runs again.
 */
it('never shortcuts a remembered link on a host whose permission the creator can withdraw', () => {
  const s = storage();
  const m = new ReadySourceMap(s);
  m.remember('deezer:ht', 'https://hearthis.at/kmacleod/wallpaper/');
  expect(m.get('deezer:ht')).toBeNull();
  expect(new ReadySourceMap(s).get('deezer:ht')).toBeNull();
  // A pre-existing entry written by an older build must not be honoured either.
  const s2 = storage();
  s2.setItem('airwave.ready-source.v1', JSON.stringify([['deezer:ht', 'https://hearthis.at/kmacleod/wallpaper/']]));
  expect(new ReadySourceMap(s2).get('deezer:ht')).toBeNull();
  // Hosts that are not creator-revocable keep the cold-launch shortcut.
  const s3 = storage();
  const keep = new ReadySourceMap(s3);
  keep.remember('deezer:sc', 'https://soundcloud.com/user/real-song');
  expect(keep.get('deezer:sc')).toBe('https://soundcloud.com/user/real-song');
});
