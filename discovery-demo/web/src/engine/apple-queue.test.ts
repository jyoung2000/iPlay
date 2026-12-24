import {expect,it} from 'vitest';
import {contiguous,section} from './apple-queue';

it('uses the actual playing order without skipping an unready song or repeating a row',()=>{
  const first={key:'0',url:'zero'};
  const rows=Array.from({length:30},(_,i)=>({key:String(i+1)}));
  expect(contiguous(first,rows,r=>r.key==='2'?null:r.key).map(r=>r.key)).toEqual(['0','1']);
  expect(contiguous(first,[first],r=>r.key)).toEqual([first]);
  expect(contiguous(first,rows,r=>r.key)).toHaveLength(24);
});
it('preserves section time after a long suspension and across encoder delay',()=>{
  expect(section([12.5,15,10],27.5)).toEqual({index:2,offset:27.5,position:0});
  expect(section([12.5,15,10],12.4).index).toBe(0);
  expect(section([12.5,15,10],29.5).position).toBe(2);
  expect(section([],3).position).toBe(3);
});
