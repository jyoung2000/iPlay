'use strict';
// SC-STREAM-001. Owner, 2026-12-05: "How can we stream music from soundcloud like we stream music from youtube so
// we can play it faster without having to immediately download".
//
// SoundCloud offers only HLS now (hls/aac_160k, hls/aac_96k, hls/abr_sq; no progressive file on any track tested).
// The progressive stream step spent 4-5 s on "Requested format is not available", and yt-dlp's HLS lookup spent
// another 4-5 s re-reading SoundCloud's client id each run (--no-cache-dir). This asks SoundCloud's api-v2 itself,
// the same API the discovery engine searches with, and remembers the client id: measured 0.6-1.0 s to the playlist.
//
// Only these hosts are contacted, over https: soundcloud.com, a-v2.sndcdn.com, api-v2.soundcloud.com and
// playback.media-streaming.soundcloud.cloud. hls.cjs then fetches the playlist and pieces through its own
// public-address checks.
const PAGE_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const FETCH_HOSTS = new Set(['soundcloud.com', 'a-v2.sndcdn.com', 'api-v2.soundcloud.com', 'playback.media-streaming.soundcloud.cloud']);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const CLIENT_TTL = 7 * 24 * 3600 * 1000;
const MAX_TEXT = 4_000_000;

/** A SoundCloud song page (soundcloud.com/<artist>/<track>): what this resolver streams. */
function soundCloudPage(raw) {
  try {
    const u = new URL(String(raw));
    return u.protocol === 'https:' && PAGE_HOSTS.has(u.hostname.toLowerCase()) && u.pathname.split('/').filter(Boolean).length >= 2;
  } catch { return false; }
}

function allowedFetch(raw) {
  try {
    const u = new URL(String(raw));
    return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') && FETCH_HOSTS.has(u.hostname.toLowerCase());
  } catch { return false; }
}

const scriptUrls = (home) => [...String(home).matchAll(/<script crossorigin src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
const clientIdIn = (js) => /client_id\s*:\s*"([0-9a-zA-Z]{32})"/.exec(String(js))?.[1] ?? null;

/** Plain HLS AAC, 160 kbps first. A preview-only track (policy SNIP) or a snipped stream is never chosen. */
function pickTranscoding(track) {
  if (!track || track.policy === 'SNIP') return null;
  const rank = (t) => {
    const f = t?.format || {};
    if (f.protocol !== 'hls' || t.snipped || !t.url) return 9;
    const mp4 = String(f.mime_type || '').startsWith('audio/mp4');
    const preset = String(t.preset || '');
    return mp4 && preset.startsWith('aac_160') ? 0 : mp4 && preset.startsWith('aac') ? 1 : mp4 ? 2 : 3; // opus/mp3 HLS last
  };
  const best = (track.media?.transcodings || []).map((t) => [rank(t), t]).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0])[0];
  return best ? best[1].url : null;
}

class HttpStatus extends Error { constructor(status) { super(`SoundCloud status ${status}.`); this.status = status; } }

// The first look-up reads SoundCloud's client id from its scripts (about 3 s, measured); [store] keeps it between
// runs so that cost is paid once a week, not once per app start. The id is a public app key, not a credential.
function createScResolver({ fetchImpl = globalThis.fetch, now = Date.now, store = null } = {}) {
  let client = null; // { id, at }
  try { const saved = store?.load(); if (saved && /^[0-9a-zA-Z]{32}$/.test(saved.id) && Number.isFinite(saved.at)) client = saved; } catch { /* a bad file is a fresh start */ }
  async function get(raw, hops = 0) {
    if (!allowedFetch(raw)) throw new Error('Refused SoundCloud host.');
    const r = await fetchImpl(raw, { headers: { 'user-agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(12000) });
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const next = r.headers.get('location');
      if (!next || hops >= 4) throw new Error('Too many SoundCloud redirects.');
      return get(new URL(next, raw).href, hops + 1);
    }
    if (!r.ok) throw new HttpStatus(r.status);
    const text = await r.text();
    if (text.length > MAX_TEXT) throw new Error('SoundCloud response too large.');
    return text;
  }
  async function clientId(refresh) {
    if (!refresh && client && now() - client.at < CLIENT_TTL) return client.id;
    for (const s of scriptUrls(await get('https://soundcloud.com/')).reverse().slice(0, 12)) {
      const id = clientIdIn(await get(s).catch(() => ''));
      if (id) { client = { id, at: now() }; try { store?.save(client); } catch { /* memory still has it */ } return id; }
    }
    throw new Error("SoundCloud's client id was not found.");
  }
  /** The song's HLS playlist address, in hls.cjs's { url, headers } shape. */
  async function resolve(page) {
    if (!soundCloudPage(page)) throw new Error('Not a SoundCloud song page.');
    let id = await clientId(false);
    const ask = (cid) => get(`https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(page)}&client_id=${cid}`);
    let body;
    try { body = await ask(id); } catch (e) {
      if (!(e instanceof HttpStatus) || (e.status !== 401 && e.status !== 403)) throw e;
      id = await clientId(true); // SoundCloud rotated its client id: read the new one, once
      body = await ask(id);
    }
    const track = JSON.parse(body);
    const transcoding = pickTranscoding(track);
    if (!transcoding) throw new Error('No full-length SoundCloud HLS stream.');
    const auth = track.track_authorization ? `&track_authorization=${encodeURIComponent(track.track_authorization)}` : '';
    const stream = JSON.parse(await get(`${transcoding}${transcoding.includes('?') ? '&' : '?'}client_id=${id}${auth}`));
    if (!allowedFetch(stream.url)) throw new Error('Unexpected SoundCloud playlist host.');
    return { url: new URL(stream.url).href, headers: { 'User-Agent': UA } };
  }
  return { resolve };
}

module.exports = { createScResolver, soundCloudPage, allowedFetch, pickTranscoding, scriptUrls, clientIdIn };
