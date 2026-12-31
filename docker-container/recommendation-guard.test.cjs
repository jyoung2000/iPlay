const test = require('node:test');
const assert = require('node:assert/strict');
const { Worker } = require('node:worker_threads');

// Run the packaged engine in its own disposable store. Replace the HTTP bridge
// before loading it so no catalogue or playback request can leave this test.
function fixtureWorker() {
  const { workerData } = require('node:worker_threads');
  const load = require('node:module').createRequire(workerData.engine);
  const code = require('node:fs').readFileSync(workerData.engine, 'utf8');
  const request = async input => {
    const url = new URL(JSON.parse(input).url);
    const catalog = url.hostname === 'api.deezer.com';
    let result = { data: [] };
    if (catalog && /^\/artist\/42\/(top|radio)$/.test(url.pathname)) {
      result = { data: workerData.rows };
    } else if (catalog && url.pathname === '/artist/42') {
      result = { id: 42, name: 'Paper North', nb_fan: 50000 };
    }
    const json = Buffer.from(JSON.stringify(result));
    return { status: catalog ? 200 : 404, headers: {}, body: json.toString('base64'), wire: json.length };
  };
  new Function('require', code)(name => name === './bridge.cjs' ? {request} : load(name));
}

test('Docker filters uncredited titles and conflicting artist pages before publishing discovery', {timeout: 30000}, async t => {
  const row = (id, title, artistId, name) => ({
    id, title, artist: {id: artistId, name}, duration: 170, readable: true, rank: 500000,
    album: {id: id * 3, title: 'Album ' + id}, preview: 'https://fixture.invalid/' + id,
    link: 'https://www.deezer.com/track/' + id,
  });
  const rows = [
    row(401, 'Paper North [Official Audio]', 11, 'Click Farm'),
    row(402, 'Wrong Page', 77, 'Paper North'),
    row(403, 'New Single', 42, 'Paper North'),
    row(404, 'Neighboring Song', 43, 'Nearby Artist'),
  ];
  const worker = new Worker('(' + fixtureWorker.toString() + ')()', {eval:true, workerData:{
    engine: require.resolve('./engine.dist.cjs'), rows, seeds:[], avoid:[], feedback:[], body:{},
    fields: {settings:{audio:false}, favourite_artists:[{name:'Paper North', pageId:'dz:42', deezerId:'42'}]},
  }});
  t.after(() => worker.terminate());
  const published = new Set();
  await new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('exit', () => reject(new Error('Worker exited before completion')));
    worker.on('message', msg => {
      if (msg.error) return reject(new Error(msg.error));
      for (const item of msg.result?.items ?? []) published.add(item.track.title);
      if (msg.done) resolve();
    });
  });
  assert.deepEqual(published, new Set(['New Single', 'Neighboring Song']));
});
