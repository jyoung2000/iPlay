'use strict';
/**
 * Windows downloaders: yt-dlp and spotDL, run from files shipped inside the app.
 *
 * The page names a URL, a tool and a format. Everything else is decided here:
 *  - the URL must be https and on the tool's host list (mirrored by web/src/engine/downloads.ts;
 *    download-hosts.test.ts fails when they drift);
 *  - arguments are an array handed to spawn() with no shell, and the URL comes after `--` so it can
 *    never be read as an option;
 *  - `--ignore-config` is first for yt-dlp, so a config file cannot add `--exec`;
 *  - files are written to a private temp folder, then moved to the user's Music folder.
 * Background downloads run `parallel` at a time (settable from cache-config, 1-6, default 2, because each
 * slot is a real yt-dlp process); two foreground jobs, newest first, are always additional to them. Progress is real
 * (parsed from the tool's own output) or absent, never invented.
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { testSignIn, withCookies } = require('./yt-cookies.cjs');

const YTDLP_HOSTS = ['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com', 'audius.co'];
const YTDLP_SUFFIXES = ['.bandcamp.com'];
const SPOTDL_HOSTS = ['open.spotify.com'];
function archiveAudioUrl(u) {
  if (u.hostname !== 'archive.org' || u.search || u.hash || (u.port && u.port !== '443')) return false;
  try {
    const filePath = decodeURIComponent(u.pathname);
    return !filePath.includes('..') && /^\/download\/[A-Za-z0-9][A-Za-z0-9._-]{1,100}\/[A-Za-z0-9][A-Za-z0-9._ ()&+-]{0,180}\.(?:mp3|m4a|flac)$/i.test(filePath);
  } catch { return false; }
}
// Compared against the RAW link: new URL() drops dot segments and empty ?/# delimiters that
// Android's java.net.URI keeps, so only a raw===canonical check keeps the three shells identical.
function hearThisTrackUrl(u, raw) {
  return u.hostname === 'hearthis.at' && !u.search && !u.hash && (!u.port || u.port === '443') &&
    raw === `https://hearthis.at${u.pathname}` &&
    /^\/[A-Za-z0-9][A-Za-z0-9._-]{0,100}\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}\/$/.test(u.pathname);
}
/** One slot is one yt-dlp process, so a desktop takes more of them than a phone. */
const PARALLEL_MIN = 1;
const PARALLEL_MAX = 6;
const PARALLEL_DEFAULT = 2;
const FORMATS = ['mp3', 'm4a', 'opus', 'flac', 'wav', 'original'];
const SPOTDL_FORMATS = ['mp3', 'm4a', 'opus', 'flac', 'wav'];
const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'flac', 'opus', 'ogg', 'oga', 'wav', 'webm', 'mka']);
// Downbeat's single-song audio path runs inside the existing job and storage
// boundary. Only canonical watch links can opt in to a cookie-free fetch.
const downbeatLink = url => typeof url === 'string' && /^https:\/\/(?:(?:(?:www|music|m)\.)?youtube\.com\/watch\?v=|youtu\.be\/)[\w-]{11}$/.test(url);

function urlAllowedFor(tool, raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || String(raw).length > 500 || /[\s\x00-\x1f]/.test(String(raw))) return false;
  const host = u.hostname.toLowerCase();
  if (tool === 'spotdl') return SPOTDL_HOSTS.includes(host) && /^\/(intl-[a-z]{2}(-[a-z]{2})?\/)?track\/[A-Za-z0-9]{10,30}\/?$/.test(u.pathname);
  if (tool === 'yt-dlp') return archiveAudioUrl(u) || hearThisTrackUrl(u, String(raw)) || YTDLP_HOSTS.includes(host) || (YTDLP_SUFFIXES.some(s => host.endsWith(s)) && host !== 'www.bandcamp.com' && /^\/track\/[^/]+\/?$/.test(u.pathname));
  return false;
}

/** The complete argument list for one job. Nothing here comes from the page except url and format. */
function buildArgs(tool, url, format, dir, ffmpegPath) {
  if (tool === 'yt-dlp') {
    const a = ['--ignore-config', '--no-colors', '--newline', '--no-mtime', '--no-cache-dir', '--no-playlist', '--ffmpeg-location', ffmpegPath, '--paths', dir, '--output', '%(title).180B.%(ext)s', '--extract-audio', '--embed-metadata'];
    if (format !== 'original') a.push('--audio-format', format);
    a.push('--', url);
    return a;
  }
  // spotDL has no "keep the original" mode; it converts, so "original" means mp3 here.
  const fmt = SPOTDL_FORMATS.includes(format) ? format : 'mp3';
  return ['download', url, '--ffmpeg', ffmpegPath, '--format', fmt, '--output', path.join(dir, '{artists} - {title}.{output-ext}')];
}

function safeName(name) {
  const cleaned = String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  const ext = path.extname(cleaned);
  if (cleaned.length > 160 && AUDIO_EXT.has(ext.slice(1).toLowerCase())) return cleaned.slice(0, 160 - ext.length) + ext;
  return cleaned.slice(0, 160) || 'song';
}

function uniqueIn(dir, name) {
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  let candidate = name;
  for (let i = 2; fs.existsSync(path.join(dir, candidate)); i++) candidate = `${stem} (${i})${ext}`;
  return path.join(dir, candidate);
}

function lastMeaningfulLine(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const err = [...lines].reverse().find((l) => /error/i.test(l));
  return (err || lines[lines.length - 1] || '').slice(0, 400) || null;
}

/**
 * @param {{ toolsDir: string, saveDir: string, tempRoot: string, reveal?: (file: string) => void, spawnImpl?: typeof spawn }} cfg
 */
/**
 * Finished downloads, indexed by the link they were fetched from, so the player can ask "do you
 * hold this song?" and play it on a deck. Kept as a small JSON file beside the saved songs; entries
 * whose file has gone are dropped when read.
 */
function createLibrary(saveDir) {
  const file = path.join(saveDir, '.airwave-library.json');
  let map = null;
  const lengths = new Map();
  function load() {
    if (map) return map;
    map = new Map();
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [url, p] of Object.entries(raw)) if (typeof p === 'string') {
        map.set(url, p);
        if (Number.isSafeInteger(raw.__bytes?.[url])) lengths.set(url, raw.__bytes[url]);
      }
    } catch {
      /* no library yet */
    }
    return map;
  }
  function save() {
    fs.mkdirSync(saveDir, { recursive: true });
    // Keep path entries readable by older versions. The extra object is ignored by them.
    const index = Object.fromEntries(load());
    if (lengths.size) index.__bytes = Object.fromEntries(lengths);
    fs.writeFileSync(file + '.tmp', JSON.stringify(index), 'utf8');
    fs.renameSync(file + '.tmp', file);
  }
  function lookup(url, prune) {
    const p = load().get(url);
    if (!p || !AUDIO_EXT.has(path.extname(p).slice(1).toLowerCase())) return null;
    let stat;
    try { stat = fs.statSync(p, { throwIfNoEntry: false }); }
    catch { return null; } // A disconnected Music folder must not mask the private cache.
    if (!stat && prune) {
      load().delete(url);
      lengths.delete(url);
      try { save(); } catch { /* Missing on disk, even if the index is read only. */ }
    }
    return stat?.isFile() && stat.size > 0 && (!lengths.has(url) || lengths.get(url) === stat.size) ? p : null;
  }
  return {
    urls: () => load().keys(),
    bytes: url => lengths.get(url),
    /** Read-only badge lookup: a missing file is not pruned until a normal `local` request. */
    peek: url => lookup(url, false),
    get: url => lookup(url, true),
    set(url, p) {
      const bytes = fs.statSync(p).size;
      if (!bytes) throw new Error('The downloaded audio file was empty.');
      load().set(url, p);
      lengths.set(url, bytes);
      save();
    },
  };
}

