import { useRef, useState } from 'react';
import { api, type PlaylistSummary, type Track } from './api';
import { folderBridge, foldersAvailable, importedTrack, type ImportedSong } from './DownloadsSettings';
import { audioAccept, describeSong, storeSong, removeBrowserSong } from './engine/browser-music';
import { PLAYLIST_TRACKS_MAX } from './engine/playlists';
import { saveImportedList } from './HubSettings';
import { localLibrary } from './engine/local-audio';

const collection = (lists: PlaylistSummary[]) => lists.find(l => !l.album && l.name.toLowerCase() === 'my music');

export function LocalMusicImport({ lists, onImported, disabled }: {
  lists: PlaylistSummary[]; onImported: (lists: PlaylistSummary[], id: string) => void; disabled: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const nativeFolders = foldersAvailable();
  const browserFolders = !nativeFolders && !!window.AirwaveNative?.docker && 'webkitdirectory' in document.createElement('input');
  const android = nativeFolders && !window.AirwaveNative?.desktopHub;

  async function load(choice: File[] | 'folder' | 'android') {
    if (busy) return;
    setBusy(true);
    setNote('');
    const previous = new Set(collection(lists)?.items.map(i => i.key));
    const tracks = new Map<string, Track>();
    const addedFiles = new Map<string, string>();
    const remaining = PLAYLIST_TRACKS_MAX - previous.size;
    let skipped = 0, added = 0;
    let problem = '';
    const add = (song: ImportedSong, browser = false) => {
      const t = importedTrack(song);
      // Different local masters with identical titles must never replace a catalogue recording.
      if (browser) t.key = song.url;
      if (tracks.has(t.key) || (!previous.has(t.key) && added >= remaining)) { skipped++; return null; }
      if (!previous.has(t.key)) added++;
      tracks.set(t.key, t);
      return t;
    };
    try {
      if (choice === 'folder') {
        const {folders} = await folderBridge.pick();
        for (const folder of folders) {
          const result = await folderBridge.importFolder(folder);
          for (const song of result.songs) add(song);
          if (!result.songs.length) problem = 'No supported audio files in this folder.';
        }
      } else if (choice === 'android') {
        const result = await folderBridge.pickFiles();
        skipped += result.skipped;
        for (const song of result.songs) add(song);
      } else {
        for (const file of choice) {
          let song;
          try { song = await describeSong(file); } catch { skipped++; continue; }
          if (!song) { skipped++; continue; }
          const track = add(song, true);
          if (!track) continue;
          try {
            await storeSong(song.url, file, song.type);
            if (!previous.has(track.key)) addedFiles.set(track.key, song.url);
          } catch (error) {
            tracks.delete(track.key);
            problem = error instanceof DOMException && error.name === 'QuotaExceededError'
              ? 'Local storage is full. Free some space and try again.'
              : 'Could not save the selected audio. Check file access and site storage.';
            break;
          }
          setNote('Importing ' + tracks.size + ' of ' + choice.length + '…');
        }
      }
      if (!tracks.size) {
        setNote(problem || (skipped ? remaining <= 0 ? 'My Music is full. Remove a song to make space.' : 'Choose supported, non-empty audio files.' : ''));
        return;
      }
      const result = await api.playlistEdit('import_local', { tracks: [...tracks.values()] });
      const list = collection(result.lists);
      if (!list) throw new Error('Could not open My Music.');
      const stored = new Set(list.items.map(i => i.key));
      for (const key of stored) addedFiles.delete(key);
      const accepted = [...tracks.values()].filter(t => stored.has(t.key));
      const count = accepted.filter(t => !previous.has(t.key)).length;
      skipped += tracks.size - accepted.length;
      onImported(result.lists, list.id);
      if (accepted.length && !await saveImportedList()) problem = 'Audio stored locally. Check sync before closing jPlay.';
      for (const t of accepted.slice(0, 2)) if (t.url) void localLibrary.refresh(t.url);
      setNote([count ? 'Added ' + count + (count === 1 ? ' song' : ' songs') + ' to My Music.' : 'Already in My Music.',
        skipped ? 'Skipped ' + skipped + (list.items.length >= PLAYLIST_TRACKS_MAX ? ' (playlist full).' : ' duplicate or unsupported files.') : '', problem].filter(Boolean).join(' '));
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not import the selected music.');
    } finally {
      for (const url of addedFiles.values()) void removeBrowserSong(url).catch(() => {});
      setBusy(false);
    }
  }

  return <div className="music-import">
    <div className="music-import__actions">
      <button className="push" type="button" disabled={disabled || busy}
        onClick={() => android ? void load('android') : picker.current?.click()}>
        {busy ? 'Importing…' : 'Import files'}
      </button>
      {(nativeFolders || browserFolders) && <button className="push" type="button" disabled={disabled || busy}
        onClick={() => nativeFolders ? void load('folder') : folder.current?.click()}>Import folder</button>}
      {browserFolders && <input ref={folder} hidden type="file" multiple aria-label="Local music folder"
        {...{webkitdirectory:''}} onChange={e=>{
          const files=Array.from(e.currentTarget.files??[]);
          e.currentTarget.value='';
          if(files.length)void load(files);
        }}/>}
    </div>
    {!android && <input ref={picker} hidden type="file" accept={audioAccept} multiple aria-label="Local audio files"
      onChange={e => {
        const files = Array.from(e.currentTarget.files ?? []);
        e.currentTarget.value = '';
        if (files.length) void load(files);
      }} />}
    <p className="note" role="status">{note || (nativeFolders ? 'Add local songs to My Music on this device.' :
      'Imported audio stays in this browser. Keep your original files.')}</p>
  </div>;
}
