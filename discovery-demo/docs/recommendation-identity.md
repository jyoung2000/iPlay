# Recommendation identity checks

The shared [recommendation guard](../web/src/engine/recommendation-guard.ts) checks catalog metadata before jPlay recommends a recording. It runs locally without contacting another provider or loading audio. Android, Android Auto, Windows and the Docker web app use the shared web bundle. Docker's background discovery worker bundles the same engine.

## Which evidence counts

- Build a fresh index for each discovery run from starting songs, the active algorithm's stars, and eligible likes and saves. Respect the listener's import settings. A hidden or disliked song cannot contribute a positive reference through feedback.
- Compare artist IDs within a single catalog. An explicitly selected artist page takes priority. A page guessed by searching for a name can help retrieve songs but cannot establish an ID conflict.
- Check distinct artist names and guest credits against the provider byline. A name in the title, including a feature label, cannot supply its own corroboration. SoundCloud preserves the display credit for manual searches and marks an unsupported title prefix with `artist_from_title`.
- Reject a distinctive matching song title with no shared artist credit. For a single word shorter than nine characters, require conflicting genre families from stated tags. An unfamiliar genre on its own is welcome.
- At ranking time, candidates supported only by keyword searches must share a credit with a seed that produced the hit. Independent radio and related-song evidence can still introduce new artists. Explicitly enabled remix and upload sources retain their separate validation.

## Where the check runs

[Gathering](../web/src/engine/pipeline.ts) filters before source and merged limits, including the first partial result. [Scoring](../web/src/engine/engine.ts) checks again when a pool is reused. Custom discovery and Find Similar filter before choosing fallback songs. Discover and Android Auto check held tiles and reserves again as favorites arrive. Explicit search, saved playlists and queue playback remain available. The filter does not delete previously queued songs.

When adding a provider, keep structured credits separate from display text. Preserve origin flags through track serialization and invalidate mapped caches when the credit rules change. Catalog metadata cannot prove the audio is genuine when the title, artist and identifiers are all falsified.

## Regression coverage

Run the web tests in [BUILD.md](../../BUILD.md), particularly `recommendation-guard`, `QuickPicks`, `car-picks` and `custom-discovery`. Rebuild the Docker engine before exercising the worker fixture from the repository root.

```sh
node docker-container/build-engine.cjs
node --test docker-container/recommendation-guard.test.cjs
```
