'use strict';
/**
 * STREAM-DL-001. Owner: "can we listen to a song while downloading it from source platforms".
 *
 * While a chosen song's download runs, the page can play the same song straight from its source:
 * yt-dlp names the source's own audio file (the format the download keeps, Opus in WebM from
 * YouTube), and this module serves it at the app's origin so the page routes it through its own
 * deck and EQ, exactly as it does a finished file. Range requests pass through, so the player knows
 * the song's length and can seek in it.
 *
 * A progressive audio file from any yt-dlp-approved source is served at the app's origin so the
 * existing deck/EQ works and Range requests allow seeking. Sources that expose only segmented HLS
 * need a separate playlist path; they must never be mislabelled as progressive audio.
 *
 * Measured 2026-11-10 with the bundled yt-dlp: a 3-minute YouTube song's download took 2.65 s
 * against 2.87 s to its first streamed bytes; a 63 MB hour-long upload took 6.5 s against 2.75 s.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const dns = require('node:dns').promises;
const https = require('node:https');
const { Readable } = require('node:stream');
const path = require('node:path');
const { urlAllowedFor } = require('./downloads.cjs');
const { publicUrl, publicAddress } = require('./hls.cjs');
const { withCookies } = require('./yt-cookies.cjs');

/** A resolved link is reused this long at most, and never past the source's own expiry. */
const STREAM_TTL_MS = 20 * 60 * 1000;
const RESOLVE_TIMEOUT_MS = 25_000;
/** Response headers worth passing to the page; everything else stays behind. */
const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

/** Match the downloader's single-source URL check; the media format is checked after yt-dlp resolves. */
// One extractor result per immutable public video. Never merge a private
// link or a URL with extra parameters into a differently scoped request.
function streamKey(raw) {
  return typeof raw==='string' && /^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(raw)
    ? 'yt:'+raw.slice(-11) : raw;
}
function streamable(raw) {
  return urlAllowedFor('yt-dlp', raw);
}

/** True for YouTube's explicit age-verification failure; the generic "not a bot" challenge is not one. */
function isAgeRestricted(text) {
  const t = String(text || '');
  return /confirm your age|inappropriate for some users/i.test(t) && !/not a bot/i.test(t);
}

/** True for a YouTube or youtu.be link: the only source whose age message means this reason. */
function isYouTubeUrl(raw) {
  let host;
  try { host = new URL(String(raw)).hostname.toLowerCase(); } catch { return false; }
  return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
}

/** The last ERROR line yt-dlp printed, or '' when it printed none: warnings and plain text never count. */
function terminalLine(text) {
  const errors = String(text || '').split(/\r\n|\r|\n/).filter((l) => l.startsWith('ERROR:'));
  return errors[errors.length - 1] || '';
}

