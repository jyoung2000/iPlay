// node discovery-demo/tools/prepared-check.mjs [web|windows]
// No user library or accounts. Production components, actual audio decoding
// and post-limiter spectra with a zero gain immediately before the destination.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs from 'node:fs';
import { Readable } from 'node:stream';

const here = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const count = 55;

function wav(i) {
  const rate = 24000, n = rate * 6;
  const b = Buffer.alloc(44 + 2 * n);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8,4); b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(1,22);
  b.writeUInt32LE(rate,24); b.writeUInt32LE(rate * 2,28); b.writeUInt16LE(2,32);
  b.writeUInt16LE(16,34); b.write('data',36); b.writeUInt32LE(2 * n,40);
  for (let j=0;j<n;j++) b.writeInt16LE(Math.round(12000*Math.sin(2*Math.PI*j*(350+i*150)/rate)),44+2*j);
  return b;
}

async function bundle() {
  const { build, loadConfigFromFile } = await import('vite');
  const {config} = await loadConfigFromFile({command:'build',mode:'production'},join(here,'../web/vite.config.ts'));
  const out = await build({...config, configFile:false, logLevel:'error',
    build:{write:false, rollupOptions:{input:join(here,'prepared-check.tsx')}}});
  const entry = out.output.find(o => o.isEntry);
  const files = new Map(out.output.map(o => ['/'+o.fileName,o.code ?? o.source]));
  files.set('/', '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/'+entry.fileName+'"></script>');
  return files;
}

function setup({docker, count}) {
  window.trackCount = count;
  window.presses = [];
  window.meters = [];
  window.AirwaveNative = {
    docker, linked:docker, desktopHub:!docker, hubMode:'fixture', localRanges:true, jobEvents:true,
    downloads(id,body) {
      fetch('/bridge',{method:'POST',body}).then(r=>r.text()).then(text=>window.__awDl(id,text));
    },
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest,...rest) {
    if (dest !== this.context.destination) return connect.call(this,dest,...rest);
    const meter = this.context.createAnalyser();
    meter.fftSize = 1024;
    meter.smoothingTimeConstant = 0;
    const mute = this.context.createGain();
    mute.gain.value = 0;
    connect.call(this,meter,...rest);
    connect.call(meter,mute);
    connect.call(mute,dest);
    window.meters.push(meter);
    return dest;
  };
}

async function exercise() {
  const delay = ms => new Promise(r => setTimeout(r,ms));
  const rows = () => Array.from(document.querySelectorAll('#rows button'));
  function press(i, action) {
    const row = rows()[i];
    if (!row?.dataset.ready) throw Error('Row '+i+' no longer blue for '+action);
    const button = action ? document.querySelector('button[aria-label="'+action+' song"]') : row;
    if (!button || button.disabled) throw Error('Missing control for '+i);
    button.click();
    if (window.presses.at(-1) !== i) throw Error('Incorrect selection '+window.presses);
  }
  async function check(i) {
    const expected = 350 + i*150;
    const spectrum = new Float32Array(512);
    let peak, hz, first, samples = 0;
    while (performance.now()-window.started < 3000) {
      for (const meter of window.meters) {
        meter.getFloatFrequencyData(spectrum);
        peak = Math.max(...spectrum);
        hz = spectrum.indexOf(peak)*meter.context.sampleRate/meter.fftSize;
        if (peak > -60 && Math.abs(hz-expected) < 55) {
          first ??= performance.now()-window.started;
          if (++samples >= 3) return {i,ms:Math.round(first),hz:Math.round(hz)};
        } else samples = 0;
      }
      await delay(5);
    }
    throw Error('Wrong output for '+i+' expected '+expected+'Hz, got '+hz+'Hz, '+peak+' dB, meters '+window.meters.length);
  }
  press(0);
  const initial = await check(0);
  const last = window.trackCount - 3;
  for (let i=1;i<=last;i++) { press(i,'Next'); await delay(35); }
  const burst = await check(last);
  press(last-1,'Previous');
  const previous = await check(last-1);
  const tail = [];
  for (let i=last;i<window.trackCount;i++) { press(i); tail.push(await check(i)); }
  return {initial,burst,previous,tail,presses:window.presses};
}

