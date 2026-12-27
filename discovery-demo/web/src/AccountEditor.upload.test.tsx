// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AccountEditor } from './AccountEditor';

const png=[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a];
const jpeg=[0xff,0xd8,0xff,0xe0];
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()});

function editor(){
  const save=vi.fn(async()=>{});
  const decode=vi.fn(async()=>{});
  vi.stubGlobal('Image',class {naturalWidth=150;naturalHeight=100;decode=decode});
  vi.stubGlobal('URL',class extends URL {
    static override createObjectURL(){return 'blob:test'}
    static override revokeObjectURL(){}
  });
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({
    drawImage:vi.fn(),getImageData:()=>({data:new Uint8ClampedArray(96*96*4)}),
  } as unknown as CanvasRenderingContext2D);
  render(<AccountEditor profile={{account:'Demo'}} save={save}/>);
  const picker=screen.getByLabelText('Choose photo') as HTMLInputElement;
  const choose=(file:File)=>fireEvent.change(picker,{target:{files:[file]}});
  return {save,decode,choose,picker};
}

it('lists only PNG and JPEG formats and retains the existing icon presets',()=>{
  const {picker}=editor();
  expect(picker.accept).toBe('.png,.jpg,.jpeg,image/png,image/jpeg');
  expect(screen.getByText(/PNG, JPG or JPEG · Up to 10 MB/)).toBeTruthy();
  expect(screen.getByRole('button',{name:/headphones/i})).toBeTruthy();
});

it.each([
  ['pic.PnG','image/png',png],['pic.JPG','image/jpeg',jpeg],['pic.jPeG','image/jpeg',jpeg],
  ['pic.png','',png],['pic.jpeg','',jpeg],
] as const)('crops %s with MIME "%s" into the existing 96 px upload format',async(name,type,bytes)=>{
  const {save,choose}=editor();
  choose(new File([new Uint8Array(bytes)],name,{type}));
  await waitFor(()=>expect(save).toHaveBeenCalledWith('avatar',(/\.png$/i.test(name)?'pixels:':'jpeg:')+btoa('\0'.repeat(96*96*4))));
});

it.each([
  ['pic.webp','image/webp',png],['pic.svg','image/svg+xml',jpeg],['pic.png.exe','image/png',png],
  ['pic.jpg','image/png',jpeg],['pic.png','image/webp',png],['pic.png','image/png',jpeg],
  ['pic.jpg','',png],['pic.jpeg','image/jpeg',[0xff,0xd8]],['pic.png','',[0x89,0x50,0x4e,0x47]],
] as const)('rejects a disallowed or mismatched %s (%s) before decoding',async(name,type,bytes)=>{
  const {save,decode,choose}=editor();
  choose(new File([new Uint8Array(bytes)],name,{type}));
  expect((await screen.findByRole('alert')).textContent).toContain('PNG, JPG or JPEG');
  expect(decode).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it('keeps the 10 MB upload limit',async()=>{
  const {choose,decode,save}=editor();
  const file=new File([new Uint8Array(png)],'pic.png',{type:'image/png'});
  Object.defineProperty(file,'size',{value:10*1024*1024+1});
  choose(file);
  expect((await screen.findByRole('alert')).textContent).toContain('10 MB');
  expect(decode).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
