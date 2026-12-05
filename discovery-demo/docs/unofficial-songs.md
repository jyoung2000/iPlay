# Include unreleased songs, remixes and mashups (UNOFFICIAL-SONGS-001)

A Settings checkbox that lets discovery reach past the songs catalogues for publicly available YouTube
uploads — unreleased tracks, remixes and mashups — related to the songs the listener already likes.
Off by default. The listener turns it on deliberately, and what they choose to play is the exact
upload they chose.

## What the listener sees

- **Discovery → "Include unreleased songs, remixes and mashups"**, with a short note that these are
  publicly available YouTube uploads, that availability and labels vary, and that a run may find none.
- Setting key `include_unofficial` (boolean), default `false`. Persisted with the rest of the settings
  and reloaded on next open. UI: `web/src/Settings.tsx`. API type: `web/src/api.ts` `Settings`.

## How a run uses it

Only when the switch is on does `Pipeline.gather` (`web/src/engine/pipeline.ts`,
`server/airwave_discovery/candidates.py`) add the `ytmusic-unofficial` source:

- **Bounded.** At most `UNOFFICIAL_SEED_BUDGET` (6) starting songs are asked about, with
  `UNOFFICIAL_QUERIES_PER_SEED` (2) questions each against YouTube's *videos* listing
  (`ytmusic.ts searchVideos`, `providers.py search_videos`), `UNOFFICIAL_PER_QUERY` (8) rows a
  question. **Off adds no task and makes no request.** The existing meter and budget apply unchanged.
- **Filtered** (`web/src/engine/unofficial.ts`, `server/airwave_discovery/unofficial.py`). A row is
  kept only when it is a *different* recording that shares a starting song's artist or its title
  words: a remix, mashup or unreleased track. The starting song itself is dropped, as are live
  recordings (a different performance) and obvious non-music (compilations, mixtapes, interviews,
  reactions, podcasts), and implausibly short or long uploads. An unrelated upload can never join.
- **Its own recording.** The recording identity keeps a remix separate from the original
  (`matchRecordings` verdict `different`), so the two never collapse into one row.

## Playback identity

An unofficial row is a `ytmusic` track carrying the upload's own video id (`platform_id`), and the
pipeline marks it `kind: "song"` (a user upload would otherwise be dropped as a `video`) and
`unofficial: true`. Resolving it for playback (`LocalApi.fullSong` / `app.py` full-song) answers with
that own id (`{ id, source: 'own' }`), so choosing a remix plays that exact upload and never
substitutes the original — and choosing the original still plays the original. No global change is
made to exact-match playback, and no preview fallback is added.

## Where it lives

| Concern | TypeScript | Python |
| --- | --- | --- |
| Filter + questions + budget | `web/src/engine/unofficial.ts` | `server/airwave_discovery/unofficial.py` |
| The source's task in a run | `web/src/engine/pipeline.ts` (gather) | `server/airwave_discovery/candidates.py` (gather) |
| YouTube videos listing | `web/src/engine/ytmusic.ts` `searchVideos` | `server/airwave_discovery/providers.py` `search_videos` |
| Setting + source label | `web/src/engine/local-api.ts`, `shape.ts`, `api.ts` | `server/airwave_discovery/app.py` |
| Checkbox | `web/src/Settings.tsx` | — |

## Tests

- `web/src/engine/unofficial.test.ts` — the pure filter and questions (related kept, original /
  unrelated / live / non-music dropped; a remix is a separate recording).
- `web/src/engine/unofficial-gather.test.ts` — off asks YouTube nothing; on asks a bounded set and
  keeps only related uploads; a provider failure is no finds.
- `web/src/engine/unofficial-api.test.ts` — the setting defaults off, persists on and off; an
  unofficial upload resolves to its own id.
- `web/src/unofficial-settings.test.tsx` — the checkbox is present, off by default, reports changes.
- `server/tests/test_unofficial.py` — the filter and the gather gate.
- `server/tests/test_api.py` — `test_include_unofficial_defaults_off_and_persists`.

`select()` is untouched, so the golden queue oracle is unchanged.