function createDownloads(cfg) {
  // Only the container coordinates a shared ten-slot scheduler.
  const parallelMax = cfg.network?.slots ? 10 : PARALLEL_MAX;
  const cacheMaxGb = cfg.network?.slots ? 300 : 20;
  // The queue cache is private and evictable. A deliberate Download is copied to the user's Music
  // folder and never counted against, or removed by, this limit.
  const cacheDir = cfg.cacheDir || path.join(cfg.tempRoot, 'audio-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  let saveDir = cfg.saveDir;
  const library = createLibrary(cfg.libraryDir || saveDir);
  const cacheIndex = path.join(cacheDir, 'index.json');
  const cached = new Map();
  // An interrupted disk write or truncation must not mark a row playable.
  // Old cache indexes may lack the original byte count.
  function cacheStat(entry) {
    if (!entry || !AUDIO_EXT.has(path.extname(entry.name).slice(1).toLowerCase())) return null;
    // A locked file is temporarily unavailable. It must not prevent restoring
    // the rest of the index or turn every later song into an orphan.
    let stat;
    try { stat = fs.lstatSync(path.join(cacheDir, entry.name), { throwIfNoEntry: false }); }
    catch { return undefined; }
    if (!stat?.isFile() || !stat.size || (Number.isSafeInteger(entry.bytes) && stat.size !== entry.bytes)) return null;
    return stat;
  }
  let canSweep = true;
  try {
    for (const [url, entry] of Object.entries(JSON.parse(fs.readFileSync(cacheIndex, 'utf8')))) {
      if (urlAllowedFor('yt-dlp', url) && entry && typeof entry.name === 'string' && /^[a-f0-9-]{36}\.[a-z0-9]{2,5}$/.test(entry.name)) {
        const stat = cacheStat(entry);
        if (stat === undefined) canSweep = false;
        if (stat || (stat === undefined && Number.isSafeInteger(entry.bytes) && entry.bytes > 0)) cached.set(url, { bytes: stat?.size ?? entry.bytes, name: entry.name, display: safeName(entry.display || entry.name), at: Number(entry.at) || 0,
          ...(cfg.retainQueue && entry.released === true ? { released: true, releasedAbsent: entry.releasedAbsent === true } : {}) });
        else cfg.onCacheEvent?.('missing', { url, reason: 'File missing on disk' });
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') {
      canSweep = false;
      cfg.onCacheEvent?.('missing', { reason: 'Cache index unavailable' });
    }
  }
  // A crash after moving an audio file but before writing the index must not leave an invisible,
  // unmetered file behind. This folder is app-private; never scan or remove the user's Music folder.
  const indexedNames = new Set([...cached.values()].map((e) => e.name));
  for (const name of canSweep ? fs.readdirSync(cacheDir) : []) {
    if (/^[a-f0-9-]{36}\.[a-z0-9]{2,5}$/.test(name) && !indexedNames.has(name)) {
      const orphan = path.join(cacheDir, name);
      if (fs.statSync(orphan).isFile()) fs.unlinkSync(orphan);
    }
  }
  let folderWrites = Promise.resolve();
  let limitBytes = 1024 ** 3;
  let protectedUrls = new Set();
  /** url -> position in the listening order the page asked for. Rank 0 plays soonest. */
  let wantedRank = new Map();
  // Docker's committed queue is shared by linked tabs and Android. Keep
  // its dispatch priority separate from each tab's cache retention plan.
  const queueRank = new Map();
  let playbackWindow = 0;
  function setQueueOrder(urls, protect = 0) {
    queueRank.clear();
    for (const url of urls) if (!queueRank.has(url)) queueRank.set(url, queueRank.size);
    playbackWindow = cfg.retainQueue ? protect : 0;
  }
  // A sleeping tab can still release a song that another device just selected.
  // Keep that release for later, but never spend the active player's bytes.
  const inPlaybackWindow = url => (queueRank.get(url) ?? Infinity) < playbackWindow;
  const protectedNow = url => protectedUrls.has(url) || inPlaybackWindow(url);
  const priority = job => queueRank.get(job.url) ?? (queueRank.size + (wantedRank.get(job.url) ?? 10000));
  let backgroundParallel = PARALLEL_DEFAULT;
  let manualOnly = false;
  // WIN-MAIN-001: validate the index once at startup. A maintenance beat does no disk scan.
  let totalBytes = [...cached.values()].reduce((n, e) => n + e.bytes, 0);
  const cacheBytes = () => totalBytes;
  const budget = cfg.queueBudget;
  budget?.update(totalBytes);
  // Quotas can change while other account workers or a phone are writing.
  const availableLimit = () => budget ? Math.min(limitBytes, budget.limit()) : limitBytes;
  if (cached.size) cfg.onCacheEvent?.('restored', { bytes: totalBytes });
  function dropCache(url) {
    totalBytes -= cached.get(url)?.bytes ?? 0;
    cached.delete(url);
    budget?.update(totalBytes);
  }
  function persistCache() {
    const file = `${cacheIndex}.tmp`;
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(cached)), 'utf8');
    fs.renameSync(file, cacheIndex);
  }
  // Async copies and list mutations share a writer so two finalizers cannot
  // plan against the same free space or choose the same destination.
  let writing = null;
  function serialize(work) {
    const result = (writing || Promise.resolve()).then(work);
    const clear = () => { if (writing === tail) writing = null; };
    const tail = result.then(clear, clear);
    writing = tail;
    return result;
  }
  /**
   * Retention order, not plain LRU, because the cache rolls along the list being listened to:
   *  1. files that are no longer in `wanted` at all go first, least recently used among them;
   *  2. then wanted songs from the TAIL of the playback order backwards, so the songs about to play
   *     are the last to go instead of an arbitrary oldest next song;
   *  3. protected live decks are never candidates, and kept copies live in the Music folder, which
   *     this function never looks at.
   * A BACKGROUND insert may only take the place of a wanted song that sits LATER in the list than
   * itself. That is what keeps the window rolling forward: refusing every wanted song deadlocks a
   * list bigger than the quota (nothing can ever be added again), while allowing any of them lets
   * two background songs evict each other forever. A FOREGROUND song may evict any wanted song.
   */
  function prune(extra = 0, background = false, forUrl = null) {
    // Docker may receive a shorter queue or a lower quota from a different
    // session. Neither event grants permission to remove a loaded track.
    if (cfg.retainQueue && !extra) return;
    const limit = availableLimit();
    const rankOf = (url) => (wantedRank.has(url) ? wantedRank.get(url) : -1);
    const mine = forUrl !== null && wantedRank.has(forUrl) ? wantedRank.get(forUrl) : null;
    const evictable = (url) => {
      if (protectedNow(url) || url === forUrl) return false;
      if (cfg.retainQueue) return cached.get(url)?.released === true;
      if (!wantedRank.has(url)) return true;
      if (!background) return true;
      return mine !== null && wantedRank.get(url) > mine;
    };
    let bytes = cacheBytes() - (cached.get(forUrl)?.bytes ?? 0);
    if (bytes + extra <= limit) return;
    const discard = [];
    const candidates = [...cached].filter(([url]) => evictable(url)).sort((a, b) => {
      const ra = rankOf(a[0]);
      const rb = rankOf(b[0]);
      if ((ra < 0) !== (rb < 0)) return ra < 0 ? -1 : 1;
      if (ra < 0) return a[1].at - b[1].at || (a[0] < b[0] ? -1 : 1);
      return rb - ra;
    });
    for (const [url, e] of candidates) {
      if (bytes + extra <= limit) break;
      discard.push([url, e]);
      bytes -= e.bytes;
    }
    if (bytes + extra > limit) throw new Error('The wanted or protected songs and this download exceed the queue cache limit. Increase it in Settings.');
    for (const [url, e] of discard) {
      fs.rmSync(path.join(cacheDir, e.name), { force: true });
      dropCache(url);
      cfg.onAvailabilityChange?.(url);
      cfg.onCacheEvent?.('evicted', { url, bytes: e.bytes, reason: extra ? 'Cache limit reached' : 'Limit reduced' });
    }
    // ROLLING-CACHE-002: the page re-states the wanted order every couple of seconds so songs the
    // listener has passed get unloaded promptly. Writing the index on every one of those calls
    // would rewrite it constantly for nothing, so persist only when the cache actually changed.
    if (discard.length) persistCache();
  }
  function cachedFile(url) {
    const entry = cached.get(url);
    if (!entry) return null;
    const file = path.join(cacheDir, entry.name);
    const stat = cacheStat(entry);
    if (stat === undefined) return null;
    if (!stat) {
      cfg.onCacheEvent?.('missing', { url, bytes: entry.bytes, reason: 'File missing on disk' });
      dropCache(url);
      cfg.onAvailabilityChange?.(url);
      persistCache();
      return null;
    }
    if (Date.now() - entry.at > 30_000) {
      entry.at = Date.now();
      try { persistCache(); } catch { /* An LRU timestamp must never block a read. */ }
    }
    return file;
  }
  // YT-COOKIES-RUNTIME-001: yt-dlp is the kept-current copy when main supplies one.
  const exe = (n) => (n === 'yt-dlp' && cfg.ytdlp ? cfg.ytdlp() : path.join(cfg.toolsDir, `${n}.exe`));
  const run = cfg.spawnImpl || spawn;
  /** @type {Map<string, any>} */
  const jobs = new Map();
  // A linked phone can supply a complete local recording to its own private
  // queue. It never occupies a provider slot or enters the public job API.
  let incoming;
  const identity = cfg.cacheIdentity || (url => url);
  const importing = url => !!incoming && identity(incoming.url) === identity(url);
  const busyUrl = url => importing(url) || [...jobs.values()].some(j =>
    (j.state === 'queued' || j.state === 'running') && identity(j.url) === identity(url));
  function stageCache(key, url, ext, bytes) {
    const refuse = code => { throw Object.assign(Error('Queue transfer unavailable'), {code}); };
    if (!cfg.retainQueue || !urlAllowedFor('yt-dlp',url) || !AUDIO_EXT.has(ext) ||
        !Number.isSafeInteger(bytes) || bytes < 12 || bytes > 96 * 1024 ** 2) refuse(400);
    if (incoming || busyUrl(url) || hasLocal(url)) refuse(409);
    budget?.touch();
    if (cacheBytes() + bytes > availableLimit()) refuse(507);
    const id = crypto.randomUUID(), name = id + '.' + ext;
    const file = path.join(cacheDir, id + '.part'), dest = path.join(cacheDir, name);
    const transfer = incoming = {key, url};
    return {
      file,
      publish: check => serialize(() => {
        if (incoming !== transfer || transfer.cancelled || hasLocal(url)) refuse(409);
        const stat = fs.lstatSync(file, {throwIfNoEntry:false});
        if (!stat?.isFile() || stat.size !== bytes) refuse(400);
        if (cacheBytes() + bytes > availableLimit()) refuse(507);
        check(); // Final synchronous session, queue and policy check before rename.
        const prior = cached.get(url);
        fs.renameSync(file, dest);
        dropCache(url);
        cached.set(url,{name,bytes,display:'audio.'+ext,at:Date.now()});
        totalBytes += bytes;
        budget?.update(totalBytes);
        try { persistCache(); }
        catch (error) {
          dropCache(url);
          if (prior) { cached.set(url, prior); totalBytes += prior.bytes; }
          budget?.update(totalBytes);
          fs.rmSync(dest,{force:true});
          throw error;
        }
        incoming = null;
        cfg.onCacheEvent?.('cached',{url,bytes});
        cfg.onJobEvent?.({url,state:'ready'});
      }),
      close: async () => {
        if (incoming === transfer) incoming = null;
        await fs.promises.rm(file,{force:true});
      },
    };
  }
  const completed = new Set();
  function finished(j) {
    if (jobs.get(j.id) !== j || completed.has(j.id)) return;
    j.finishedAt = Date.now();
    completed.add(j.id);
    if (completed.size > 50) {
      const oldest = completed.values().next().value;
      completed.delete(oldest);
      jobs.delete(oldest);
    }
    if (j.cache && j.state !== 'done') cfg.onCacheEvent?.(j.cancelled ? 'cancelled' : 'failed',
      { url: j.url, reason: j.cancelReason, error: j.error });
    cfg.onJobEvent?.({ url: j.url, state: j.state === 'done' ? 'ready' : 'failed', error: j.error || undefined });
  }
  const active = { background: 0, foreground: 0 };
  /** Two taps at once, newest first: a tap never waits behind the song the listener just left (DL-FAST-001). */
  const FOREGROUND_SLOTS = 2;
  let preloadTimer;
  function pump() {
    for (const lane of ['foreground', 'background']) {
      // Background songs go in listening order; the listener's own taps newest first.
      const candidates = [...jobs.values()].filter(j => j.state === 'queued' && !j.cancelled && !j.dispatched &&
        (j.background ? 'background' : 'foreground') === lane);
      // A late resolver reply, queue edit, or change of device can alter
      // the next song while all slots are busy. Re-read priority on release.
      if (lane === 'background') candidates.sort((a, b) => priority(a) - priority(b));
      else candidates.reverse();
      for (const j of candidates) {
        // Read the limit per candidate: lowering it mid-flight stops new starts without touching
        // the processes already running, and raising it takes effect on this same pass.
        if (active[lane] >= (lane === 'background' ? backgroundParallel : FOREGROUND_SLOTS)) break;
        if (cfg.network && !cfg.network.permitted(j)) continue;
        if (j.state !== 'queued' || j.cancelled || j.dispatched || (j.background ? 'background' : 'foreground') !== lane) continue;
        // An alias or another device can have failed while this job waited
        // for a slot. Never charge a second provider failure for a deferral.
        if (j.cache && j.background && !j.keep && cfg.cacheRetryAt?.(j.url)) {
          j.error = 'Background retry deferred.';
          cancel(j.id, j.error);
          continue;
        }
        // Stagger speculative starts across libraries. Re-evaluate the queue
        // on wake so a promoted or cancelled job never waits on a stale timer.
        if (j.background && j.cache && !j.keep) {
          const delay = cfg.youtubeBackoff?.backgroundDelay(j.url);
          if (delay > 0) {
            if (!preloadTimer) {
              preloadTimer = setTimeout(() => { preloadTimer = undefined; pump(); }, delay);
              preloadTimer.unref?.();
            }
            continue;
          }
        }
        // Docker shares background capacity across isolated libraries.
        // A user pressing play still gets the independent foreground lane.
        const slots = lane === 'background' ? cfg.network?.slots : undefined;
        if (slots && !slots.acquire(pump)) break;
        active[lane]++;
        j.dispatched = true;
        execute(j).catch(e => fail(j, e.message || String(e))).finally(() => {
          finished(j);
          fs.rm(j.dir, { recursive: true, force: true }, () => undefined);
          active[lane]--;
          slots?.release();
          pump();
        });
      }
    }
  }
  /**
   * PLAY-FAST-WIN-001 (owner, 2026-12-06: "the time it takes to start a song that's downloaded or with a blue icon
   * takes to long"). Running the three tools for their versions used to be `spawnSync`, one after another, on the
   * first `health` question — about 3.2 s with spotDL — and the main process answers every page request, so the
   * song file (/local-audio) and every download reply waited behind it. The tools now run in the background, all
   * at once, and only the Downloads screen (`health` with `tools: true`) waits for their answer.
   */
  let versions = null;
  let probing = null;
  const TOOL_ARGS = [
    ['yt-dlp', ['--version'], (o) => o.trim().split(/\s+/)[0] || null],
    ['spotdl', ['--version'], (o) => (/\d+\.\d+\.\d+/.exec(o) || [])[0] || null],
    ['ffmpeg', ['-version'], (o) => (/version\s+(\S+)/.exec(o) || [])[1] || null],
  ];
  const missing = (name) => ({ id: name, present: false, version: null, method: 'missing', detail: `${name}.exe is not in the app's tools folder.` });
  /** Run one command without blocking the main process: its exit code and output, bounded in time and size. */
  function runQuiet(file, args, opts = {}) {
    return new Promise((resolve) => {
      let out = '', err = '', settled = false;
      const finish = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
      let child;
      try { child = (cfg.probeSpawn || spawn)(file, args, { windowsHide: true, shell: false, ...opts }); }
      catch (e) { return finish({ status: null, stdout: '', stderr: '', error: e }); }
      const cap = opts.maxBuffer || 1_000_000;
      child.stdout?.on('data', (d) => { if (out.length < cap) out += d; });
      child.stderr?.on('data', (d) => { if (err.length < cap) err += d; });
      child.on('error', (e) => finish({ status: null, stdout: out, stderr: err, error: e }));
      child.on('close', (code) => finish({ status: code, stdout: out, stderr: err, error: null }));
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish({ status: null, stdout: out, stderr: err, error: new Error('timed out') }); }, opts.timeout || 45_000);
    });
  }
  function probe() {
    if (versions) return Promise.resolve(versions);
    probing ||= Promise.all(TOOL_ARGS.map(async ([name, args, pick]) => {
      if (!fs.existsSync(exe(name))) return missing(name);
      const r = await runQuiet(exe(name), args, { timeout: 45_000 });
      const out = `${r.stdout || ''}${r.stderr || ''}`;
      const version = r.status === 0 ? pick(out) : null;
      return { id: name, present: Boolean(version), version, method: 'the real tool, shipped inside this app', detail: version ? null : `Could not run ${name}.exe: ${lastMeaningfulLine(out) || r.error?.message || 'no output'}` };
    })).then((v) => { versions = v; return v; }, () => { probing = null; return null; });
    return probing;
  }
  /** What is known about the tools right now, without waiting: a file on disk counts as present until checked. */
  function toolsNow() {
    if (versions) return versions;
    void probe();
    return TOOL_ARGS.map(([name]) => (fs.existsSync(exe(name)) ? { id: name, present: true, version: null, method: 'checking', detail: null } : missing(name)));
  }

  function view(j) {
    return { id: j.id, url: j.url, tool: j.tool, ...(j.downbeat && {source:'downbeat'}), format: j.format, label: j.label, state: j.state, stage: j.stage, percent: j.percent, message: j.message, error: j.error, files: j.files.map((f) => ({ name: f.name, bytes: f.bytes })), saved_to: j.saved_to };
  }

  function health(req = {}) {
    // Only the Downloads screen asks for the checked tool list; every other caller wants the cache figures now.
    if (req.tools === true) return probe().then(() => health({}));
    const tools = toolsNow();
    // The queue cache is the app's real audio footprint. The page shows it next to the limit the
    // owner sets, so it must come from disk here, not from the WebView's own storage estimate.
    // `stream`: main.cjs serves /stream-audio, so the page may play a song while it downloads (STREAM-DL-001).
    let reclaimable = 0;
    if (cfg.retainQueue) for (const [url, entry] of cached) {
      if (entry.released && !protectedNow(url)) reclaimable += entry.bytes;
    }
    return { ready: tools.every((t) => t.present), runs_spotdl: true, tools, saves_to: saveDir,
      ...(cfg.retainQueue ? { cache_reclaimable_bytes: reclaimable } : {}),
      cache_bytes: cacheBytes(), cache_limit_bytes: availableLimit(), stream: Boolean(cfg.streams) };
  }

  async function keep(url) {
    if (!urlAllowedFor('yt-dlp', url)) throw new Error('Not a link this app downloads from.');
    const ongoing = [...jobs.values()].find((j) => j.url === url && (j.state === 'queued' || j.state === 'running'));
    if (ongoing) { ongoing.keep = true; ongoing.compression?.abort(); return { job: view(ongoing) }; }
    const source = library.get(url) || cachedFile(url);
    if (!source) return { job: null };
    let dest = library.get(url);
    if (!dest || path.dirname(dest) !== saveDir) {
      fs.mkdirSync(saveDir, { recursive: true });
      dest = uniqueIn(saveDir, cached.has(url) ? cached.get(url).display : safeName(path.basename(source)));
      // Copy first and index only after success: playback stays on its original file/blob.
      await fs.promises.copyFile(source, dest);
      library.set(url, dest);
    }
    const j = { id: crypto.randomUUID(), url, tool: 'yt-dlp', format: 'original', label: path.basename(dest), state: 'done', stage: 'done', percent: 100, message: null, error: null, files: [{ name: path.basename(dest), path: dest, bytes: fs.statSync(dest).size }], saved_to: saveDir };
    jobs.set(j.id, j);
    finished(j);
    return { job: view(j) };
  }

  function fail(j, reason) {
    j.state = j.cancelled ? 'cancelled' : 'failed';
    j.stage = 'done';
    j.error = j.cancelled ? null : String(reason).slice(0, 600);
  }

  async function execute(j) {
    if (j.cancelled) return;
    if(cfg.youtubeBackoff?.until(j.url))return fail(j,'YouTube requests temporarily paused. Try again in a few minutes.');
    const tool = j.tool;
    if (!fs.existsSync(exe(tool)) || !fs.existsSync(exe('ffmpeg'))) return fail(j, `${tool} is not available in this build.`);
    cfg.youtubeBackoff?.transferStarted(j.url);
    fs.mkdirSync(j.dir, { recursive: true });
    j.state = 'running';
    if (j.cache) cfg.onCacheEvent?.('started', { url: j.url });
    j.stage = 'fetching';
    const args = buildArgs(tool, j.url, j.format, j.dir, exe('ffmpeg'));
    if (j.cache) args.splice(args.indexOf('--'), 0, '--max-filesize', String(limitBytes));
    if (j.cache && /^(?:(?:www|m|on)\.)?soundcloud\.com$/i.test(new URL(j.url).hostname)) {
      // An expired HLS segment must fail the cache job instead of producing a
      // truncated song. Retry the page later to obtain a fresh playlist.
      args.splice(args.indexOf('--'), 0, '--socket-timeout', '15', '--retries', '2',
        '--fragment-retries', '2', '--abort-on-unavailable-fragments',
        '--format', 'bestaudio[format_id!*=preview]/best[format_id!*=preview]');
    }
    // YT-COOKIES-001: a private per-run copy of the listener's YouTube sign-in (YouTube links only).
    const signIn = tool === 'yt-dlp' && !j.downbeat ? cfg.cookies?.()?.openFor(j.url) ?? null : null;
    if (tool === 'yt-dlp' && !signIn && downbeatLink(j.url)) {
      const explicit = j.downbeat;
      j.downbeat = true;
      args.splice(args.indexOf('--'), 0, '--format', 'bestaudio/best',
        ...(explicit ? ['--restrict-filenames'] : []),
        ...(cfg.js?.arg ? ['--js-runtimes', cfg.js.arg] : []),
        ...(j.format === 'mp3' ? ['--audio-quality', '0'] : []));
    }
    if (signIn) args.splice(0, args.length, ...withCookies(args, signIn.path, cfg.js ? cfg.js.arg : null, cfg.js?.cacheDir));
    // A manual save and a queue preload can both supply the player. Keep
    // authenticated jobs and non-yt-dlp tools out of the stream bridge.
    const offer = tool === 'yt-dlp' && !signIn ? cfg.downloading?.(j.url) : null;
    if (offer) args.splice(args.indexOf('--'), 0, '--print', 'before_dl:JPLAY_STREAM:%(.{url,http_headers,ext,acodec,vcodec,protocol,duration})j', '--no-simulate', '--no-quiet', '--progress');
    const env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1', ...((signIn || j.downbeat) && cfg.js ? cfg.js.env : {}) };
    const code = await new Promise((resolve) => {
      let child;
      try {
        child = run(exe(tool), args, { cwd: j.dir, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        j.errText = e.message;
        return resolve(-1);
      }
      j.child = child;
      cfg.network?.track(j, child);
      // A wedged process previously held its queue slot indefinitely. Do
      // not charge time while the server deliberately suspends a transfer.
      let progressAt = Date.now();
      const watchdog = j.cache ? setInterval(() => {
        if (cfg.network?.gate?.[0] && j.background) progressAt = Date.now();
        if (j.cancelled || Date.now() - progressAt < 90_000) return;
        clearInterval(watchdog);
        j.errText = 'Download timed out without progress.';
        killTree(child);
      }, 5000) : undefined;
      watchdog?.unref();
      const stopWatch = () => clearInterval(watchdog);
      child.once('close', stopWatch);
      child.once('error', stopWatch);
      let tail = '';
      const onData = (buf) => {
        for (const raw of buf.toString('utf8').split(/\r?\n|\r/)) {
          const line = raw.trim();
          if (!line) continue;
          tail = `${tail}\n${line}`.slice(-4000);
          const pct = /\[download\]\s+([\d.]+)%/.exec(line);
          if (pct) {
            const value = Math.min(100, Number(pct[1]));
            if (value !== j.percent) progressAt = Date.now();
            j.percent = value;
          }
          if (/^\[(ExtractAudio|Merger|Metadata|EmbedThumbnail)\]/.test(line)) progressAt = Date.now();
          if (/^\[(ExtractAudio|Merger|Metadata|EmbedThumbnail)\]/.test(line) || /^Converting|^Downloaded /.test(line)) j.stage = 'converting';
          j.message = line.slice(0, 300);
        }
      };
      // A signed media URL may span multiple chunks. Never put any of
      // that line in the job message, the error tail, or a log.
      if (offer) {
        const lines = require('node:readline').createInterface({ input: child.stdout, crlfDelay: Infinity });
        lines.on('line', line => {
          if (line.startsWith('JPLAY_STREAM:')) offer(line.slice('JPLAY_STREAM:'.length));
          else onData(line);
        });
      } else child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', (e) => {
        j.errText = e.message;
        resolve(-1);
      });
      child.on('close', (c) => {
        j.errText = j.errText || tail;
        resolve(c);
      });
    });
    offer?.(null);
    j.child = null;
    if (signIn) cfg.cookies?.()?.close(signIn, code === 0);
    if (j.cancelled) return fail(j, 'cancelled');
    if(code!==0)cfg.youtubeBackoff?.observe(j.url,j.errText);
    if (code !== 0) return fail(j, lastMeaningfulLine(j.errText) || `${tool} exited with code ${code}.`);

    // Only Docker opts in. Convert a private staged download before publishing
    // it, so a phone never sees a different byte stream midway through a seek.
    // No other cache writes or foreground jobs wait on the encoder.
    if (cfg.compressCache && j.cache && j.background && !j.keep) {
      const files = audioFiles(j.dir);
      if (files.length === 1) {
        j.compression = new AbortController();
        let smaller;
        try { smaller = await cfg.compressCache(files[0], { signal: j.compression.signal }); }
        catch { /* A failed optimization must never lose the original. */ }
        finally { delete j.compression; }
        return serialize(() => finalize(j, tool, files, smaller));
      }
    }
    return serialize(() => finalize(j, tool));
  }

  function audioFiles(dir) {
    const found = [];
    const walk = (d, depth) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory() && depth < 3) walk(p, depth + 1);
        else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).slice(1).toLowerCase())) found.push(p);
      }
    };
    walk(dir, 0);
    return found;
  }

  async function finalize(j, tool, prepared, smaller) {
    if (j.cancelled) return fail(j, 'cancelled');
    j.stage = 'finalizing';
    const found = prepared || audioFiles(j.dir);
    if (found.length === 0) return fail(j, `${tool} finished without producing an audio file.`);
    if (j.cache) {
      if (found.length !== 1) return fail(j, 'A song must produce exactly one audio file to enter the queue cache.');
      const original = found[0];
      const before = fs.statSync(original).size;
      if (!before) return fail(j, 'The downloaded audio file was empty.');
      let src = original, bytes = before;
      if (smaller && j.background && !j.keep && path.dirname(smaller) === path.dirname(original)) {
        const stat = fs.lstatSync(smaller, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.size > 0 && stat.size < before && path.extname(smaller) === '.m4a') {
          src = smaller;
          bytes = stat.size;
        }
      }
      const display = src === original ? path.basename(src) : path.parse(original).name + '.m4a';
      budget?.touch();
      if (bytes > availableLimit()) return fail(j, 'This song is larger than the queue cache limit. Increase it in Settings.');
      // Pass the song's own URL: its rank in the listening order decides what it may displace, and
      // a re-download of a song already cached must never evict the copy it is replacing.
      const name = `${j.id}${path.extname(src).toLowerCase()}`;
      const dest = path.join(cacheDir, name);
      try {
        try { fs.renameSync(src, dest); } catch { await fs.promises.copyFile(src, dest); }
        // Copying across volumes yields to cancellation and quota changes. No previous
        // recording may be evicted for bytes that aren't going to be published.
        if (j.cancelled) throw new Error('cancelled');
        if (!cacheStat({ name, bytes })) throw new Error('Incomplete queue audio file.');
        prune(bytes, j.background, j.url);
      } catch (error) {
        fs.rmSync(dest,{force:true});
        throw error;
      }
      const replaced = cached.get(j.url);
      dropCache(j.url);
      totalBytes += bytes;
      cached.set(j.url, { bytes, name, display: safeName(display), at: Date.now() });
      budget?.update(totalBytes);
      try { persistCache(); } catch (error) {
        dropCache(j.url);
        if (replaced) { cached.set(j.url,replaced); totalBytes+=replaced.bytes; }
        budget?.update(totalBytes);
        fs.rmSync(dest,{force:true});
        throw error;
      }
      if (bytes < before) cfg.onCacheEvent?.('compressed', { url: j.url, bytes: before - bytes });
      cfg.onCacheEvent?.('cached', { url: j.url, bytes, reason: replaced ? 'Replaced existing copy' : undefined });
      if (replaced) fs.rm(path.join(cacheDir, replaced.name), { force: true }, () => {});
      j.files.push({ name: display, path: dest, bytes });
      j.saved_to = 'Queue cache (temporary)';
      if (j.keep) {
        const permanent = uniqueIn(saveDir, safeName(display));
        fs.mkdirSync(saveDir, { recursive: true });
        await fs.promises.copyFile(dest, permanent);
        library.set(j.url, permanent);
        j.files = [{ name: path.basename(permanent), path: permanent, bytes }];
        j.saved_to = saveDir;
      }
    } else {
      fs.mkdirSync(saveDir, { recursive: true });
      for (const src of found.sort()) {
        const dest = uniqueIn(saveDir, safeName(path.basename(src)));
        try { fs.renameSync(src, dest); } catch { await fs.promises.copyFile(src, dest); }
        j.files.push({ name: path.basename(dest), path: dest, bytes: fs.statSync(dest).size });
      }
      j.saved_to = saveDir;
      // Register whichever tool produced it. Gating this on yt-dlp meant a finished spotdl song was
      // never recorded, so the app could not tell it already held the file and a second Download
      // wrote "Artist - Title (2).opus" instead of reusing it.
      if (j.files.length === 1) library.set(j.url, j.files[0].path);
    }
    j.state = 'done';
    j.stage = 'done';
    j.percent = 100;
  }

  function start({ url, tool, format, label, cache = false, background = false, source }) {
    if (tool !== 'yt-dlp' && tool !== 'spotdl') throw new Error('Unknown tool.');
    if (cache && (tool !== 'yt-dlp' || format !== 'original')) throw new Error('The playback cache accepts only original full songs.');
    if (!FORMATS.includes(format)) throw new Error('Unsupported format.');
    if (!urlAllowedFor(tool, url)) throw new Error(tool === 'spotdl' ? 'spotDL takes a Spotify track link (open.spotify.com/track/…).' : 'yt-dlp downloads from YouTube, YouTube Music and SoundCloud links.');
    // A storage lookup may have been in flight when preloading was switched off.
    if (manualOnly && cache && background && !wantedRank.has(url)) throw new Error('Automatic preloading is off.');
    const existing = [...jobs.values()].find((x) => !x.cancelled && x.url === url && (x.state === 'queued' || x.state === 'running'));
    if (existing) {
      if (!background) { existing.background = false; existing.compression?.abort(); }
      cfg.network?.update(existing);
      queueMicrotask(pump);
      return view(existing);
    }
    // Docker shares a source cooldown across background callers. A manual
    // request can still start immediately or promote a job already running.
    const pause=cfg.youtubeBackoff?.until(url);
    if(pause)throw Object.assign(new Error('YouTube requests temporarily paused. Try again in a few minutes.'),{retryAt:pause});
    const retryAt = cache && background && cfg.cacheRetryAt?.(url);
    if (retryAt) throw Object.assign(new Error('Background retry deferred.'), { retryAt });
    const running = [...jobs.values()].filter((x) => x.state === 'queued' || x.state === 'running').length;
    if (cache) budget?.touch();
    if (cfg.retainQueue && cache && cacheBytes() >= availableLimit() &&
        ![...cached].some(([key, entry]) => entry.released && !protectedNow(key))) {
      throw Object.assign(new Error('Queue cache limit reached.'), { code: 507 });
    }
    if (running >= 20) throw new Error('Too many downloads are waiting. Let some finish first.');
    const id = crypto.randomUUID();
    const j = { id, url, tool, format, cache: Boolean(cache), background: Boolean(background), label: String(label || '').slice(0, 200), state: 'queued', stage: 'queued', percent: null, message: null, error: null, files: [], saved_to: null, cancelled: false, child: null, errText: '', dir: path.join(cfg.tempRoot, id) };
    j.downbeat = source === 'downbeat';
    jobs.set(id, j);
    queueMicrotask(pump);
    return view(j);
  }

  function killTree(child) {
    if (!child || !child.pid) return;
    if (cfg.network && process.platform === 'linux') {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already finished */ }
      return;
    }
    // yt-dlp and spotDL are PyInstaller one-file programs: the visible process has a child.
    if (process.platform !== 'win32') { child.kill(); return; }
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .once('error', () => { try { child.kill(); } catch { /* already gone */ } });
  }

  function cancel(id, reason = 'User request') {
    const j = jobs.get(id);
    if (!j) return false;
    if (j.state === 'queued' || j.state === 'running') {
      j.cancelReason = reason;
      j.cancelled = true;
      j.compression?.abort();
      killTree(j.child);
      if (j.state === 'queued') {
        j.state = 'cancelled';
        j.stage = 'done';
        finished(j);
      }
    }
    return true;
  }

  /**
   * Spotify search by spotDL's own `save` command. spotDL writes the songs it finds to a JSON file
   * (no download happens); the file is read and deleted here. Bounded: 45 s and a 2 MB answer.
   */
  // PLAY-FAST-WIN-001: a Spotify search runs spotDL for seconds; it used to be spawnSync, freezing the main process
  // (and so every song file and download reply) for the whole search. It now runs in the background.
  async function searchSpotify(query, limit) {
    const q = String(query || '').trim().slice(0, 200);
    if (!q) return { songs: [] };
    if (!fs.existsSync(exe('spotdl'))) throw new Error("spotDL is not in the app's tools folder.");
    fs.mkdirSync(cfg.tempRoot, { recursive: true });
    const file = path.join(cfg.tempRoot, `search-${crypto.randomUUID()}.spotdl`);
    const env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1' };
    try {
      const r = await runQuiet(exe('spotdl'), ['save', q, '--save-file', file, '--log-level', 'ERROR'], { env, timeout: 45_000, maxBuffer: 2_000_000 });
      if (r.error) throw new Error(`spotDL could not run: ${r.error.message}`);
      if (!fs.existsSync(file)) throw new Error(lastMeaningfulLine(`${r.stdout || ''}
${r.stderr || ''}`) || 'spotDL found nothing for that search.');
      const size = fs.statSync(file).size;
      if (size > 2_000_000) throw new Error('spotDL answered with more than 2 MB.');
      const songs = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { songs: Array.isArray(songs) ? songs.slice(0, Math.max(1, Math.min(25, Number(limit) || 12))) : [] };
    } finally {
      fs.rm(file, { force: true }, () => undefined);
    }
  }

  function handle(req) {
    if (['keep', 'open-list', 'save-list'].includes(req.op) ||
        (writing && ['cache-config', 'cache-clear', 'evict'].includes(req.op))) {
      return serialize(() => dispatch(req));
    }
    return dispatch(req);
  }
  function dispatch(req) {
    switch (req.op) {
      case 'health':
        return health(req);
      // YT-COOKIES-001: whether a YouTube sign-in is saved (never a cookie), save a pasted one, or remove it.
      case 'yt-cookies':
      case 'yt-cookies-save':
      case 'yt-cookies-test':
      case 'yt-cookies-clear': {
        const store = cfg.cookies?.();
        if (!store) return { error: 'This build cannot keep a YouTube sign-in.' };
        const target = typeof store.forAccount === 'function' ? store.forAccount(req.accountId) : store;
        // YT-COOKIES-TEST-001: one yt-dlp run on an age-restricted video with the saved sign-in.
        if (req.op === 'yt-cookies-test') {
          const exe = cfg.ytdlp ? cfg.ytdlp() : path.join(cfg.toolsDir, 'yt-dlp.exe');
          if (!fs.existsSync(exe)) return { ok: false, verdict: 'setup', message: 'jPlay is still setting up its YouTube tools. Test again in a minute.', tested_at: Date.now() };
          return testSignIn(target, (args) => new Promise((resolve) => {
            let output = '';
            const child = (cfg.spawnImpl || spawn)(exe, args, { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1', ...(cfg.js ? cfg.js.env : {}) } });
            const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 90_000);
            child.stdout?.on('data', (d) => { output += d; });
            child.stderr?.on('data', (d) => { output += d; });
            child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, output: `${output}\n${e.message}` }); });
            child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }); });
          }), Date.now, cfg.js ? cfg.js.arg : null);
        }
        if (req.op === 'yt-cookies') return target.status();
        if (req.op === 'yt-cookies-clear') return target.clear();
        return target.save(String(req.text ?? ''));
      }
      case 'yt-accounts': {
        const store = cfg.cookies?.();
        return store?.statuses ? store.statuses() : { active: null, accounts: {} };
      }
      case 'yt-accounts-active': {
        const store = cfg.cookies?.();
        if (!store?.setActive) return { error: 'This build cannot keep YouTube accounts.' };
        return store.setActive(req.accountId ?? null);
      }
      case 'spotify-search':
        return searchSpotify(req.query, req.limit);
      case 'start':
        if (req.source === 'downbeat' && (req.tool !== 'yt-dlp' || !downbeatLink(req.url)))
          throw new Error('Downbeat requires a single YouTube or YouTube Music recording.');
        if (req.cache && importing(req.url)) return {job:null,running:true};
        // The desktop bridge can deliver a stale start after the file has landed.
        // A verified hit wins even when the provider is now on cooldown.
        if (cfg.reuseLocal && req.cache && req.tool === 'yt-dlp' && req.format === 'original' && urlAllowedFor(req.tool, req.url)) {
          const hit = dispatch({ op: 'local', url: req.url });
          if (hit.file) {
            cfg.onJobEvent?.({ url: req.url, state: 'ready' });
            return { job: null, ...hit };
          }
        }
        return { job: start(req) };
      case 'jobs':
        return { jobs: [...jobs.values()].filter(j => !req.active || j.finishedAt == null || Date.now() - j.finishedAt <= 10_000).map(view) };
      case 'cache-config': {
        const gb = Number(req.limitGb);
        if (!Number.isFinite(gb) || gb < 0.25 || gb > cacheMaxGb) throw new Error(`Queue cache size must be between 0.25 and ${cacheMaxGb} GB.`);
        const urls = (name, max, fallback) => {
          const list = req[name] === undefined ? fallback : req[name];
          if (!Array.isArray(list) || list.length > max || list.some(url => typeof url !== 'string' || !urlAllowedFor('yt-dlp', url))) throw new Error(`${name} must contain at most ${max} valid URLs.`);
          return list;
        };
        // Omitting parallel keeps whatever is in force; a bad value is refused, never quietly clamped.
        let nextParallel = backgroundParallel;
        if (req.parallel !== undefined) {
          if (typeof req.parallel !== 'number' || !Number.isInteger(req.parallel) || req.parallel < PARALLEL_MIN || req.parallel > parallelMax) {
            throw new Error(`parallel must be a whole number of background downloads between ${PARALLEL_MIN} and ${parallelMax}.`);
          }
          nextParallel = req.parallel;
        }
        const keepQueued = cfg.network?.slots && req.keepQueued === true;
        const nextProtected = new Set(urls('protected', 3, keepQueued ? [...protectedUrls] : []));
        // Order is meaning here, not decoration: it is the playback order the retention plan rolls along.
        const nextWanted = new Map();
        urls('wanted', 10000, keepQueued ? [...wantedRank.keys()] : []).forEach((url, i) => { if (!nextWanted.has(url)) nextWanted.set(url, i); });
        const previousLimit = limitBytes;
        const previousProtected = protectedUrls;
        const previousWanted = wantedRank;
        limitBytes = Math.floor(gb * 1024 ** 3);
        protectedUrls = nextProtected;
        // The new list is in force for the plan: songs the listener just left behind are the first
        // to go when a lowered limit has to be met, ahead of any song still on the new list.
        wantedRank = nextWanted;
        if (cfg.retainQueue && req.wanted) {
          let changed = false;
          // A played song may stay visible in the queue through restarts.
          // Only an actual removal followed by a re-add restores its hold.
          for (const [url, entry] of cached) {
            if (!entry.released) continue;
            if (!entry.releasedAbsent && !nextWanted.has(url)) { entry.releasedAbsent = true; changed = true; }
            else if (entry.releasedAbsent && nextWanted.has(url)) {
              delete entry.released; delete entry.releasedAbsent; changed = true;
            }
          }
          if (changed) persistCache();
        }
        try { prune(); } catch (e) { limitBytes = previousLimit; protectedUrls = previousProtected; wantedRank = previousWanted; throw e; }
        budget?.cap(limitBytes);
        if (previousLimit !== limitBytes) cfg.onCacheEvent?.('limit', { bytes: limitBytes });
        backgroundParallel = nextParallel;
        manualOnly = req.manualOnly === true;
        // Only obsolete BACKGROUND list work is cancelled. A song the listener asked for by hand -
        // a foreground job, or one a Keep is riding on - is never thrown away by a change of list.
        // DL-KEEP-RUNNING-001 (owner, 2026-12-17): nor is a job whose bytes are already arriving; only QUEUED
        // obsolete work is dropped. The finished file is the first the cache evicts when it next needs room.
        for (const j of jobs.values()) {
          if (!j.cache || !j.background || j.keep) continue;
          // The shared Docker cache has independent browser and server queues.
          // Updating one set of priorities must not cancel the other's requests.
          if (keepQueued) continue;
          if (!wantedRank.has(j.url) && !protectedUrls.has(j.url) && (manualOnly || j.state === 'queued')) cancel(j.id, 'Queue changed');
        }
        // A raised limit must start queued songs now, not when a running download happens to end.
        pump();
        return { bytes: cacheBytes(), limitBytes:availableLimit(), parallel: backgroundParallel };
      }
      case 'cache-clear': {
        if (incoming) incoming.cancelled = true;
        /*
         * RESET-APP-001: put the audio cache back to empty, as part of "reset everything back to
         * default". Only the app's own evictable cache is touched — a copy the owner chose to Keep
         * lives in their Music folder and is their property, so it is never removed here. Running
         * downloads are cancelled first, or a job in flight would write a new file straight after.
         */
        for (const job of jobs.values()) {
          if (job.state === 'running' || job.state === 'queued') cancel(job.id, 'Cache cleared');
        }
        let removed = 0;
        const beforeClear = cacheBytes();
        for (const [url, entry] of [...cached]) {
          try {
            fs.rmSync(path.join(cacheDir, entry.name), { force: true });
            removed++;
          } catch { /* a file already gone is still a file gone */ }
          dropCache(url);
          cfg.onAvailabilityChange?.(url);
        }
        // Sweep anything the index had lost track of, so "cleared" means the directory is empty.
        for (const name of fs.readdirSync(cacheDir)) {
          if (name === 'index.json') continue;
          try { fs.rmSync(path.join(cacheDir, name), { force: true, recursive: true }); removed++; } catch { /* ignore */ }
        }
        persistCache();
        cfg.onCacheEvent?.('cleared', { bytes: beforeClear, reason: 'Cache cleared' });
        return { removed, bytes: cacheBytes() };
      }
      case 'keep':
        return keep(String(req.url || ''));
      case 'choose-folder':
        if (!cfg.chooseFolder) throw new Error('Folder picker is unavailable.');
        return Promise.resolve(cfg.chooseFolder(saveDir)).then((dir) => {
          if (!dir) return { saves_to: saveDir };
          fs.mkdirSync(dir, { recursive: true });
          saveDir = dir;
          return { saves_to: saveDir };
        });
      case 'cancel':
        return { ok: cancel(String(req.id)) };
      case 'evict': {
        // REMOVE-FOREVER-001: a song removed from the queue loses the app's own cached copy. A copy kept in the
        // Music folder belongs to the owner and is not touched.
        const url = String(req.url || '');
        const entry = cached.get(url);
        if (!entry) return { removed: false };
        if (cfg.retainQueue && req.ifNeeded === true) {
          updateReleases([url], []);
          return { removed: false, released: true };
        }
        try { fs.unlinkSync(path.join(cacheDir, entry.name)); } catch (e) { if (e && e.code !== 'ENOENT') throw e; }
        dropCache(url);
        cfg.onAvailabilityChange?.(url);
        persistCache();
        cfg.onCacheEvent?.('evicted', { url, bytes: entry.bytes, reason: 'Removed from queue' });
        return { removed: true };
      }
      case 'forget': {
        cancel(String(req.id));
        completed.delete(String(req.id));
        return { ok: jobs.delete(String(req.id)) };
      }
      case 'local-batch': {
        // QUEUE-HYDRATE-001: Windows answers the same bounded read-only badge lookup as Android.
        // Do not refresh LRU recency or prune the kept index just to paint a queue row.
        if (!Array.isArray(req.urls)) throw new Error('urls must be an array.');
        if (req.urls.length > 100) throw new Error('At most 100 badge links per request.');
        const items = Object.create(null);
        for (const url of req.urls) {
          if (typeof url !== 'string' || (!urlAllowedFor('yt-dlp', url) && !urlAllowedFor('spotdl', url))) continue;
          items[url] = { kept: library.peek(url) !== null, cached: !!cacheStat(cached.get(url)) };
        }
        return { items };
      }
      case 'local': {
        // What the shell holds for a link: the finished file, or whether a job for it is running.
        const url = String(req.url || '');
        // Either downloader's link is a fair question: asking "do you hold this?" about a Spotify
        // track used to throw, so the app could never see a finished spotdl download.
        if (!urlAllowedFor('yt-dlp', url) && !urlAllowedFor('spotdl', url)) throw new Error('Not a link this app downloads from.');
        // `kept` and `cached` are reported separately: the card badge must distinguish a permanent
        // Music-folder copy from an evictable queue-cache entry. `file` is either, for playback.
        const keptPath = library.get(url);
        const cachedPath = cachedFile(url);
        const p = keptPath || cachedPath;
        const running = busyUrl(url);
        // Never resurrect an old failure after a successful retry was evicted.
        const latest = [...jobs.values()].reverse().find((j) => j.url === url);
        const name = p && (req.source === 'downbeat' && !keptPath && cached.get(url)?.display || path.basename(p));
        return { file: p ? { name, bytes: fs.statSync(p).size } : null, kept: Boolean(keptPath), cached: Boolean(cachedPath), running, error: !p && !running ? latest?.error || null : null };
      }
      case 'open-list':
        return openList(req);
      case 'save-list':
        // Serialize folder writes so concurrent saves share the same storage budget.
        return folderWrites = folderWrites.catch(() => {}).then(() => saveList(req));
      case 'open-saved': {
        const folder = savedFolder(req);
        const ok = fs.existsSync(folder);
        if (ok && cfg.openFolder) cfg.openFolder(folder);
        return { ok, folder };
      }
      case 'reveal': {
        const j = jobs.get(String(req.id));
        const f = j && j.files[0];
        if (!f) return { ok: false };
        if (cfg.reveal) cfg.reveal(f.path);
        return { ok: true };
      }
      default:
        throw new Error('Unknown request.');
    }
  }

  /**
   * LIST-FOLDER-001. Owner: "add a button where the user can open the local folder with the current
   * song list / queue". The list's downloaded songs go in <music folder>\Song lists\<list name>,
   * numbered in play order, with an .m3u8 so any player plays them in that order, and the folder is
   * opened. Each file is a hard link to the download (no second copy on the same drive; a copy when
   * the drives differ). The folder's .airwave-list.json names what the app put there, so opening the
   * list again replaces only those and leaves anything the owner added.
   */
  async function openList(req) {
    const name = safeName(String(req.name || 'Now playing queue')).slice(0, 80).replace(/^\.+/, '') || 'Now playing queue';
    const songs = Array.isArray(req.songs) ? req.songs.slice(0, 5000) : [];
    const root = path.join(saveDir, 'Song lists');
    const folder = path.join(root, name);
    if (path.dirname(folder) !== root) throw new Error('Bad list name.');
    fs.mkdirSync(folder, { recursive: true });
    const manifest = path.join(folder, '.airwave-list.json');
    let before = [];
    try { before = JSON.parse(fs.readFileSync(manifest, 'utf8')).files || []; } catch { /* first time */ }
    for (const f of before) {
      if (typeof f === 'string' && f === path.basename(f) && !f.startsWith('.')) {
        try { fs.rmSync(path.join(folder, f), { force: true }); } catch { /* in use: left as it is */ }
      }
    }
    const files = [];
    const lines = ['#EXTM3U'];
    for (const song of songs) {
      const link = String((song && song.url) || '');
      if (!urlAllowedFor('yt-dlp', link) && !urlAllowedFor('spotdl', link)) continue;
      const src = library.get(link) || cachedFile(link);
      if (!src) continue;
      const title = String(song.title || 'Song').slice(0, 120);
      const artist = String(song.artist || '').slice(0, 80);
      const label = artist ? `${title} - ${artist}` : title;
      const file = safeName(`${String(files.length + 1).padStart(2, '0')} ${label}`).slice(0, 150) + path.extname(src);
      const dest = path.join(folder, file);
      try {
        try { await fs.promises.link(src, dest); } catch (e) { if (e.code === 'EEXIST') { fs.rmSync(dest, { force: true }); await fs.promises.link(src, dest); } else await fs.promises.copyFile(src, dest); }
      } catch { continue; }
      files.push(file);
      lines.push(`#EXTINF:-1,${artist ? `${artist} - ` : ''}${title}`.replace(/[\r\n]/g, ' '), file);
    }
    const playlist = `${name}.m3u8`;
    fs.writeFileSync(path.join(folder, playlist), lines.join('\r\n') + '\r\n', 'utf8');
    fs.writeFileSync(manifest, JSON.stringify({ files: [...files, playlist] }), 'utf8');
    if (cfg.openFolder) cfg.openFolder(folder);
    return { ok: true, held: files.length, total: songs.length, folder };
  }

  /**
   * LIST-SAVE-FOLDER-001: where one saved list or album lives on disk — <music folder>\Albums\<name> or
   * <music folder>\Lists\<name>. The name cannot leave that folder.
   */
  function savedFolder(req) {
    const kind = String(req.kind || '');
    if (kind !== 'album' && kind !== 'list') throw new Error('Save an album or a list.');
    const root = path.join(saveDir, kind === 'album' ? 'Albums' : 'Lists');
    const name = safeName(String(req.name || '')).slice(0, 120).replace(/^\.+/, '') || (kind === 'album' ? 'Album' : 'List');
    const folder = path.join(root, name);
    if (path.dirname(folder) !== root) throw new Error('Bad list name.');
    return folder;
  }

  /**
   * LIST-SAVE-FOLDER-001. Owner: "quick download entire saved playlist / album and download into
   * seperated folder for just those tracks". The page asks for every song and calls this again as more
   * finish: each held song is linked (or copied across drives) into the list's own folder, numbered by
   * its place in the list, and the .m3u8 is rewritten in that order. A song already in the folder is
   * never removed or replaced. The folder copy becomes the kept copy when the song had none, so it plays
   * offline and the cache limit cannot take it away.
   */
  async function remainingFolderBytes(gb) {
    if (!(gb > 0)) return Infinity;
    let left = Math.floor(gb * 1024 ** 3);
    for (const section of ['Lists', 'Albums']) {
      const root = path.join(saveDir, section);
      if (!fs.existsSync(root)) continue;
      for (const entry of await fs.promises.readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(root, entry.name);
        for (const file of await fs.promises.readdir(dir, { withFileTypes: true })) {
          if (!file.isFile() || file.name.startsWith('.') || file.name.endsWith('.m3u8')) continue;
          left -= (await fs.promises.stat(path.join(dir, file.name))).size;
        }
      }
    }
    return left;
  }

  async function saveList(req) {
    let left = await remainingFolderBytes(req.savedGb), full = false;
    const folder = savedFolder(req);
    fs.mkdirSync(folder, { recursive: true });
    const manifest = path.join(folder, '.airwave-list.json');
    let held = {};
    try {
      const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (m && typeof m.songs === 'object' && !Array.isArray(m.songs)) held = m.songs;
    } catch { /* first time */ }
    // What is still on disk: a file the owner deleted is simply fetched into place again.
    for (const [u, e] of Object.entries(held)) {
      if (!e || typeof e.file !== 'string' || e.file !== path.basename(e.file) || !fs.existsSync(path.join(folder, e.file))) delete held[u];
    }
    const songs = Array.isArray(req.songs) ? req.songs.slice(0, 5000) : [];
    for (const song of songs) {
      const link = String((song && song.url) || '');
      if (held[link] || (!urlAllowedFor('yt-dlp', link) && !urlAllowedFor('spotdl', link))) continue;
      const src = library.get(link) || cachedFile(link);
      if (!src) continue;
      const n = Math.max(1, Math.min(9999, Math.floor(Number(song.n)) || 1));
      const title = String(song.title || 'Song').slice(0, 120);
      const artist = String(song.artist || '').slice(0, 80);
      const label = artist ? `${title} - ${artist}` : title;
      const file = safeName(`${String(n).padStart(2, '0')} ${label}`).slice(0, 150) + path.extname(src);
      const dest = path.join(folder, file);
      try {
        if (!fs.existsSync(dest)) {
          const size = (await fs.promises.stat(src)).size;
          if (size > left) { full = true; break; }
          try { await fs.promises.link(src, dest); } catch { await fs.promises.copyFile(src, dest); }
          left -= size;
        }
      } catch { continue; }
      held[link] = { file, n, title, artist };
      if (!library.get(link)) library.set(link, dest);
    }
    const order = Object.values(held).sort((a, b) => a.n - b.n || a.file.localeCompare(b.file));
    const lines = ['#EXTM3U'];
    for (const e of order) lines.push(`#EXTINF:-1,${e.artist ? `${e.artist} - ` : ''}${e.title}`.replace(/[\r\n]/g, ' '), e.file);
    fs.writeFileSync(path.join(folder, `${path.basename(folder)}.m3u8`), lines.join('\r\n') + '\r\n', 'utf8');
    fs.writeFileSync(manifest, JSON.stringify({ songs: held }), 'utf8');
    const total = Number.isFinite(Number(req.total)) ? Math.max(0, Math.floor(Number(req.total))) : songs.length;
    if (full) throw new Error('Saved music limit reached. Increase it in Settings to save more songs.');
    return { ok: true, held: order.length, total, folder };
  }

  function shutdown() {
    clearTimeout(preloadTimer);
    if (incoming) incoming.cancelled = true;
    cfg.network?.slots?.forget(pump);
    for (const j of jobs.values()) {
      j.cancelled = true;
      j.compression?.abort();
      killTree(j.child);
    }
  }

  /** The file held for a link, for the shell to serve at the app origin; null when there is none. */
  const localFile = (url) => (urlAllowedFor('yt-dlp', url) || urlAllowedFor('spotdl', url) ? library.get(url) || cachedFile(url) : null);
  // A Windows playback request may arrive before the renderer updates cache-config.
  // Offer the private copy first, without a synchronous Music-folder or index write.
  function* playbackFiles(url) {
    if (!urlAllowedFor('yt-dlp', url) && !urlAllowedFor('spotdl', url)) return;
    const entry = cached.get(url);
    if (entry && cacheStat(entry)) {
      entry.at = Date.now();
      yield { file: path.join(cacheDir, entry.name), bytes: entry.bytes };
    }
    const file = library.peek(url);
    if (file) yield { file, bytes: library.bytes(url) };
  }
  // An archive is a read-only lookup. Do not rewrite the whole cache index
  // or move the playback eviction order for every track in a long queue.
  const exportFile = (url) => {
    if (!urlAllowedFor('yt-dlp',url) && !urlAllowedFor('spotdl',url)) return null;
    const src = library.peek(url) || (cacheStat(cached.get(url)) && path.join(cacheDir,cached.get(url).name));
    return src && AUDIO_EXT.has(path.extname(src).slice(1).toLowerCase()) &&
      fs.lstatSync(src, {throwIfNoEntry:false})?.isFile() ? src : null;
  };

  const busy = () => !!incoming || active.foreground > 0 || active.background > 0 ||
    [...jobs.values()].some(job=>job.state==='queued'||job.state==='running');
  const cacheStatus = () => ({ scope: cfg.cacheScope, bytes: totalBytes, limit: availableLimit(), count: cached.size, active: busy() });
  // Internal Docker metadata lookups must not count as plays or change eviction order.
  function* knownUrls() { yield* cached.keys(); yield* library.urls(); }
  const hasLocal = url => Boolean(library.peek(url) || cacheStat(cached.get(url)));
  // A linked queue jump can retire hundreds of rows at once. Persist one
  // snapshot instead of blocking Range reads on a rewrite for each row.
  function updateReleases(release, retain) {
    if (!cfg.retainQueue) return;
    let changed = false;
    for (const url of release) {
      const entry = cached.get(url);
      if (entry && !entry.released) { entry.released = true; changed = true; }
    }
    for (const url of retain) {
      const entry = cached.get(url);
      if (entry?.released) { delete entry.released; delete entry.releasedAbsent; changed = true; }
    }
    if (changed) persistCache();
  }
  const hold = url => updateReleases([], [url]);
  return { handle, health, shutdown, localFile, playbackFiles, exportFile, pump, busy, cacheStatus, knownUrls, hasLocal, hold, updateReleases, setQueueOrder, inPlaybackWindow,
    stageCache, busyUrl, importing, incomingSource:key=>incoming?.key===key?incoming?.url:null };
}

module.exports = { createDownloads, buildArgs, urlAllowedFor, downbeatLink, safeName, YTDLP_HOSTS, YTDLP_SUFFIXES, SPOTDL_HOSTS, FORMATS };
