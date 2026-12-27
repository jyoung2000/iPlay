// @vitest-environment happy-dom
import {it,vi,expect,afterEach} from 'vitest';
import {cleanup,render,screen,fireEvent,act} from '@testing-library/react';
import { CatalogResults, CatalogStatus } from './CatalogStatus';
const {catalog}=vi.hoisted(()=>({catalog:vi.fn()}));
vi.mock('./api',()=>({api:{catalog}}));
afterEach(()=>{cleanup();vi.useRealTimers();catalog.mockReset()});
it('checks the catalog on demand and does not treat cached data as a live response',async()=>{
 catalog.mockResolvedValue({items:[],status:'ok',cached:true,detail:'Cached public metadata. Playback not tested.'});
 render(<CatalogStatus/>);expect(catalog).not.toHaveBeenCalled();
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Check catalog'}))});
 expect(screen.getByText(/Cached public metadata/)).toBeTruthy();expect(catalog).toHaveBeenCalledOnce();
});
it('coalesces typing before showing an external catalog link, not a Play control',async()=>{
 vi.useFakeTimers();catalog.mockResolvedValue({items:[{id:'abcdefghijk',title:'Sea',artist:'Dawn'}],status:'ok',cached:false});
 const v=render(<CatalogResults query="Old"/>);v.rerender(<CatalogResults query="New song"/>);
 expect(catalog).not.toHaveBeenCalled();await act(async()=>{await vi.advanceTimersByTimeAsync(1100)});
 expect(catalog).toHaveBeenCalledOnce();expect(catalog.mock.calls[0]![0]).toBe('New song');
 expect(screen.getByRole('link').getAttribute('href')).toBe('https://www.youtube.com/watch?v=abcdefghijk');
 expect(screen.queryByRole('button',{name:/play/i})).toBeNull();
});
