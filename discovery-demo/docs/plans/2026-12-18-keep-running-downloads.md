# 2026-12-18 — A running download is never cancelled by the queue (DL-KEEP-RUNNING-001)

Owner: "ensure the queue can't cancel when downloading music". jPlay 0.20.106 / Android vc169.

## Found first (0.20.105)

Every change of the now-playing list ends in `QueuePreloader.update()` → `configure()` → one `cache-config` message to the shell carrying the full *wanted* URL list. Both shells then cancelled every **background** cache job the new list did not retain — including jobs already streaming bytes:

- Android `Downloads.kt cacheConfig()`: `state == "queued" || state == "running"` → `cancel(id)` → `job.process.destroy()`, output deleted.
- Windows `downloads.cjs` `cache-config`: the same filter → `cancel(j.id)` → the yt-dlp child killed.
- Web `QueuePreloader.update()` dropped any entry not in the next list, so a Clear (list → 0 rows), a refresh, a saved list taking the queue, or a fill phase retiring a heard row removed a `downloading` entry and the next cache-config omitted its URL.

Visible result: a download ring at 80 % snapping back to grey, bytes thrown away, and the slot re-spent on a fresh song — exactly the wait the runway work was meant to prevent.

## Changes

- **Shells** cancel only *queued* obsolete background work. A running transfer finishes; its file is simply the first eviction candidate (evictions already rank unwanted files first). Foreground (hand-pressed) jobs and Keep jobs were already protected. Android's rule is now `DownloadSelection.dropsOnListChange(url, state, background, cache)` (pure, JVM-tested); Windows keeps the filter inline.
- **Web preloader** keeps a `downloading` entry in `entries` (set `finishing`) when its song leaves the list, so the shell's wanted list still names it. In `pump()`, once the entry is `ready` or `failed`, it is deleted and a fresh `configure()` tells the shell the list without it. A song still in `resolving` (looking up its source) is not kept. `snapshot()` and `hasWork()` treat finishing entries correctly: they are not in the "N of M loaded" count and do not hold the list's parallel slots, but the service stays up for them.

## Measured (emulator-5594, 0.20.106 universal)

`gates-102/dl-keep-proof.sh`: queue cleared via `/api/queue/clear`, refill recommended (50 rows), waited for two background transfers to be running, pressed the UI **Clear now playing queue** button (rows 50 → 0), waited.

- Transfers running at the press: `9244d909` and `01db76ae`. Both reached `done:` (02:18:49 and 02:18:54; the second after its first client attempt failed), 3.7 MB and 2.2 MB cached.
- `AirwaveDl` log over the run: 43 starts, 21 `done:`, **0** cancellation mentions.
- The refill after the clear went on to 90 rows.

Before (0.20.105 code path) the same press issued `cancel` for every running background job not in the new list.

## Tests

- `web/src/engine/queue-preload.test.ts`: two new cases — a running transfer survives `update([])`, is still in the wanted list, and leaves once done/failed with the shell told; a resolving song is not kept. Existing case "removed items stop being scheduled" still holds (finishing entries don't take slots or count).
- `windows/downloads.test.cjs`: "latest configuration cancels obsolete QUEUED jobs, lets a running one finish…" and "a change of list cancels only obsolete QUEUED background work, never a running or manual download" (29/29).
- `DownloadSelectionTest.aListChangeDropsOnlyQueuedBackgroundWorkTheNewListDoesNotRetain` (5/5 in the class).
