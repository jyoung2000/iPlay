// NEXT-FAV-CUSTOM-001 (owner, 2026-11-19): Find my next favorite with chosen genres and subgenres, artists (their own
// songs, features, frequent collaborators, similar artists), a song count up to 100, Familiar/Adventurous, and
// Older/Newer, keeping the listener's taste in mind.
import { describe, expect, it } from 'vitest';
import {
  customOutcome, notTheRealSong, CUSTOM_MAX_SONGS, eraFit, genreAsks, matchesGenres, normaliseCriteria, pickCustom, runCustomDiscovery, songIdOf,
  type CandidateTrack, type CustomCandidate, type CustomPorts,
} from './custom-discovery';

const tag = (name: string) => ({ name, label: name, source: 'test', scope: 'album', confidence: 0.9, inferred: false });
const tr = (title: string, artist: string, o: { tags?: string[]; year?: number; key?: string; artists?: string[] } = {}) => ({
  id: o.key ?? `dz:${title}`, key: o.key ?? `dz:${title}`, provider: 'deezer', platform_id: title, title,
  artists: o.artists ?? [artist], artist,
  tags: (o.tags ?? []).map(tag), ...(o.year ? { release: { date: `${o.year}-01-01`, precision: 'day', kind: 'release', source: 't' } } : {}),
});

describe('criteria', () => {
  it('clamps everything and keeps at most 100 songs, one entry per genre and per artist', () => {
    const c = normaliseCriteria({ genres: ['sub:trap', 'sub:trap', 'nonsense', 'family:rock'], artists: [{ name: 'Ken Carson', own: true }, { name: 'ken carson' }, { name: '' }], count: 500, adventurous: 3, era: -9 });
    expect(c.genres).toEqual(['sub:trap', 'family:rock']);
    expect(c.artists.map((a) => a.name)).toEqual(['Ken Carson']);
    expect(c.artists[0]).toMatchObject({ own: true, features: true, collaborators: false, similar: false });
    expect(c.count).toBe(CUSTOM_MAX_SONGS);
    expect(c.adventurous).toBe(1);
    expect(c.era).toBe(-1);
  });
  it('an artist with every source switched off keeps their own songs', () => {
    const c = normaliseCriteria({ artists: [{ name: 'A', own: false, features: false, collaborators: false, similar: false }] });
    expect(c.artists[0]!.own).toBe(true);
  });
});

describe('genres', () => {
  it('a subgenre asks for its reference artists and its own name; a family asks across its subgenres', () => {
    const sub = genreAsks(['sub:trap']);
    expect(sub.some((a) => a.kind === 'artist')).toBe(true);
    expect(sub.some((a) => a.kind === 'words' && /trap/i.test(a.term))).toBe(true);
    expect(sub.every((a) => a.genre === 'sub:trap')).toBe(true);
    const fam = genreAsks(['family:hip-hop']);
    expect(new Set(fam.map((a) => a.term)).size).toBe(fam.length);
    expect(fam.length).toBeGreaterThan(3);
  });
  it('a song matches a family through any of its genres, and a subgenre exactly; songs with no genre prove nothing', () => {
    expect(matchesGenres(tr('a', 'x', { tags: ['trap'] }), ['family:hip-hop'])).toBe('tag');
    expect(matchesGenres(tr('a', 'x', { tags: ['trap'] }), ['sub:trap'])).toBe('tag');
    expect(matchesGenres(tr('a', 'x', { tags: ['country'] }), ['sub:trap'])).toBe(null);
    expect(matchesGenres(tr('a', 'x'), ['sub:trap'])).toBe(null);
    // found by asking for that genre (its reference artist) and nothing says otherwise: it counts
    expect(matchesGenres(tr('a', 'x'), ['sub:trap'], 'sub:trap')).toBe('asked');
    expect(matchesGenres(tr('a', 'x', { tags: ['rap'] }), ['sub:trap'], 'sub:trap')).toBe('asked');
    expect(matchesGenres(tr('a', 'x', { tags: ['country'] }), ['sub:trap'], 'sub:trap')).toBe(null);
    expect(matchesGenres(tr('a', 'x', { tags: ['country'] }), [])).toBe('any');
  });
});

