'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { exportMp3, safeName, writeZip } = require('./zip-archive.cjs');

// Only the main process can resolve a cache identifier or choose the output
// path. The renderer supplies display names and original 1-based positions.
let busy = false;
async function saveAudio({ zip, songs, total, source }, { resolve, choose, ffmpeg }) {
  if (busy) return { error: 'Another audio export is in progress.' };
  if (typeof zip !== 'boolean' || !Number.isInteger(total) || total < 1 || total > 10000 ||
      !Array.isArray(songs) || !songs.length || songs.length > total || (!zip && total !== 1)) {
    return { error: 'Invalid audio export.' };
  }
  busy = true;
  let work;
  try {
    const tracks = Array.from({length: total}, () => ({ label: 'Unavailable' }));
    let ready = 0;
    for (const song of songs) {
      if (!Number.isInteger(song?.n) || song.n < 1 || song.n > total ||
          typeof song.url !== 'string' || song.url.length > 500 || tracks[song.n - 1].seen) {
        return { error: 'Invalid queue entry.' };
      }
      const label = safeName([song.artist, song.title].filter(s => typeof s === 'string' && s).join(' - '));
      const source = resolve(song.url);
      tracks[song.n - 1] = { label, source, seen: true };
      if (source) ready++;
    }
    if (!ready) return { error: 'No songs are ready. Keep them offline first and retry.' };
    const ext = zip ? 'zip' : 'mp3';
    const choice = await choose({
      title: zip ? 'Save now playing queue as ZIP' : 'Save song as MP3',
      defaultPath: zip ? 'jPlay queue.zip' : 'jPlay - ' + tracks[0].label + '.mp3',
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (choice.canceled || !choice.filePath) return { saved: 0, total, cancelled: true };
    const file = choice.filePath;
    if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.' + ext ||
        tracks.some(t => t.source && path.resolve(t.source).toLowerCase() === path.resolve(file).toLowerCase())) {
      return { error: 'Choose a different .' + ext + ' file.' };
    }
    // Stage beside the target so a failed conversion or full drive leaves
    // an existing file untouched. Only the finished result gets renamed.
    work = await fs.promises.mkdtemp(path.join(path.dirname(file), '.jplay-'));
    const output = path.join(work, 'result.' + ext);
    let saved = 1;
    if (zip) {
      const stream = fs.createWriteStream(output, { flags: 'wx' });
      const closed = new Promise(done => stream.once('close', done));
      try {
        const result = await writeZip(stream, tracks, (track, add, signal) =>
          track.source ? exportMp3(track.source, work, add, { ffmpeg, signal }) : undefined);
        saved = result.written;
      } finally {
        if (!stream.writableFinished) stream.destroy();
        await closed;
      }
    } else {
      await exportMp3(tracks[0].source, work, mp3 => fs.promises.copyFile(mp3, output, fs.constants.COPYFILE_EXCL),
        { ffmpeg, downbeat: source === 'downbeat' });
    }
    if (!saved || !(await fs.promises.stat(output)).size) return { error: 'No songs could be exported.' };
    await fs.promises.rename(output, file);
    return { saved, total, name: path.basename(file) };
  } catch {
    return { error: 'Could not save the audio. Check the destination and free space, then try again.' };
  } finally {
    if (work) await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    busy = false;
  }
}
module.exports = { saveAudio };