async function run(mode, files) {
  const docker = mode==='web';
  const {chromium,_electron} = await import('playwright');
  const {createDownloads} = require('../windows/downloads.cjs');
  const {localAudioResponse} = require('../windows/local-audio.cjs');
  const work = fs.mkdtempSync(join(tmpdir(),'jplay-prepared-'));
  const cacheDir = join(work,'cache');
  fs.mkdirSync(cacheDir);
  const index = {};
  for (let i=0;i<count;i++) {
    const name = randomUUID()+'.wav', audio = wav(i);
    fs.writeFileSync(join(cacheDir,name),audio);
    index['https://soundcloud.com/probe/test-'+i] = {name,bytes:audio.length,at:Date.now()};
  }
  fs.writeFileSync(join(cacheDir,'index.json'),JSON.stringify(index));
  const dl = createDownloads({cacheDir,saveDir:join(work,'music'),toolsDir:work,tempRoot:work,reuseLocal:true});
  let stalled=false, local=0, preload=0, blocked=0, downloads=0;
  const server = createServer(async (req,res) => {
    try {
      const url = new URL(req.url,'http://localhost');
      if (stalled && (docker || !['/local-audio','/bridge'].includes(url.pathname))) {
        blocked++;
        return;
      }
      if (url.pathname === '/bridge') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const data = JSON.parse(raw);
        if (data.op==='start') downloads++;
        const reply = data.op==='health' ? {stream:true,cache_bytes:dl.cacheStatus().bytes,cache_limit_bytes:1024**3}
          : ['local','local-batch','jobs','cache-config'].includes(data.op) ? await dl.handle(data)
          : {error:'No provider in this test'};
        res.end(JSON.stringify(reply));
      } else if (url.pathname === '/local-audio') {
        if (stalled) local++; else preload++;
        const request = new Request(url,{method:req.method,headers:req.headers});
        const result = localAudioResponse(request,url.searchParams.get('u'),dl);
        res.writeHead(result.status,{'cache-control':'no-store',...Object.fromEntries(result.headers)});
        if (!result.body) return res.end();
        const body = Readable.fromWeb(result.body);
        res.on('close',()=>body.destroy());
        body.on('error',()=>res.destroy()).pipe(res);
      } else if (files.has(url.pathname)) {
        res.setHeader('content-type',url.pathname==='/'?'text/html':'text/javascript');
        res.setHeader('content-security-policy',"default-src 'self' blob: data:; style-src 'self' 'unsafe-inline'");
        res.end(files.get(url.pathname));
      } else res.writeHead(404).end();
    } catch (error) { res.destroy(error); }
  });
  let host, page;
  const errors = [];
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin = 'http://127.0.0.1:'+server.address().port;
    const args = ['--mute-audio','--disable-background-timer-throttling','--autoplay-policy=no-user-gesture-required'];
    if (docker) {
      host = await chromium.launch({headless:true,args});
      page = await host.newPage();
    } else {
      const executablePath = process.env.JPLAY_ELECTRON || [
        '../windows/node_modules/electron/dist/electron.exe', '../../node_modules/electron/dist/electron.exe',
      ].map(p=>join(here,p)).find(p=>fs.existsSync(p));
      host = await _electron.launch({timeout:12000,executablePath, args:[...args,'--user-data-dir='+join(work,'profile'),fileURLToPath(import.meta.url)]});
      page = await host.firstWindow({timeout:10000});
    }
    page.on('pageerror',error=>errors.push(error.stack));
    await page.addInitScript(setup,{docker,count});
    await page.goto(origin,{timeout:12000});
    await page.waitForFunction(n=>document.querySelectorAll('#rows button[data-ready=true]').length===n,count,{timeout:15000,polling:50});
    stalled = true;
    await page.evaluate(()=>{ void fetch('/stall-control'); });
    const result = await page.evaluate(exercise);
    console.log(JSON.stringify({mode,blue:count,preload,local,blocked,downloads,...result}));
    assert.deepEqual(result.presses,[...Array.from({length:count-2},(_,i)=>i),count-4,count-3,count-2,count-1]);
    assert.ok(blocked>0 && (docker ? preload>=count && !local : local>0));
    assert.equal(downloads,0);
    assert.deepEqual(errors,[]);
  } catch (error) {
    const state = await page?.evaluate(()=>({
      blue:document.querySelectorAll('#rows button[data-ready=true]').length,presses:window.presses,
      titles:Array.from(document.querySelectorAll('#rows button')).slice(0,3).map(b=>b.title),
      decks:Array.from(document.querySelectorAll('audio')).map(a=>[a.src.slice(0,42),a.paused,a.readyState,a.currentTime]),
      meters:window.meters?.map(m=>m.context.state),
    })).catch(()=>null);
    console.error({mode,preload,local,blocked,downloads,state,errors:errors.slice(0,2)});
    throw error;
  } finally {
    await host?.close();
    server.closeAllConnections();
    server.close();
    dl.shutdown();
    fs.rmSync(work,{recursive:true,force:true,maxRetries:5});
  }
}

if (process.versions.electron) {
  const {app,BrowserWindow} = require('electron');
  app.whenReady().then(()=>{
    globalThis.window = new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}});
    void globalThis.window.loadURL('about:blank');
  });
} else {
  const files = await bundle();
  for (const mode of process.argv[2] ? [process.argv[2]] : ['web','windows']) {
    try { await run(mode,files); } catch (error) { console.error(error); process.exitCode = 1; }
  }
}
