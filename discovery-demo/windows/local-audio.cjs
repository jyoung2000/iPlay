'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const AUDIO_MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm', mka: 'audio/x-matroska' };

function* copies(url, downloads, imports) {
  if (url.startsWith('imported:')) {
    const file = imports.importedFile(url);
    if (file) yield { file };
    return;
  }
  yield* downloads.playbackFiles(url);
  if (/^https:\/\/(?:(?:www|music)\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url)) {
    for (const host of ['music.youtube.com', 'www.youtube.com', 'youtube.com']) {
      const alias = 'https://' + host + '/watch?v=' + url.slice(-11);
      if (alias !== url) yield* downloads.playbackFiles(alias);
    }
  }
}

// Open the file in the same turn as its selection. The stream owns the descriptor,
// so eviction or replacement during a rapid skip cannot redirect an outstanding read.
// Never derive response length from a path checked before opening that descriptor.
function localAudioResponse(req, url, downloads, imports) {
  if (req.signal?.aborted) return new Response(null, { status: 499 });
  for (const { file, bytes } of copies(url, downloads, imports)) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const stat = fs.fstatSync(fd);
      const size = stat.size;
      if (!stat.isFile() || !size || (bytes !== undefined && size !== bytes)) continue;
      const type = AUDIO_MIME[path.extname(file).slice(1).toLowerCase()];
      if (!type) continue;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
      let start = 0, end = size - 1;
      if (range) {
        if (!range[1]) {
          const suffix = Number(range[2]);
          start = Number.isSafeInteger(suffix) ? Math.max(0, size - suffix) : size;
        } else {
          start = Number(range[1]);
          if (range[2]) end = Math.min(Number(range[2]), end);
        }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
          return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
        }
      }
      let body = null;
      if (req.method !== 'HEAD') {
        const stream = fs.createReadStream(file, { fd, start, end, signal: req.signal });
        fd = undefined; // autoClose on EOF, cancellation or read error
        body = Readable.toWeb(stream, { strategy: { highWaterMark: 256 * 1024, size: chunk => chunk.byteLength } });
      }
      return new Response(body, {
        status: range ? 206 : 200,
        headers: {
          'content-type': type,
          'accept-ranges': 'bytes',
          'content-length': String(end - start + 1),
          ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
        },
      });
    } catch {
      // A removed or locked file need not block another copy of this recording.
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return new Response(null, { status: 404 });
}

module.exports = { localAudioResponse };
