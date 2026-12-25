'use strict';

const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const run = require('node:util').promisify(execFile);

const MIN_BYTES = 1024 * 1024;
const MAX_BYTES = 96 * MIN_BYTES;
const targets = { balanced: 160000, compact: 128000 };
const tags = ['title', 'artist', 'album', 'album_artist', 'genre', 'date', 'track'];
// A staged file is untrusted. Disallow playlists and nested protocols even
// when their file names claim to be music.
const localInput = ['-protocol_whitelist', 'file', '-format_whitelist',
  'aac,flac,wav,mov,mp3,matroska,ogg', '-threads', '1'];

async function inspect(file, signal) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', ...localInput, '-show_entries',
    'format=format_name,duration:format_tags=' + tags.join(',') +
      ':stream=codec_type,codec_name,channels,sample_rate,bit_rate:stream_disposition=attached_pic',
    '-of', 'json', file,
  ], { signal, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 65536, windowsHide: true });
  const { streams, format } = JSON.parse(stdout);
  const audio = streams.filter(s => s.codec_type === 'audio');
  const covers = streams.filter(s => s.codec_type === 'video' && s.disposition?.attached_pic);
  const duration = Number(format?.duration);
  if (audio.length !== 1 || audio.length + covers.length !== streams.length ||
      ![1, 2].includes(audio[0].channels) || !(duration > 0 && duration <= 1800)) return null;
  const metadata = Object.fromEntries(Object.entries(format.tags || {}).map(([k,v]) => [k.toLowerCase(),v]));
  return { audio: audio[0], covers: covers.length, duration, metadata, container:format.format_name };
}

async function sampleDigest(file,signal) {
  const result=await run('ffmpeg', [
    '-nostdin','-v','error','-xerror',...localInput,'-i',file,'-map','0:a:0',
    '-c:a','pcm_s32le','-f','hash','-hash','sha256','pipe:1'
  ],{signal,timeout:30000,killSignal:'SIGKILL',maxBuffer:1024,windowsHide:true});
  if(!/^SHA256=[0-9a-f]{64}$/.test(result.stdout.trim()))throw Error('Invalid sample digest');
  return result.stdout.trim();
}

async function compact(source, size, signal, mode) {
  const input = await inspect(source, signal);
  if (!input) return null;
  const { audio, duration, covers } = input;
  const lossless = /^(flac|alac|pcm_|wavpack|ape)/.test(audio.codec_name);
  // Artwork can dwarf a short song. Don't infer the audio bitrate from the
  // total size when it includes a cover and the codec rate is unknown.
  const rate = Number(audio.bit_rate) || (covers ? 0 : 8 * size / duration);
  const exact = mode === 'lossless';
  const target = targets[mode];
  if (exact && !/^pcm_s(?:16|24)(?:be|le)$/.test(audio.codec_name)) return null;
  if (!exact && !lossless && rate < (mode==='compact' ? 192000 : 224000)) return null;
  const budget = Math.floor(size * 0.8);
  if (!exact && duration * target / 8 >= budget) return null;

  const output = path.join(path.dirname(source), randomUUID() + '.m4a');
  let keep = false;
  try {
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-n', '-filter_threads', '1', ...localInput, '-i', source,
      '-map', '0:a:0', '-map', '0:v?', '-map_metadata', '0', '-c:v', 'copy',
      ...(exact ? ['-c:a','alac'] : ['-c:a','aac','-b:a',String(target)]), '-movflags','+faststart', '-threads:a', '1', '-fs', String(budget), output,
    ], { signal, timeout: 60000, killSignal: 'SIGKILL', maxBuffer: 65536, windowsHide: true });
    const bytes = (await fs.stat(output)).size;
    if (bytes <= 0 || bytes > budget) return null;
    // Hitting -fs can still return a successful exit with a truncated file.
    const check = await inspect(output, signal);
    if (!check || check.audio.codec_name !== (exact?'alac':'aac') || check.audio.channels !== audio.channels ||
        check.covers !== covers || Math.abs(check.duration - duration) > 0.15 ||
        tags.some(k => input.metadata[k] && input.metadata[k] !== check.metadata[k])) return null;
    if (exact && (audio.sample_rate!==check.audio.sample_rate ||
        await sampleDigest(source,signal) !== await sampleDigest(output,signal))) return null;
    keep = true;
    return output;
  } finally {
    if (!keep) await fs.rm(output, { force: true }).catch(() => {});
  }
}

/** One shared Docker encoder. Busy servers keep the original rather than
 * holding download slots while a long transcode finishes. No permanent files
 * enter this function. The downloader owns the returned staging file. */
function createCacheCompressor(preference = ()=>'balanced') {
  let active = false;
  return async function compressCache(source, { signal } = {}) {
    const mode=preference();
    if (active || signal?.aborted || (!Object.hasOwn(targets,mode) && mode!=='lossless')) return null;
    active = true;
    try {
      const stat = await fs.lstat(source);
      if (!stat.isFile() || stat.size < MIN_BYTES || stat.size > MAX_BYTES) return null;
      return await compact(source, stat.size, signal, mode);
    } catch {
      // Invalid media, interrupted conversion, unavailable codecs or no space.
      return null;
    } finally { active = false; }
  };
}

module.exports = { createCacheCompressor, inspect };
