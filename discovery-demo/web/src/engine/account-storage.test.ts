// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import {accountStorage} from './account-storage';

it('separates password profiles, guest playback and settings but shares device volume',()=>{
  const a=accountStorage(localStorage,'a'), b=accountStorage(localStorage,'b');
  localStorage.setItem('airwave.resume','guest');
  a.setItem('airwave.resume','first');
  a.setItem('airwave.volume','0.7');
  expect(b.getItem('airwave.resume')).toBeNull();
  expect(b.getItem('airwave.volume')).toBe('0.7');
  b.setItem('airwave.resume','second');
  b.clear();
  expect(a.getItem('airwave.resume')).toBe('first');
  expect(localStorage.getItem('airwave.resume')).toBe('guest');
  expect(localStorage.getItem('airwave.volume')).toBe('0.7');
});
