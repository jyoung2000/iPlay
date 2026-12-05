// START-FAST-001: one log line per page says where a start spent its time.
import { afterEach, expect, it, vi } from 'vitest';
import { bootLine, bootMark, bootMarksForTest, bootReport, bootRequest, bootRequestsReport, resetBootMarksForTest } from './boot-marks';

afterEach(() => { resetBootMarksForTest(); vi.restoreAllMocks(); });

it('reports the stages in order with their times since the page began', () => {
  const t = vi.spyOn(performance, 'now');
  t.mockReturnValueOnce(120.4); bootMark('idb');
  t.mockReturnValueOnce(480.6); bootMark('store');
  expect(bootLine('engine')).toBe('[boot] engine: idb 120, store 481');
});

it('prints the line once, ending with ready', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(performance, 'now').mockReturnValue(900);
  bootMark('engine');
  bootReport('engine');
  expect(info).toHaveBeenCalledTimes(1);
  expect(info).toHaveBeenCalledWith('[boot] engine: engine 900, ready 900');
});

it('never grows without bound', () => {
  for (let i = 0; i < 100; i++) bootMark(`m${i}`);
  expect(bootMarksForTest().length).toBe(40);
});

it('names the first requests a page answered, each with when it began and how long it took', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const t = vi.spyOn(performance, 'now');
  t.mockReturnValueOnce(3_301.2); bootRequest('/api/seeds?x=1', 3_226);
  t.mockReturnValueOnce(4_948); bootRequest('/api/last', 3_701);
  bootRequestsReport();
  expect(info).toHaveBeenCalledWith('[boot] requests: /api/seeds 3226+75, /api/last 3701+1247');
  bootRequestsReport();
  expect(info).toHaveBeenCalledTimes(1);
});

it('prints the requests by itself once it has two dozen, and takes no more after that', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(performance, 'now').mockReturnValue(100);
  for (let i = 0; i < 30; i++) bootRequest(`/r${i}`, 90);
  expect(info).toHaveBeenCalledTimes(1);
  expect(String(info.mock.calls[0]![0]).split(', ').length).toBe(24);
});

it('stops listening for requests long after the start', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(performance, 'now').mockReturnValue(25_000);
  bootRequest('/late', 24_990);
  bootRequestsReport();
  expect(info).not.toHaveBeenCalled();
});
