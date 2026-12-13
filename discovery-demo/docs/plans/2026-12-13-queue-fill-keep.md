# 2026-12-13 — Now Playing keeps its rows while a fill runs (QUEUE-FILL-KEEP-001)

Owner report: "the queue changes on android apk when i scroll down and come back up, ensure the now playing discover queue keeps continuity."

## Cause

A discovery run (Find new music, the opening fill, a listening top-up) reports its list in stages: a provisional first wave, the ranked `metadata` list, then `final`. Each stage chose its songs afresh and appended that choice onto the stored queue, so rows the earlier stage had already shown were replaced. Measured on an Android 14 x86_64 emulator with a 158-row queue during one press: the first wave showed 17 rows, the metadata stage removed 4 of them, and the final stage swapped 23 rows for 23 others while the count stayed the same. Scrolling only made it visible.

## Change

- `web/src/engine/discovery.ts`: `appendFillPhase(stored, shown, batch, limit, { before, drop })`. Rows the run added and has shown stay in place, refreshed by key from the later stage (genres, scores, reasons); the stage's genuinely new rows follow; the run still adds at most `limit`. A row the listener cleared, removed or heard meanwhile is not kept.
- `web/src/engine/local-api.ts`: the run's `merge` uses it; the per-artist waiting cap counts the kept rows at every stage; the re-rank pool is built from the rows the run showed, so `/api/rerank` still returns every queued row.
- Android and Windows share this engine.

## Verification

- `tsc --noEmit` clean; vitest 4241 passed, 17 skipped (7 new tests in `discovery.test.ts`; `queue-data-flow.integration` and `recsys.quality` caught the two follow-on rules above during development).
- Emulator (API 34, 1080x2400), debug build of this commit, Chrome DevTools over adb, shuffle on, a song playing, 208-row queue: press Find new music, then scroll down and back up repeatedly for 150 s while sampling the list every second. Result: 27 then 23 rows added, 0 removed, 0 moved; the top of the list and the playing row unchanged. The same probe on 0.20.93 removed 4 rows and later swapped 23.

## Limitations

- Not run on a physical ARM64 phone, in Android Auto or on the Windows installer. The ARM64 APK was signature and package checked only.
- Songs that no source can play still leave the list quietly, as before; that is not a fill stage.
