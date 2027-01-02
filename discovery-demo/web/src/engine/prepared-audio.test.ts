import { afterEach, expect, it, vi } from 'vitest';
import { loadAudioFile, PreparedAudio } from './prepared-audio';
import { LocalLibrary } from './local-audio';
import { ReadyMemo } from './ready-memo';
import { RemoteQueue } from './queue-remote';
import type { Track } from '../api';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function pendingReply<T>() {
  let resolve!: (result:T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise,resolve};
}

it('retains only complete audio, keeps the new window in order, and ignores obsolete fills across accounts', async () => {
  const revoke = vi.spyOn(URL,'revokeObjectURL').mockImplementation(() => {});
  const requests: {url:string; signal: AbortSignal; finish: (v:{src:string; bytes:number}) => void}[] = [];
  let account = 'a';
  const bank = new PreparedAudio((url, signal) => new Promise(finish => requests.push({url,signal,finish})), () => account);
  bank.plan(['a','b','b','c'], 1);
  expect(requests.map(x => x.url)).toEqual(['a','b']);
  expect(bank.get('a')).toBeNull();
  requests[1]!.finish({src:'blob:b', bytes:300});
  await Promise.resolve();
  expect(bank.get('b')).toBe('blob:b');
  expect(requests[2]?.url).toBe('c');
  bank.plan(['b','c','d'], 1, 'b');
  expect(requests[0]?.signal.aborted).toBe(true);
  expect(requests[2]?.signal.aborted).toBe(false);
  expect(requests[3]?.url).toBe('d');
  requests[0]!.finish({src:'blob:old', bytes:400});
  await Promise.resolve();
  expect(revoke).toHaveBeenCalledWith('blob:old');
  expect(bank.get('b')).toBe('blob:b');
  account = 'other';
  expect(bank.get('b')).toBeNull();
  bank.plan(['c'], 1);
  requests[2]!.finish({src:'blob:wrong-account', bytes:100});
  requests[4]!.finish({src:'blob:other', bytes:100});
  await Promise.resolve();
  expect(bank.get('c')).toBe('blob:other');
  expect(revoke).toHaveBeenCalledWith('blob:wrong-account');
  expect(revoke).toHaveBeenCalledWith('blob:b');
  bank.plan([], 0);
  expect(bank.get('c')).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:other');
});

it('keeps a cold selection out of background requests and bounds retries even with frequent syncs', async () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => { throw Error('offline'); });
  const bank = new PreparedAudio(load, () => 'account');
  for (let i = 0; i < 50; i++) {
    bank.plan(['playing','next'], 1, 'playing');
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(load).toHaveBeenCalledTimes(3);
  expect(load.mock.calls.every(call => (call as unknown[])[0] === 'next')).toBe(true);
  expect(bank.get('next')).toBeNull();
  bank.plan([],0);
});

it('gives a slow head its slot back, then refills when storage increases',async()=>{
  const head = pendingReply<{src:string; bytes:number}>();
  const load = vi.fn((url:string) => url === 'first' ? head.promise : Promise.resolve({src:'blob:'+url, bytes:80}));
  const bank = new PreparedAudio(load, () => 'account');
  bank.plan(['first','second'], 100/1024**3);
  await Promise.resolve();
  expect(bank.get('second')).toBe('blob:second');
  head.resolve({src:'blob:first',bytes:80});
  await Promise.resolve();
  expect(bank.get('first')).toBe('blob:first');
  expect(bank.get('second')).toBeNull();
  bank.plan(['first','second'],200/1024**3);
  await Promise.resolve();
  expect(bank.get('second')).toBe('blob:second');
  expect(load).toHaveBeenCalledTimes(3);
  bank.plan([],0);
});

it.each([[206,4],[200,0],[200,7],[200,30000000]])('rejects status %s or an invalid complete length %s',async (status,size)=>{
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1,2,3,4]), { status, headers:{'content-length':String(size)} }));
  await expect(loadAudioFile('/local-audio',new AbortController().signal)).rejects.toThrow(/audio file/);
});

it('ignores old Windows local and start replies after a file lands, including a repeated ready event', async () => {
  const probe = pendingReply<{file:null;running:boolean}>();
  const download = pendingReply<unknown>();
  const start = vi.fn(() => download.promise);
  const lib = new LocalLibrary({local:vi.fn().mockResolvedValueOnce({file:null,running:false}).mockReturnValue(probe.promise),start},new ReadyMemo());
  const ensure = lib.ensure('u','label');
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  lib.markReady('u');
  download.resolve({job:{id:1}});
  await ensure;
  expect(lib.verified('u')).toBe(true);
  const refresh = lib.refresh('u');
  lib.markReady('u');
  probe.resolve({file:null,running:false});
  await refresh;
  expect(lib.verified('u')).toBe(true);
  lib.invalidate('u');
  expect(lib.verified('u')).toBe(false);
});

it('discards a pending Docker check when switching to another library in the same mode', async () => {
  const probe = pendingReply<{file:{name:string;bytes:number};running:boolean}>();
  const lib = new LocalLibrary({local:()=>probe.promise,start:vi.fn()}, new ReadyMemo(),true);
  lib.acceptServerFiles(['first']);
  const refresh = lib.refresh('old');
  lib.resetServerFiles();
  probe.resolve({file:{name:'old',bytes:4096},running:false});
  await refresh;
  expect([lib.verified('old'),lib.verified('first')]).toEqual([false,false]);
});

it.each([true,false])('merges late Android snapshots by recording while preserving the newer ready=%s result', async ready => {
  const row = (key:string, held:boolean) => ({ key, source:key, ready:held ? key : null,
    facts:{status:held?'ready':'missing',blocked:false,inTarget:true,error:null,givenUp:false} });
  const response = (held:boolean, extra=false) => ({status:200,body:{},cacheSnapshot:{
    tracks:[row('a',held),...(extra ? [row('b',true)] : [])],expired:held ? [] : ['a']}});
  const pending = pendingReply<ReturnType<typeof response>>();
  const request = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response(ready));
  const q = new RemoteQueue({request});
  const [a,b] = [{key:'a'},{key:'b'}] as [Track,Track];
  const slow = q.look([a,b]);
  await q.look([a]);
  pending.resolve(response(!ready,true));
  await slow;
  expect(q.isReady(a)).toBe(ready);
  expect(q.isReady(b)).toBe(true);
  expect(q.expiredKeys().has('a')).toBe(!ready);
  q.dispose();
});
