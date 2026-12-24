// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import {expect,it,vi} from 'vitest';
it('retains the past 24 hours across reopens and honors clear while opening',async()=>{
  const fresh=async()=>{vi.resetModules();return import('./diagnostics')};
  const clock=vi.spyOn(Date,'now');
  try {
    const first=await fresh();
    await first.restoreDiagnostics();
    for(let i=0;i<601;i++)first.logEvent('queue','ready',i);
    const second=await fresh();
    const opening=second.restoreDiagnostics();
    second.logEvent('app','started');
    await opening;
    expect(second.report().events).toHaveLength(602);
    expect(second.report().events[0]).toMatch(/ready 0$/);
    expect(second.report().events.at(-1)).toMatch(/app started$/);
    clock.mockReturnValue(Date.now()+86400001);
    expect(second.report().events).toHaveLength(0);
    clock.mockRestore();
    const third=await fresh();
    const restoring=third.restoreDiagnostics();
    third.liveLog.clear();
    third.logEvent('discovery','started');
    await restoring;
    const reopened=await fresh();
    await reopened.restoreDiagnostics();
    expect(reopened.report().events.map(e=>e.slice(25))).toEqual(['discovery started']);
  } finally {clock.mockRestore()}
});
