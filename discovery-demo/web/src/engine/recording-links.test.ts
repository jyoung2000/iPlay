import { describe, expect, it } from 'vitest';
import type { Track } from '../api';
import { recordingLinks } from './recording-links';

const track: Track = {
  id: 'dz:1', key: 'private', platform_id: '1', provider: 'deezer',
  title: '#FreePretti', artist: 'prettifun',
};

describe('external recording links', () => {
  it('points the exact recording to the listener-supplied watch page on both services', () => {
    expect(recordingLinks(track)).toEqual({
      youtube: 'https://www.youtube.com/watch?v=dH7sgGK9gdM',
      music: 'https://music.youtube.com/watch?v=dH7sgGK9gdM', direct: true,
    });
    expect(recordingLinks({...track, artist: '', artists: [' Prettifun '], title: ' #freepretti '})).toEqual(recordingLinks(track));
  });

  it('excludes other artists, alternate versions and lookalike titles', () => {
    for (const edit of [
      {artist:'Another'}, {artists:['prettifun','Guest']}, {title:'FreePretti'},
      {title:'#FreePretti (Remix)'}, {version:'Remix'}, {versions:['live']},
    ]) expect(recordingLinks({...track, ...edit}).direct).toBe(false);
  });

  it('prefers exact service metadata, drops private parameters and emits plain watch pages', () => {
    for (const url of ['https://music.youtube.com/watch?list=secret&v=abcdefghijk&t=25',
      'https://www.youtube.com/watch?v=abcdefghijk#secret','https://youtu.be/abcdefghijk?si=secret']) {
      expect(recordingLinks({...track,url})).toEqual({
        youtube:'https://www.youtube.com/watch?v=abcdefghijk',
        music:'https://music.youtube.com/watch?v=abcdefghijk',direct:true,
      });
    }
    const also_on:Track['also_on'] = [{provider:'youtube',id:'alt',url:'https://www.youtube.com/watch?v=abcdefghijk'}];
    expect(recordingLinks({...track,also_on}).music).toBe('https://music.youtube.com/watch?v=abcdefghijk');
    expect(recordingLinks({...track,provider:'ytmusic',platform_id:'abcdefghijk'}).youtube).toBe('https://www.youtube.com/watch?v=abcdefghijk');
  });

  it('uses encoded searches and never forwards unsafe or ambiguous metadata', () => {
    for (const url of ['javascript:secret','https://youtube.com.example.org/watch?v=abcdefghijk',
      'https://secret@youtube.com/watch?v=abcdefghijk','http://youtube.com/watch?v=abcdefghijk',
      'https://youtube.com/watch?v=abcdefghijk&v=other','https://youtube.com/watch?v=short',
      'https://youtube.com/playlist?v=abcdefghijk','https://youtube.com:1234/watch?v=abcdefghijk']) {
      const result = recordingLinks({...track,url,artist:'A & B',title:'#Hello + hey?'});
      expect(result).toEqual({
        youtube:'https://www.youtube.com/results?search_query=A+%26+B+%23Hello+%2B+hey%3F',
        music:'https://music.youtube.com/search?q=A+%26+B+%23Hello+%2B+hey%3F',direct:false,
      });
    }
  });
});
