// @vitest-environment happy-dom
import {beforeEach,afterEach,it,vi,expect} from 'vitest';
import {profileDiagnostics,testProfileAccount} from './profile-diagnostics';
const {hubRequest,ytCookiesTest,ytCookies}=vi.hoisted(()=>({hubRequest:vi.fn(),ytCookiesTest:vi.fn(),ytCookies:vi.fn()}));
vi.mock('./downloads',()=>({hubRequest,dl:{ytCookiesTest,ytCookies}}));
beforeEach(()=>{localStorage.clear();vi.clearAllMocks();ytCookies.mockResolvedValue({saved:true,saved_at:1});});
afterEach(()=>{delete (window as any).AirwaveNative});
it('native test observations are local, account scoped, bounded and cleared on replacement',async()=>{
 (window as any).AirwaveNative={downloads:vi.fn()};ytCookiesTest.mockResolvedValue({ok:false,verdict:'bot',message:'PRIVATE'});
 const [a,b]=await Promise.all([testProfileAccount('one',false),testProfileAccount('one',false)]);
 expect(a).toEqual(b);expect(a.requestsToday).toBe(1);expect(a.cooldownUntil).toBeGreaterThan(Date.now());expect(JSON.stringify(a)).not.toContain('PRIVATE');
 expect(ytCookiesTest).toHaveBeenCalledOnce();expect(hubRequest).not.toHaveBeenCalled();
 expect((await profileDiagnostics('two'))?.requestsToday).toBe(0);
 ytCookies.mockResolvedValue({saved:true,saved_at:2});expect((await profileDiagnostics('one'))?.lastFailure).toBeUndefined();
});
it('OAuth status is passive and retries are explicit and scoped',async()=>{
 (window as any).AirwaveNative={docker:true};hubRequest.mockResolvedValue({diagnostics:{requestsToday:3,inFlight:0}});
 expect((await profileDiagnostics('a'))?.requestsToday).toBe(3);await testProfileAccount('a',true);
 expect(hubRequest.mock.calls).toEqual([['youtube',{action:'status',accountId:'a'}],['youtube',{action:'retry',accountId:'a'}]]);
});