describe('older or newer', () => {
  it('newer prefers recent releases, older prefers old ones, any era is neutral and unknown is unknown', () => {
    expect(eraFit(2025, 1, 2026)!).toBeGreaterThan(0.9);
    expect(eraFit(1975, 1, 2026)!).toBeLessThan(0.3);
    expect(eraFit(1975, -1, 2026)!).toBeGreaterThan(0.7);
    expect(eraFit(2025, 0, 2026)).toBe(0.5);
    // CUSTOM-UNKNOWN-001: no date is not half-way between older and newer; the caller drops the term.
    expect(eraFit(null, 1, 2026)).toBeNull();
  });
});

describe('picking', () => {
  const cand = (t: ReturnType<typeof tr>, source: CustomCandidate['source'] = 'own', genre?: string): CustomCandidate => ({ track: t, source, from: t.artist, genre });
  it('never repeats a song, skips what is already queued, and spreads across artists', () => {
    const pool = [
      cand(tr('One', 'A')), cand(tr('One (Remix)', 'A', { key: 'yt:1' })), cand(tr('Two', 'A')), cand(tr('Three', 'A')),
      cand(tr('Four', 'B')), cand(tr('Five', 'B')), cand(tr('Queued', 'C')),
    ];
    const got = pickCustom(pool, normaliseCriteria({ count: 4 }), { exclude: new Set(['dz:Queued']), known: new Set(), taste: null, year: 2026 });
    const titles = got.map((g) => g.track.title);
    expect(titles).toHaveLength(4);
    expect(titles).not.toContain('Queued');
    expect(titles.filter((t) => t.startsWith('One'))).toHaveLength(1);
    expect(titles.filter((t) => ['Four', 'Five'].includes(t)).length).toBeGreaterThanOrEqual(1);
  });
  it('familiar favours artists the listener knows; adventurous favours new names', () => {
    const pool = [cand(tr('Known song', 'Known')), cand(tr('New song', 'Stranger'))];
    const known = new Set(['known']);
    const fam = pickCustom(pool, normaliseCriteria({ count: 1, adventurous: 0 }), { exclude: new Set(), known, taste: null, year: 2026 });
    const adv = pickCustom(pool, normaliseCriteria({ count: 1, adventurous: 1 }), { exclude: new Set(), known, taste: null, year: 2026 });
    expect(fam[0]!.track.title).toBe('Known song');
    expect(adv[0]!.track.title).toBe('New song');
  });
  it('newer music first when asked', () => {
    const pool = [cand(tr('Old', 'A', { year: 1980 })), cand(tr('New', 'B', { year: 2025 }))];
    expect(pickCustom(pool, normaliseCriteria({ count: 1, era: 1 }), { exclude: new Set(), known: new Set(), taste: null, year: 2026 })[0]!.track.title).toBe('New');
    expect(pickCustom(pool, normaliseCriteria({ count: 1, era: -1 }), { exclude: new Set(), known: new Set(), taste: null, year: 2026 })[0]!.track.title).toBe('Old');
  });
  it('with genres chosen, a song outside them is never added, whatever its source', () => {
    const pool = [cand(tr('Country', 'A', { tags: ['country'] })), cand(tr('Trap', 'A', { tags: ['trap'] }))];
    const got = pickCustom(pool, normaliseCriteria({ count: 5, genres: ['family:hip-hop'] }), { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    expect(got.map((g) => g.track.title)).toEqual(['Trap']);
  });
});

describe('checkbox-aware unofficial uploads', () => {
  const unavailable: CustomPorts = {
    openArtist: async () => { throw new Error('catalogue unavailable'); },
    artistTop: async () => [], search: async () => [], enrichGenres: async () => {},
  };
  const opts = { exclude: new Set<string>(), known: new Set<string>(), taste: null, year: 2026 };
  const upload = (title = 'Lost Song (Remix)', tags: string[] = []) => ({
    ...tr(title, 'Fan Archive', { key: `yt:${title}`, tags }), unofficial: true,
  });

  it('only explicitly enabled, validated uploads bypass the original-song guard', () => {
    const verified = upload();
    const pool: CustomCandidate[] = [
      { track: verified, source: 'unofficial', from: 'Ken Carson' },
      { track: upload('Lost Leak'), source: 'unofficial', from: 'Ken Carson' },
      { track: tr('Unmarked (Remix)', 'Ken Carson'), source: 'own', from: 'Ken Carson' },
    ];
    const crit = normaliseCriteria({ count: 5 });
    expect(pickCustom(pool, crit, opts)).toEqual([]);
    expect(pickCustom(pool, crit, { ...opts, includeUnofficial: false })).toEqual([]);
    const picked = pickCustom(pool, crit, { ...opts, includeUnofficial: true });
    expect(picked.map((p) => p.track.title)).toEqual(['Lost Song (Remix)', 'Lost Leak']);
    expect(picked[0]!.track).toBe(verified);
    expect(picked[0]!.reason).toBe('YouTube upload related to Ken Carson.');
    expect(pickCustom(pool, crit, { ...opts, includeUnofficial: true, exclude: new Set(pool.map((p) => p.track.key)) })).toEqual([]);
  });

  it('keeps distinct uploads by one channel rather than collapsing artist-prefixed titles', () => {
    const rows = [upload('Lil Uzi Vert - First (Remix)'), upload('Lil Uzi Vert - Second (Remix)')];
    const pool: CustomCandidate[] = rows.map((track) => ({ track, source: 'unofficial', from: 'Lil Uzi Vert' }));
    const crit = normaliseCriteria({ count: 5 });
    const picked = pickCustom([...pool, pool[0]!], crit, { ...opts, includeUnofficial: true });
    expect(picked.map((p) => p.track.key)).toEqual(rows.map((r) => r.key));
    const excluded = pickCustom(pool, crit, { ...opts, includeUnofficial: true, excludeSongs: new Set([songIdOf(rows[0]!)]) });
    expect(excluded.map((p) => p.track.key)).toEqual([rows[1]!.key]);
  });

  it('finds uploads without a catalogue page, without replacing the uploader with an artist credit', async () => {
    const asked: string[] = [];
    const verified = upload();
    const ports: CustomPorts = { ...unavailable, unofficial: async (name) => {
      asked.push(name);
      return [verified, tr('Unvalidated (Remix)', name)];
    } };
    const crit = normaliseCriteria({ artists: [{ name: 'Ken Carson' }], count: 1 });
    for (const option of [opts, { ...opts, includeUnofficial: false }]) {
      expect((await runCustomDiscovery(crit, ports, option)).picked).toEqual([]);
    }
    expect(asked).toEqual([]);
    const result = await runCustomDiscovery(crit, ports, { ...opts, includeUnofficial: true });
    expect(asked).toEqual(['Ken Carson']);
    expect(result.candidates).toBe(1);
    expect(result.picked).toHaveLength(1);
    expect(result.picked[0]).toMatchObject({ source: 'unofficial', from: 'Ken Carson', reason: 'YouTube upload related to Ken Carson.' });
    expect(result.picked[0]!.track).toBe(verified);
    expect(verified.artists).toEqual(['Fan Archive']);
    expect(verified.tags).toEqual([]);
    expect(result.queued).toEqual([]);
    expect(result.missed).toEqual([]);
  });

  it('requires real genre evidence for uploads, never the searched reference artist genre', async () => {
    const matching = upload('Trap Remix', ['trap']);
    const wrong = upload('Country Remix', ['country']);
    const unknown = upload('Mystery Remix');
    const crit = normaliseCriteria({ genres: ['sub:trap'], count: 20 });
    const pool: CustomCandidate[] = [matching, wrong, unknown].map((track) => ({
      track, source: 'unofficial', from: 'Reference Artist', genre: 'sub:trap',
    }));
    expect(pickCustom(pool, crit, { ...opts, includeUnofficial: true }).map((p) => p.track)).toEqual([matching]);
    const asked: string[] = [];
    const enriched: CandidateTrack[] = [];
    const result = await runCustomDiscovery(crit, {
      ...unavailable,
      search: async () => { throw new Error('catalogue unavailable'); },
      unofficial: async (name) => { asked.push(name); return [matching, wrong, unknown]; },
      enrichGenres: async (rows) => { enriched.push(...rows); },
    }, { ...opts, includeUnofficial: true });
    expect(asked).toEqual(genreAsks(crit.genres).filter((a) => a.kind === 'artist').map((a) => a.term));
    expect(asked.length).toBeGreaterThan(0);
    expect(result.picked.map((p) => p.track)).toEqual([matching]);
    expect(enriched).toContain(unknown);
    expect(unknown.tags).toEqual([]);
    expect(result.picked[0]!.reason).toContain('YouTube upload related to');
    // Artist + genre remains an intersection, not an excuse to widen to unrelated reference artists.
    asked.length = 0;
    const selected = await runCustomDiscovery(normaliseCriteria({ artists: [{ name: 'Ken Carson' }], genres: ['sub:trap'], count: 1 }), {
      ...unavailable, unofficial: async (name) => { asked.push(name); return [wrong, unknown, matching]; },
    }, { ...opts, includeUnofficial: true });
    expect(asked).toEqual(['Ken Carson']);
    expect(selected.picked.map((p) => p.track)).toEqual([matching]);
  });
  it('bounds requests and rows across references and their related artists, preserving the requested count', async () => {
    const crit = normaliseCriteria({ genres: ['sub:trap'], count: 3 });
    const asked: string[] = [];
    const ports: CustomPorts = {
      ...unavailable,
      unofficial: async (name) => {
        asked.push(name);
        return Array.from({ length: 30 }, (_, i) => upload(`${name} Lost ${i} (Remix)`, ['trap']));
      },
      related: async (name) => [
        { name }, // already searched as a reference: must not spend the budget twice
        ...Array.from({ length: 20 }, (_, i) => ({ name: `${name} Related ${i}` })),
      ],
    };
    const off = await runCustomDiscovery(crit, ports, opts);
    expect(asked).toEqual([]);
    expect(off.picked).toEqual([]);
    const result = await runCustomDiscovery(crit, ports, { ...opts, includeUnofficial: true });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(12);
    expect(new Set(asked).size).toBe(asked.length);
    expect(result.candidates).toBe(asked.length * 12);
    expect(result.picked).toHaveLength(3);
    expect(result.picked.every((p) => p.source === 'unofficial')).toBe(true);
  });

  it('prioritises selected artists, reuses the bounded port for their circles, and never invents a collaborator credit', async () => {
    const asked: string[] = [];
    const artists = Array.from({ length: 12 }, (_, i) => ({ name: `Chosen ${i}`, collaborators: true, similar: true }));
    const crit = normaliseCriteria({ artists, count: 100 });
    const ports: CustomPorts = {
      ...unavailable,
      openArtist: async ({ name }) => ({
        name, songs: [tr(`${name} original`, name, { artists: [name, 'Collaborator'] })], features: [],
        similar: [{ id: 'dz:9', provider: 'deezer', name: 'Similar', picture: null, detail: null, url: '', from: ['deezer'] }],
      }),
      unofficial: async (name) => { asked.push(name); return [upload(`${name} Remix`)]; },
    };
    const result = await runCustomDiscovery(crit, ports, { ...opts, includeUnofficial: true });
    expect(asked).toEqual(artists.map((a) => a.name));
    expect(result.picked.filter((p) => p.source === 'unofficial')).toHaveLength(12);
    asked.length = 0;
    const circle = await runCustomDiscovery(normaliseCriteria({ artists: [artists[0]], count: 10 }), ports, { ...opts, includeUnofficial: true });
    expect(asked).toEqual(['Chosen 0', 'Collaborator', 'Similar']);
    expect(circle.picked.find((p) => p.from === 'Collaborator' && p.source === 'unofficial')!.reason).toBe('YouTube upload related to Collaborator.');
    expect(circle.picked.filter((p) => p.source === 'unofficial').every((p) => p.track.artists?.[0] === 'Fan Archive')).toBe(true);
  });

  it('keeps official songs when the optional port fails or is absent, and excludes queued uploads by song identity', async () => {
    const official = tr('Official', 'Ken Carson');
    const verified = upload();
    const crit = normaliseCriteria({ artists: [{ name: 'Ken Carson' }], count: 5 });
    const ports: CustomPorts = {
      ...unavailable,
      openArtist: async () => ({ name: 'Ken Carson', songs: [official], features: [] }),
    };
    for (const provider of [undefined, async () => { throw new Error('offline'); }]) {
      const result = await runCustomDiscovery(crit, { ...ports, unofficial: provider }, { ...opts, includeUnofficial: true });
      expect(result.picked.map((p) => p.track)).toEqual([official]);
    }
    const result = await runCustomDiscovery(crit, { ...unavailable, unofficial: async () => [verified] }, {
      ...opts, includeUnofficial: true, excludeSongs: new Set([songIdOf(verified)]),
    });
    expect(result.picked).toEqual([]);
    expect(result.queued).toEqual(['Ken Carson']);
  });
});

describe('a whole run', () => {
  const ports = (log: string[]): CustomPorts => ({
    openArtist: async (t) => {
      log.push(`open ${t.name}`);
      return {
        name: 'Ken Carson',
        songs: [tr('Own 1', 'Ken Carson', { tags: ['trap'] }), tr('Own 2', 'Ken Carson', { tags: ['trap'], artists: ['Ken Carson', 'Destroy Lonely'] }), tr('Own 3', 'Ken Carson', { tags: ['trap'], artists: ['Ken Carson', 'Destroy Lonely'] })],
        features: [tr('Feat 1', 'Someone', { tags: ['trap'], artists: ['Someone', 'Ken Carson'] })],
        similar: [{ id: 'dz:9', provider: 'deezer', name: 'Yeat', picture: null, detail: null, url: '', from: ['deezer'] }],
      };
    },
    artistTop: async (name) => { log.push(`top ${name}`); return [tr(`${name} hit`, name, { tags: ['trap'] }), tr(`${name} deep cut`, name, { tags: ['trap'] })]; },
    // GENRE-WORD-001: a real search answers with real music, not a song named after the term. The
    // echo case ("Trap" by "Trap Nation") has its own test below.
    search: async (term) => { log.push(`search ${term}`); return [tr('Shoota', 'Playboi Carti', { tags: ['trap'] })]; },
    enrichGenres: async () => { log.push('enrich'); },
  });
  it('reads only the sources asked for, then picks from them', async () => {
    const log: string[] = [];
    const res = await runCustomDiscovery(normaliseCriteria({ artists: [{ name: 'Ken Carson', own: true, features: false, collaborators: true, similar: true }], count: 10 }), ports(log), { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    expect(log).toContain('open Ken Carson');
    expect(log).toContain('top Destroy Lonely');
    expect(log).toContain('top Yeat');
    expect(log.some((l) => l.startsWith('search'))).toBe(false);
    const titles = res.picked.map((p) => p.track.title);
    expect(titles).not.toContain('Feat 1');
    expect(titles).toEqual(expect.arrayContaining(['Own 1', 'Destroy Lonely hit', 'Yeat hit']));
    expect(res.picked.find((p) => p.track.title === 'Destroy Lonely hit')!.reason).toMatch(/collaborat.*Ken Carson/i);
    expect(res.picked.find((p) => p.track.title === 'Yeat hit')!.reason).toMatch(/similar to Ken Carson/i);
  });
  it('genres alone search every platform for them', async () => {
    const log: string[] = [];
    const res = await runCustomDiscovery(normaliseCriteria({ genres: ['sub:trap'], count: 3 }), ports(log), { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    expect(log.filter((l) => l.startsWith('search')).length).toBeGreaterThan(0);
    expect(res.picked.length).toBeGreaterThan(0);
    expect(res.picked[0]!.reason).toMatch(/Trap/);
  });

  it('GENRE-WORD-001: a song that is only the genre word is not picked for that genre', async () => {
    const log: string[] = [];
    const echoPorts: CustomPorts = {
      ...ports(log),
      search: async (term) => {
        log.push(`search ${term}`);
        // What Deezer really answers for a bare genre word: the word itself, and a library account.
        return [tr(term, `${term} Nation`, { tags: ['trap'] }), tr(`Best ${term} Mix`, 'CoffeeMusic', { tags: ['trap'] }), tr('Shoota', 'Playboi Carti', { tags: ['trap'] })];
      },
    };
    const res = await runCustomDiscovery(normaliseCriteria({ genres: ['sub:trap'], count: 5 }), echoPorts, { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    const titles = res.picked.map((p) => p.track.title.toLowerCase());
    expect(titles).not.toContain('trap');
    expect(titles.some((t) => t.startsWith('best trap'))).toBe(false);
    expect(titles).toContain('shoota');
  });
});

describe('one artist on their own (owner, 2026-11-20: "searching by artist doesnt work ... when all i had was a single artist")', () => {
  const page = Array.from({ length: 4 }, (_, i) => tr(`Hit ${i}`, 'Drake Bell'));
  const every = [...page, ...Array.from({ length: 30 }, (_, i) => tr(`Album track ${i}`, 'Drake Bell'))];
  const ports = (log: string[], o: { open?: 'fail' } = {}): CustomPorts => ({
    openArtist: async (t) => { log.push(`open ${t.name}`); if (o.open) throw new Error('no page'); return { name: 'Drake Bell', songs: page, features: [] }; },
    everySong: async (t) => { log.push(`every ${t.name}`); if (o.open) throw new Error('no page'); return every; },
    artistTop: async (name) => { log.push(`top ${name}`); return [tr('Found By Name', name)]; },
    search: async () => [], enrichGenres: async () => {},
  });
  const crit = normaliseCriteria({ artists: [{ name: 'Drake Bell', own: true, features: true }], count: 10 });
  it('the artist page has a few songs: the rest of their albums are read for more', async () => {
    const log: string[] = [];
    const res = await runCustomDiscovery(crit, ports(log), { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    expect(log).toContain('every Drake Bell');
    expect(res.picked).toHaveLength(10);
  });
  it('their best songs are already queued: the next run finds the songs not queued yet', async () => {
    const log: string[] = [];
    const res = await runCustomDiscovery(crit, ports(log), { exclude: new Set(page.map((t) => t.key)), known: new Set(), taste: null, year: 2026 });
    expect(res.picked).toHaveLength(10);
    expect(res.picked.every((p) => p.track.title.startsWith('Album track'))).toBe(true);
  });
  it('every song by them is already queued: the run says so, not "fewer genre restrictions"', async () => {
    const res = await runCustomDiscovery(crit, ports([]), { exclude: new Set(every.map((t) => t.key)), known: new Set(), taste: null, year: 2026 });
    expect(res.picked).toHaveLength(0);
    expect(res.queued).toEqual(['Drake Bell']);
    expect(customOutcome(0, 10, { a: { state: 'ok' } }, res.missed, { genres: 0, artists: ['Drake Bell'], queued: res.queued })).toBe('Every song found by Drake Bell is already in your queue.');
  });
  it('no artist page opens: their songs are found by name instead', async () => {
    const log: string[] = [];
    const res = await runCustomDiscovery(crit, ports(log, { open: 'fail' }), { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    expect(log).toContain('top Drake Bell');
    expect(res.picked.map((p) => p.track.title)).toEqual(['Found By Name']);
    expect(res.missed).toEqual([]);
  });
  it('with no genre chosen the message never blames genres', () => {
    expect(customOutcome(0, 10, { a: { state: 'ok' } }, ['Drake Bell'], { genres: 0, artists: ['Drake Bell'], queued: [] })).toBe('Could not find songs by Drake Bell. Check the name and try again.');
    expect(customOutcome(0, 10, { a: { state: 'ok' } }, [], { genres: 0, artists: ['Drake Bell'], queued: [] })).toBe('No songs found for Drake Bell. Try adding features, collaborators or similar artists.');
    expect(customOutcome(0, 10, { a: { state: 'ok' } }, [], { genres: 2, artists: ['Drake Bell'], queued: [] })).toBe('No matching songs found. Try fewer genre restrictions or more artist sources.');
  });
});

describe('what the listener is told', () => {
  it('never says "no matching songs" when the services could not be searched', () => {
    expect(customOutcome(0, 10, { a: { state: 'budget' }, b: { state: 'budget' } }, [])).toBe('This discovery reached its size limit before any service answered. Raise "Discovery allowance" in Settings and try again.');
    expect(customOutcome(0, 10, { a: { state: 'failed' } }, [])).toBe('No service answered. Check the connection and try again.');
    expect(customOutcome(0, 10, { a: { state: 'ok' } }, [])).toBe('No matching songs found. Try fewer genre restrictions or more artist sources.');
  });
  it('a short result says how many, and which part could not be read', () => {
    expect(customOutcome(10, 10, { a: { state: 'ok' } }, [])).toBe('');
    expect(customOutcome(4, 10, { a: { state: 'ok' } }, [])).toBe('Only 4 matching songs were available.');
    expect(customOutcome(4, 10, { a: { state: 'ok' }, b: { state: 'budget' } }, [])).toBe('Only 4 matching songs were available. Some services were skipped: this discovery reached its size limit (Settings, "Discovery allowance").');
    expect(customOutcome(1, 10, { a: { state: 'ok' } }, ['Yeat'])).toBe('Only 1 matching song was available. Could not read: Yeat.');
  });
});

describe('only real songs (seen on Windows: "Travis Scott Dark Trap Type Beat", bootleg remixes)', () => {
  it('type beats, remixes, sped-up and other alternate versions are not the songs to discover', () => {
    for (const t of ['Travis Scott Dark Trap Type Beat - Brickmaster', 'Essa Mi Boujee (Migos - Bad and Boujee Remix)', 'Pamela (Screwed) (feat. Migos)', 'Song (Sped Up)', 'Song (Instrumental)', 'Free Trap Beat 2024', 'Song (Slowed + Reverb)']) expect(notTheRealSong(t), t).toBe(true);
    for (const t of ['WAIT FOR U (feat. Drake & Tems)', 'Mask Off', 'Ya Hit (feat. Drake, Travis Scott & Loe Shimmy)', 'Trap Queen']) expect(notTheRealSong(t), t).toBe(false);
  });
  it("a reference artist's search keeps only songs by that artist; word searches only ask the catalogue services", async () => {
    const asked: string[] = [];
    const ports: CustomPorts = {
      openArtist: async () => { throw new Error('unused'); },
      artistTop: async () => [],
      search: async (term, kind) => { asked.push(kind); return kind === 'artist'
        ? [tr(`${term} real`, term, { tags: ['trap'] }), tr('Random upload', 'someone', { tags: ['trap'] }), tr(`${term} Type Beat`, 'producer', { tags: ['trap'] })]
        : [tr('Word hit', 'Catalog Artist', { tags: ['trap'] }), tr('Trap', 'Film Composer'), tr('Untagged word hit', 'Someone Else')]; },
      enrichGenres: async () => {},
    };
    const res = await runCustomDiscovery(normaliseCriteria({ genres: ['sub:trap'], count: 20 }), ports, { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    const titles = res.picked.map((p) => p.track.title);
    expect(titles).not.toContain('Random upload');
    expect(titles.some((t) => /Type Beat/.test(t))).toBe(false);
    expect(titles.some((t) => / real$/.test(t))).toBe(true);
    expect(titles).toContain('Word hit');
    // A word search is weak evidence: only a real genre tag counts, and a song merely named "Trap" proves nothing.
    expect(titles).not.toContain('Trap');
    expect(titles).not.toContain('Untagged word hit');
  });
});

describe('genres reach past their reference artists', () => {
  it('reports eligible songs and looks up overlapping related artists only once per genre', async () => {
    const counts: number[] = [];
    const requests: string[] = [];
    const ports: CustomPorts = {
      openArtist: async () => { throw Error('unused'); },
      search: async (name, kind) => kind === 'artist' ? [tr(name + ' hit', name, { tags: ['trap'] })] : [],
      related: async () => [{ name: 'Same' }, { name: 'Other' }],
      artistTop: async name => { requests.push(name); return [tr(name + ' hit', name, { tags: ['trap'] })]; },
      progress: (_, count) => counts.push(count),
      enrichGenres: async () => {},
    };
    await runCustomDiscovery(normaliseCriteria({ genres: ['sub:trap'], count: 10 }), ports,
      { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    expect(counts[0]).toBe(0);
    expect(Math.max(...counts)).toBeGreaterThan(0);
    expect(requests).toEqual(['Same', 'Other']);
  });
  it("asks for each reference artist's related artists too, so Adventurous has new names to choose", async () => {
    const ports: CustomPorts = {
      openArtist: async () => { throw new Error('unused'); },
      artistTop: async (name) => [tr(`${name} song`, name, { tags: ['trap'] })],
      related: async (name) => [{ name: `${name} protege` }],
      search: async (term, kind) => (kind === 'artist' ? [tr(`${term} hit`, term, { tags: ['trap'] })] : []),
      enrichGenres: async () => {},
    };
    const res = await runCustomDiscovery(normaliseCriteria({ genres: ['sub:trap'], count: 10, adventurous: 1 }), ports, { exclude: new Set(), known: new Set(), taste: null, year: 2026 });
    expect(res.picked.some((p) => /protege song/.test(p.track.title))).toBe(true);
  });
});