/** True only when YouTube itself ended the attempt with an age-verification message. */
function isYouTubeAgeFailure(url, stderr) {
  const last = terminalLine(stderr);
  return isYouTubeUrl(url) && /^ERROR: \[youtube/.test(last) && isAgeRestricted(last);
}

/** yt-dlp's arguments: name the best progressive audio file, print it as JSON, download nothing. */
function streamArgs(url) {
  return ['--ignore-config', '--no-colors', '--no-cache-dir', '--no-playlist', '--no-warnings', '-f', 'bestaudio[protocol=https]/bestaudio[protocol=http]/best[protocol=https]/best[protocol=http]', '--print', '%(.{url,http_headers,ext,acodec,vcodec,protocol,duration})j', '--', url];
}

/** The printed JSON, checked: an http(s) file on the open web, with the headers yt-dlp would send. */
function parseStream(stdout) {
  const line = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('{'));
  if (!line) throw new Error('yt-dlp named no audio file.');
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    throw new Error('yt-dlp answered in a form this app does not read.');
  }
  if (o.protocol !== 'https' && o.protocol !== 'http') throw new Error(`The source offers this song only as ${o.protocol || 'segments'}, which cannot be streamed here.`);
  if (o.acodec === 'none' || o.acodec === null) throw new Error('The source named no audio stream.');
  if (o.vcodec && !['none', 'unknown'].includes(o.vcodec)) throw new Error('The source named video rather than an audio-only song.');
  if (o.ext && !['mp3', 'm4a', 'aac', 'flac', 'opus', 'ogg', 'oga', 'wav', 'webm'].includes(o.ext)) throw new Error('The source named an unsupported audio file.');
  let u;
  try { u = new URL(String(o.url)); } catch { throw new Error('yt-dlp named no audio file.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('yt-dlp named no audio file.');
  u = publicUrl(u.href);
  const headers = {};
  for (const k of ['User-Agent', 'Referer', 'Origin', 'Accept', 'Accept-Language']) if (typeof o.http_headers?.[k] === 'string' && o.http_headers[k].length < 1024) headers[k] = o.http_headers[k];
  const expire = Number(u.searchParams.get('expire'));
  return { url: u.toString(), headers, ext: String(o.ext || ''), duration: Number(o.duration) || null, expiresAt: Number.isFinite(expire) && expire > 0 ? expire * 1000 : null };
}

// A lookup denial stops cold work. A media denial also stops new ranges on
// warm URLs. Never interrupt an open response or gate locally stored audio.
function createYoutubeBackoff(now=Date.now, file) {
  let lookup=0, media=0;
  // Local admission policy for speculative transfers, independent of provider
  // deadlines. All library workers in one hub share this clock.
  let nextBackground=0;
  if(file)try {
    const state=JSON.parse(fs.readFileSync(file,'utf8'));
    if(Number.isSafeInteger(state.lookup)&&state.lookup>now())lookup=state.lookup;
    if(Number.isSafeInteger(state.media)&&state.media>now())media=state.media;
  } catch { /* first start or unreadable state */ }
  function save() {
    if(!file)return;
    try {
      fs.writeFileSync(file+'.tmp',JSON.stringify({lookup,media}),{mode:0o600});
      fs.renameSync(file+'.tmp',file);
    } catch { /* keep the in-memory deadline even on a read-only volume */ }
  }
  function pause() {
    const until=now()+300000;
    if(until>lookup){lookup=until;save();}
  }
  return {
    pause,
    backgroundDelay(url) {
      return isYouTubeUrl(url)?Math.max(0,nextBackground-now()):0;
    },
    transferStarted(url) {
      if(isYouTubeUrl(url))nextBackground=now()+2000;
    },
    mediaDenied(raw) {
      const time=now(), value=String(raw??'').trim();
      const retry=/^\d+$/.test(value)?time+Number(value)*1000:Date.parse(value);
      const until=Number.isSafeInteger(retry)&&retry>time?retry:time+300000;
      if(until>media){media=until;save();}
      return media;
    },
    mediaUntil(url) { return media>now()&&isYouTubeUrl(url)?media:0; },
    observe(url,text) {
      const last=terminalLine(text);
      if(isYouTubeUrl(url)&&/not a bot|HTTP (?:Error )?429\b|too many requests/i.test(last))
        pause();
    },
    until(url) {
      const until=Math.max(lookup,media);
      return until>now()&&isYouTubeUrl(url)?until:0;
    }
  };
}

function createStreams(cfg) {
  const run = cfg.spawnImpl || spawn;
  // One line per stream that could not be had, so a song that waited for its download says why.
  const log = cfg.log || ((line) => console.warn(`[stream] ${line}`));
  const now = cfg.now || Date.now;
  const lookupImpl = cfg.lookupImpl || dns.lookup;
  // Electron's net.fetch performs its own DNS lookup, so production uses https.request with a
  // validated, pinned address while retaining the original hostname for TLS and Host.
  function requestPinned(u, headers, selected, signal) {
    return new Promise((resolve, reject) => {
      const r = (cfg.requestImpl || https.request)(u, {
        headers, signal, timeout: 12000,
        lookup: (_host, opts, callback) => opts?.all ? callback(null, [selected]) : callback(null, selected.address, selected.family),
      }, (upstream) => {
        const responseHeaders = {};
        for (const k of [...PASS, 'location', 'retry-after']) if (upstream.headers[k]) responseHeaders[k] = upstream.headers[k];
        resolve(new Response(Readable.toWeb(upstream), { status: upstream.statusCode, headers: responseHeaders }));
      });
      r.on('timeout', () => r.destroy(new Error('Media request timed out.')));
      r.on('error', reject);
      r.end();
    });
  }
  async function fetchPublic(raw, headers, signal, hops = 0) {
    const u = publicUrl(raw);
    const addresses = await lookupImpl(u.hostname, { all: true });
    if (!addresses.length || addresses.some((address) => !publicAddress(address))) throw new Error('Private media address refused.');
    const r = cfg.fetchImpl
      ? await cfg.fetchImpl(u.href, { headers, signal, redirect: 'manual' })
      : await requestPinned(u, headers, addresses[0], signal);
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      void r.body?.cancel().catch(() => {});
      if (hops >= 4 || !r.headers.get('location')) throw new Error('Too many media redirects.');
      return fetchPublic(new URL(r.headers.get('location'), u).href, headers, signal, hops + 1);
    }
    return r;
  }
  /** @type {Map<string, { at: number, value?: any, pending?: Promise<any> }>} */
  const known = new Map();

  // ONE-RESOLVE-001: the downloader can offer its before_dl answer. Never
  // cache raw output or let a stalled download hold up a foreground play.
  const offers = new Map();
  // A transfer can start after playback has already begun resolving the URL.
  const waiting = new Map();
  function downloading(url) {
    if (!streamable(url) || offers.has(streamKey(url))) return null;
    let finish;
    const promise = new Promise(resolve => { finish = resolve; });
    offers.set(streamKey(url), promise);
    return raw => {
      if (offers.get(streamKey(url)) !== promise) return;
      offers.delete(streamKey(url));
      let value = null;
      try { value = parseStream(raw); } catch { /* segmented or failed: normal lookup */ }
      if (value && !known.get(streamKey(url))?.pending) {
        known.set(streamKey(url), { at: now(), value });
        if (known.size > 64) known.delete(known.keys().next().value);
      }
      if (value) waiting.get(streamKey(url))?.(value);
      finish(value);
    };
  }

  async function resolveShared(url) {
    const offer = offers.get(streamKey(url));
    if (offer) {
      // Give an existing transfer a short head start. Its verified answer
      // can still win later while the independent stream lookup runs.
      let timer;
      try {
        const value = await Promise.race([offer, new Promise(done => { timer = setTimeout(done, 80); })]);
        if (value) return value;
      } finally { clearTimeout(timer); }
    }
    const cancel = new AbortController();
    const fromDownload = new Promise(resolve => waiting.set(streamKey(url), value => {
      resolve(value);
      cancel.abort();
    }));
    try {
      return await Promise.race([fromDownload, lookUp(url, cancel.signal)]);
    } finally {
      waiting.delete(streamKey(url));
    }
  }

  async function lookUp(url, signal) {
    if (cfg.publicResolver && !cfg.cookies && !cfg.youtubeBackoff?.until(url)) {
      const item = await cfg.publicResolver.lookup(url, signal);
      if (signal.aborted) throw new Error('Superseded by download.');
      // A null result means the worker is busy or unavailable. A provider
      // refusal is final for this lookup, never a reason for a duplicate CLI call.
      if (item) {
        if (item.error) {
          if (item.error === 'limited') cfg.youtubeBackoff?.pause();
          const error = new Error('YouTube could not provide this audio.');
          if (item.error === 'age-verification') error.reason = 'age-verification';
          throw error;
        }
        return parseStream(JSON.stringify(item));
      }
    }
    return lookupProcess(url, signal);
  }

  function lookupProcess(url, signal) {
    return new Promise((resolve, reject) => {
      // YT-COOKIES-001: the listener's YouTube sign-in for an age-restricted song (a private per-run file).
      if(cfg.youtubeBackoff?.until(url))return reject(new Error('YouTube requests temporarily paused. Try again in a few minutes.'));
      const signIn = cfg.cookies?.()?.openFor(url) ?? null;
      const done = (ok) => cfg.cookies?.()?.close(signIn, ok);
      let child;
      const exe = cfg.ytdlp ? cfg.ytdlp() : path.join(cfg.toolsDir, 'yt-dlp.exe');
      const env = signIn && cfg.js ? { ...process.env, ...cfg.js.env } : process.env;
      try { child = run(exe, withCookies(streamArgs(url), signIn?.path, cfg.js?.arg, cfg.js?.cacheDir), { windowsHide: true, env }); } catch (e) { done(false); throw e; }
      let out = '';
      let err = '';
      // Cancel only our redundant metadata lookup. The download continues.
      signal.addEventListener('abort', () => { clearTimeout(timer); child.kill(); }, { once: true });
      const timer = setTimeout(() => { child.kill(); reject(new Error('The source took too long to answer.')); }, RESOLVE_TIMEOUT_MS);
      child.stdout?.on('data', (d) => { out += d; });
      child.stderr?.on('data', (d) => { err += d; });
      child.on('error', (e) => { clearTimeout(timer); done(false); reject(e); });
      child.on('close', (code) => {
        clearTimeout(timer);
        done(code === 0);
        if (code !== 0) {
          const failure = new Error(String(err).split(/\r?\n/).reverse().find((l) => /error/i.test(l))?.slice(0, 300) || `yt-dlp stopped (${code}).`);
          if(!signal.aborted)cfg.youtubeBackoff?.observe(url,err);
          if (isYouTubeAgeFailure(url, String(err))) failure.reason = 'age-verification';
          return reject(failure);
        }
        try { resolve(parseStream(out)); } catch (e) { reject(e); }
      });
    });
  }

  /** The source's audio file for a link: asked once, shared by every request that arrives meanwhile. */
  function resolve(url) {
    if (!streamable(url)) return Promise.reject(new Error('Not a link this app streams from.'));
    const hit = known.get(streamKey(url));
    const t = now();
    if (hit?.pending) return hit.pending;
    if (hit?.value && t - hit.at < STREAM_TTL_MS && (!hit.value.expiresAt || hit.value.expiresAt - t > 60_000)) return Promise.resolve(hit.value);
    const pending = resolveShared(url).then(
      (value) => { known.set(streamKey(url), { at: now(), value }); return value; },
      (e) => { known.delete(streamKey(url)); log(`no stream for ${url} after ${now() - t} ms: ${e && e.message || e}`); throw e; },
    );
    known.set(streamKey(url), { at: t, pending });
    if (known.size > 64) known.delete(known.keys().next().value);
    return pending;
  }

  function deferred(until) {
    const seconds=Math.max(1,Math.ceil((until-now())/1000));
    return new Response('YouTube requests temporarily paused.', {status:429,
      headers:{'retry-after':String(seconds),'cache-control':'no-store'}});
  }

  /** Serve the source's audio for `sourceUrl` at the app's origin, one range at a time. */
  async function serve(req, sourceUrl) {
    const held=cfg.youtubeBackoff?.mediaUntil(sourceUrl);
    if(held)return deferred(held);
    let s;
    try {
      s = await resolve(sourceUrl);
    } catch (e) {
      const until=cfg.youtubeBackoff?.until(sourceUrl);
      if(until&&e?.reason!=='age-verification')return deferred(until);
      const headers = { 'content-type': 'text/plain' };
      if (e && e.reason === 'age-verification') headers['x-stream-error'] = 'age-verification';
      return new Response(String(e && e.message || e), { status: 404, headers });
    }
    const range = req.headers.get('range');
    const headers = { ...s.headers, ...(range && /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {}) };
    let r;
    try {
      r = await fetchPublic(s.url, headers, req.signal);
    } catch (e) {
      return new Response(String(e && e.message || e), { status: 502, headers: { 'content-type': 'text/plain' } });
    }
    if (r.status === 429 && cfg.youtubeBackoff && isYouTubeUrl(sourceUrl)) {
      void r.body?.cancel().catch(() => {});
      return deferred(cfg.youtubeBackoff.mediaDenied(r.headers.get('retry-after')));
    }
    if (r.status === 403 || r.status === 410) known.delete(streamKey(sourceUrl)); // the link expired: ask afresh next time
    if (r.status !== 200 && r.status !== 206) {
      log(`the source answered ${r.status} for ${sourceUrl}`);
      return new Response(`The source answered ${r.status}.`, { status: 502, headers: { 'content-type': 'text/plain' } });
    }
    const out = { 'cache-control': 'no-cache' };
    for (const k of PASS) { const v = r.headers.get(k); if (v) out[k] = v; }
    if (r.status === 206 && !out['accept-ranges']) out['accept-ranges'] = 'bytes';
    return new Response(r.body, { status: r.status, headers: out });
  }

  return { resolve, serve, streamable, downloading, busy: () => [...known.values()].some(entry => entry.pending) };
}

module.exports = { createYoutubeBackoff, createStreams, streamArgs, parseStream, streamable, isAgeRestricted, isYouTubeAgeFailure };
