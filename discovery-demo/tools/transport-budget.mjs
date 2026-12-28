// INPUT-FIRST-001 — offline analysis only. No device access, no library data.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Reference workload: foreground Android, 1,020 local rows, no history. Times in ms.
const limits = {
  transportUi: 100, transportAck: 150, repeatUi: 100, skipUi: 200, skipAck: 300,
  commandStart: 50, skipBridge: 50, shuffleOn: 400, shuffleOff: 300,
  worstUi: 500, worstAck: 500, largeReads: 100, repeatWire: 1024,
};
const median = a => {
  const xs = a.slice().sort((a, b) => a - b);
  return (xs[Math.floor((xs.length - 1) / 2)] + xs[Math.floor(xs.length / 2)]) / 2;
};
const valid = x => Number.isFinite(x) && x >= 0;
const repeat = { off: 'once', once: 'twice', twice: 'one', one: 'off' };

export function check(rows) {
  if (!Array.isArray(rows) || rows.map(r => r?.i).join('') !== '22224444313131200' || rows.length !== 17)
    throw Error('Wrong or incomplete 17-press sequence');
  let track = 0, playing = false, mode = 'off', shuffled = false;
  const starts = [], acks = [];
  for (const [n, r] of rows.entries()) {
    const requireStep = (ok, reason) => { if (!ok) throw Error(`Step ${n + 1}: ${reason}`); };
    requireStep([r.down, r.t, r.dispatch, r.click, r.paint, r.frame, r.big].every(valid) && r.down <= r.t &&
      r.frame >= r.paint && r.click <= r.frame && Number.isInteger(r.big), 'missing touch, frame or counters');
    requireStep(Array.isArray(r.cmds) && Array.isArray(r.media), 'missing bridge observations');
    let op, from, changed;
    switch (r.i) {
      case 2:
        from = playing ? 'Pause' : 'Play'; playing = !playing;
        op = playing ? 'play' : 'pause'; changed = playing ? 'Pause' : 'Play'; break;
      case 1: case 3:
        from = `Instrument ${track}`; track += r.i === 3 ? 1 : -1;
        changed = `Instrument ${track}`; op = 'load'; playing = true; break;
      case 4:
        from = mode; changed = mode = repeat[mode]; break;
      case 0:
        from = String(shuffled); shuffled = !shuffled; changed = String(shuffled); break;
      default: throw Error(`Step ${n + 1}: bad control`);
    }
    requireStep(r.from === from && r.changed === changed, 'wrong history or UI transition');
    const id = `test${track}`;
    requireStep(r.engine?.[0] === id && r.engine[1] === playing && r.engine[2] === null && r.engine[3] === false,
      'wrong final track, playing state, error or waiting');
    const commands = r.cmds.filter(([name]) => name !== 'cue');
    if (op) {
      requireStep(commands.length === 1 && commands[0][0] === op && commands[0].slice(1).every(valid), 'lost/duplicate/wrong command');
      const start = commands[0][2];
      requireStep(valid(start) && r.toEngine === id && valid(r.ack) && r.ack >= start, 'missing or stale engine acknowledgment');
      starts.push(start); acks.push(r.ack);
    } else requireStep(!commands.length && r.ack === null, 'mode changed transport');
    requireStep(r.i === 2 || r.media.length > 0, 'missing state publication');
    for (const [size, duration, start, method, ok] of r.media) {
      requireStep(valid(size) && size > 0 && valid(duration) && valid(start) &&
        (method !== 'mediaFrame' || ok === true), 'invalid or rejected frame');
    }
  }
  const main = rows.filter(r => r.i === 2), skips = rows.filter(r => r.i === 1 || r.i === 3);
  const repeats = rows.filter(r => r.i === 4);
  const stats = {
    transportUi: median(main.map(r => r.paint)), transportAck: median(main.map(r => r.ack)),
    repeatUi: median(repeats.map(r => r.paint)), skipUi: median(skips.map(r => r.paint)),
    skipAck: median(skips.map(r => r.ack)), commandStart: median(starts),
    skipBridge: median(skips.map(r => r.media.reduce((s, m) => s + m[1], 0))),
    shuffleOn: rows[15].paint, shuffleOff: rows[16].paint,
    worstUi: Math.max(...rows.map(r => r.paint)), worstAck: Math.max(...acks),
    largeReads: Math.max(...rows.map(r => r.big)),
    // First publication may establish a fresh base after instrumentation attaches.
    repeatWire: Math.max(...repeats.slice(1).flatMap(r => r.media.map(m => m[0]))),
  };
  return { stats, fail: Object.keys(limits).filter(k => !valid(stats[k]) || stats[k] > limits[k]) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length < 3) throw Error('Usage: node tools/transport-budget.mjs trace.json [trace2.json ...]');
  for (const path of process.argv.slice(2)) {
    const result = check(JSON.parse(readFileSync(path, 'utf8')));
    console.log(JSON.stringify(result));
    if (result.fail.length) process.exitCode = 1;
  }
}
