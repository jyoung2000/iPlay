// @vitest-environment happy-dom
// FOLDER-IMPORT-001: pure logic of the Settings Downloads section — folder-to-playlist mapping,
// and the honest fallbacks when the Electron folders bridge is absent (browser, Android WebView).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  DownloadsSettings,
  folderPlaylist,
  folderPlaylistName,
  foldersAvailable,
  importedTrack,
  type ImportedSong,
} from './DownloadsSettings';
import type { Downloads } from './Downloads';

const song = (over: Partial<ImportedSong> = {}): ImportedSong => ({
  url: 'imported:C:\\Music\\Road Trip\\Daft Punk - One More Time.mp3',
  path: 'C:\\Music\\Road Trip\\Daft Punk - One More Time.mp3',
  name: 'Daft Punk - One More Time.mp3',
  title: 'One More Time',
  artist: 'Daft Punk',
  bytes: 4,
  ...over,
});

/** A quiet downloads hook for the hosted DownloadsView: nothing on, nothing running. */
const noDownloads = {
  on: false, jobs: [], refresh: () => {}, format: 'original', setFormat: () => {},
  start: async () => null, downloadTrack: async () => false, trackState: () => 'idle', activeCount: 0,
} as unknown as Downloads;

type NativeWindow = { AirwaveNative?: unknown; __awFolders?: (id: number, json: string) => void };
const win = window as unknown as NativeWindow;

afterEach(() => {
  cleanup();
  delete win.AirwaveNative;
});

describe('folder-to-playlist mapping', () => {
  it('names the playlist after the folder, on either slash style', () => {
    expect(folderPlaylistName('C:\\Music\\Road Trip')).toBe('Road Trip');
    expect(folderPlaylistName('C:\\Music\\Road Trip\\')).toBe('Road Trip');
    expect(folderPlaylistName('/home/u/Jazz')).toBe('Jazz');
    expect(folderPlaylistName('/home/u/Jazz/')).toBe('Jazz');
  });

  it('maps one folder of files to one playlist of imported tracks', () => {
    const songs = [song(), song({ url: 'imported:C:\\Music\\Road Trip\\02 - Africa.opus', path: 'C:\\Music\\Road Trip\\02 - Africa.opus', name: '02 - Africa.opus', title: 'Africa', artist: '' })];
    const { name, tracks } = folderPlaylist('C:\\Music\\Road Trip', songs);
    expect(name).toBe('Road Trip');
    expect(tracks).toHaveLength(2);
    expect(tracks.every((t) => String(t.provider) === 'imported')).toBe(true);
    // The opaque imported link rides in track.url — it is what the deck will ask the shell for.
    expect(tracks[0]!.url).toBe(songs[0]!.url);
    expect(tracks[0]!.title).toBe('One More Time');
    expect(tracks[0]!.artists).toEqual(['Daft Punk']);
    // Every track gets the engine's usual identity so playlists and the queue can hold it.
    expect(tracks[0]!.key).toBeTruthy();
    expect(tracks[0]!.id).toContain('imported:');
    // A file with no artist in its name claims none, honestly.
    expect(tracks[1]!.artists).toEqual([]);
    expect(tracks[1]!.duration).toBeNull();
  });

  it('falls back to the file name when nothing better was derived', () => {
    const t = importedTrack(song({ title: '', artist: '' }));
    expect(t.title).toBe('Daft Punk - One More Time.mp3');
  });
});

describe('bridge-absent fallback', () => {
  it('reports no folders bridge in a plain browser and says the section needs the Windows app', () => {
    expect(foldersAvailable()).toBe(false);
    render(<DownloadsSettings downloads={noDownloads} />);
    expect(screen.getByText(/needs the jPlay app for Windows or Android/i)).toBeTruthy();
    expect(screen.queryByText(/Import music folders/)).toBeNull();
  });

  it('an older app (downloads bridge, no folders bridge) says to update it', () => {
    win.AirwaveNative = { downloads: () => {} };
    expect(foldersAvailable()).toBe(false);
    render(<DownloadsSettings downloads={{ ...noDownloads, on: true } as unknown as Downloads} />);
    expect(screen.getByText(/needs a newer version of jPlay/i)).toBeTruthy();
    expect(screen.queryByText(/Import music folders/)).toBeNull();
  });

  it('with the folders bridge present it offers the import button and reads the folder list', async () => {
    win.AirwaveNative = {
      downloads: () => {},
      folders: (id: number, json: string) => {
        const req = JSON.parse(json) as { op: string };
        const out = req.op === 'list' ? { folders: [{ folder: 'C:\\Music\\Road Trip', name: 'Road Trip', present: true }] } : {};
        setTimeout(() => win.__awFolders?.(id, JSON.stringify(out)), 0);
      },
    };
    expect(foldersAvailable()).toBe(true);
    render(<DownloadsSettings downloads={noDownloads} />);
    expect(screen.getByRole('button', { name: /Import music folders/ })).toBeTruthy();
    expect(await screen.findByText('Road Trip')).toBeTruthy();
    expect(screen.getByText('C:\\Music\\Road Trip')).toBeTruthy();
  });

  // FOLDER-IMPORT-ANDROID-001: the Android app's picker gives a content:// tree; the shell names the
  // folder, the list shows where it is, and the page never opens an engine of its own to register songs.
  it('imports an Android folder as a playlist named by the phone', async () => {
    const tree = 'content://com.android.externalstorage.documents/tree/primary%3AMusic%2FRap';
    const doc = `${tree}/document/primary%3AMusic%2FRap%2FKen%20Carson%20-%20Yale.mp3`;
    let imported = false;
    const seen: string[] = [];
    win.AirwaveNative = {
      downloads: () => {},
      folders: (id: number, json: string) => {
        const req = JSON.parse(json) as { op: string; folder?: string };
        seen.push(req.op);
        const folder = { folder: tree, name: 'Rap', label: 'Phone storage › Music › Rap', present: true };
        const out = req.op === 'list' ? { folders: imported ? [folder] : [], register: false }
          : req.op === 'pick' ? { folders: [tree] }
          : req.op === 'import' ? (imported = true, { folder: tree, name: 'Rap', register: false, songs: [{ url: `imported:${doc}`, path: doc, name: 'Ken Carson - Yale.mp3', title: 'Yale', artist: 'Ken Carson', bytes: 9 }] })
          : { error: 'unexpected' };
        setTimeout(() => win.__awFolders?.(id, JSON.stringify(out)), 0);
      },
    };
    const created: { name?: string; tracks?: unknown[] }[] = [];
    const apiMod = await import('./api');
    const spy = vi.spyOn(apiMod.api, 'playlistEdit').mockImplementation(async (_a, opts) => { created.push(opts as never); return {} as never; });
    const runtime = await import('./engine/runtime');
    const local = vi.spyOn(runtime, 'startLocal');
    render(<DownloadsSettings downloads={noDownloads} />);
    await screen.findByText('No folders imported yet.');
    fireEvent.click(screen.getByRole('button', { name: /Import music folders/ }));
    expect(await screen.findByText(/Imported “Rap”: 1 song as a saved playlist/)).toBeTruthy();
    expect(created[0]?.name).toBe('Rap');
    expect((created[0]?.tracks?.[0] as { url?: string })?.url).toBe(`imported:${doc}`);
    expect(await screen.findByText('Phone storage › Music › Rap')).toBeTruthy();
    expect(local).not.toHaveBeenCalled();
    expect(seen).not.toContain('rescan');
    spy.mockRestore(); local.mockRestore();
  });
});
