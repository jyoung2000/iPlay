# YouTube request control in jPlay

## Decision

Use a jPlay-owned request coordinator for metadata and authorized transfers. Start a locally prepared recording immediately. If a recording still needs a provider, show the actual wait and preserve the selection. YouTube controls its limits, so the reliable offline path is a file the listener is entitled to use.

YouTube's [API policies](https://developers.google.com/youtube/terms/developer-policies) prohibit scraping by API clients and require prior written approval for copying YouTube audiovisual content. The [Data API quota](https://developers.google.com/youtube/data/determine_quota_cost) covers metadata calls. Increasing it through the [quota audit process](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits) grants no media rights. For their own uploads, listeners can use [Studio or Takeout](https://support.google.com/youtube/answer/56100?hl=en) and import compatible files. The changes below reduce traffic in existing clients. They do not establish that legacy provider paths are approved.

## Implemented on the 0.20.175 development tree

| Request | Who coordinates it | Behavior |
| --- | --- | --- |
| First page of a songs, videos or site search | [SearchPages](../web/src/engine/search-pages.ts) in each [YouTubeMusic adapter](../web/src/engine/ytmusic.ts) | One pending request per filter, normalized query and refresh mode. The owner pays the byte charge once. Each listener gets a private copy of its requested slice. |
| Public Data API search and details | [Docker library](../../docker-container/youtube-library.cjs) and [search budget](../../docker-container/youtube-health.cjs) | Recheck authorization and cooldown after waiting for the credential. Charge the search at dispatch. Publish failure before the next waiter runs. |
| Speculative YouTube downloads | [Windows and Docker queue](../windows/downloads.cjs) | Leave two seconds between background cache starts on the same host. A foreground transfer also pushes the next background start back. Waiting consumes no download slot. Promotion and cancellation recheck current queue order. |
| Stream resolution and media ranges | [Shared host guard](../windows/streams.cjs) | A lookup pause leaves resolved links usable. A media 429 also stops new ranges and cold jobs. Open transfers and local files remain usable. |

The first-page cache keeps successful metadata for 15 minutes and empty pages for 60 seconds where a store is available. It preserves punctuation and accents and ignores case and repeated whitespace. A forced refresh bypasses saved pages. One cancelled listener leaves the others running. The last cancellation stops the transport and prevents a late result from filling the cache. A foreground join with a configured catalog gets a 4.5-second deadline. Recovery runs with each listener's own filters and permissions.

Docker's existing search ceilings are 8 per minute and 90 per Pacific day. Background work stops at 6 and 80 respectively. These are jPlay policy values. The configured provider project can have a different allowance. A project pause survives restart in SQLite. Overlapping responses retain the longest deadline. A personal key's refusal stays isolated from other listeners.

Windows and Docker store only two absolute timestamps in `youtube-pause.json` under the application profile or `/data`. A media 429 accepts either seconds or an HTTP date in `Retry-After`. Missing or invalid guidance falls back to five minutes. If the file cannot be written, only the running process remembers the deadline. The two-second spacing is a local starting point for background work. It cannot guarantee a provider will accept a request. For 50 distinct cold YouTube transfers the last start takes at least 98 seconds, even with ample bandwidth.

## Next stage for linked devices

1. **Separate matching from acquisition.** Resolve local files and verified linked copies by recording and version before a search. Keep a queue row's exact key and generation through every asynchronous operation. A matching title alone cannot authorize a replacement or make Play blue.
2. **Use one hub for authorized work.** Linked Android, Android Auto, Windows and web send demand for missing keys to Docker. The hub owns the grant and a bounded per-library job table. A second device joins an existing job for the same permitted asset. An account switch, unlink or source change invalidates that listener's lease. Independent clients keep local limits. Never move credentials or change identities to escape a denial.
3. **Separate quota domains.** Use a persistent project budget for API operations, an account hold for an explicit user refusal and a host deadline for media. Only a provider or licensing agreement permitting download can supply a new permanent file. Model each result as available, pending, deferred until a timestamp, or unavailable. A metadata match alone never starts an offline save.
4. **Resume gradually.** On expiry, admit one pending operation as a recovery probe per affected domain. Give current playback priority, then upcoming keys in order, then discovery. A new refusal extends the hold. A success releases paced background work. The existing anonymous Music search guard already has a worker-wide probe. Media and independently running clients still need coordinated recovery.
5. **Measure before adjusting.** Count demand, joins, cache hits, actual sends, refusals and deferred jobs by operation. Keep query text, URLs, account labels and credentials out of metrics. Compare cold and prepared time to first non-silent output separately. A user hitting a cached quota response is not evidence of a fresh upstream 429.

## Regression checks

The fixtures use synthetic responses and synthetic audio. They do not download provider music.

- [Client tests](../web/src/engine/youtube-pages.test.ts) submit 50 equivalent searches with different limits, check one upstream call and one byte charge, then exercise cancellation, refresh, filtering and a slow background owner.
- [Catalog tests](../../docker-container/youtube-catalog.test.cjs) queue eight distinct searches on one credential. A first-response 429 must leave one dispatch and one quota charge. Reopen the service before the deadline and check recovery at expiry.
- [Transfer tests](../windows/downloads.test.cjs) use two libraries and a promoted foreground request. [Stream tests](../windows/streams.test.cjs) check 15 repeated ranges, a restart, both header formats and timestamp-only persistence.
- [Browser playback](../../docker-container/ordered-playback.test.cjs) measures non-silent audio offline and exercises rapid skips. A release still needs installed Windows, physical Android, Android Auto and authorized provider checks. Native Android has its own lookup cooldown. The Windows and Docker media guard does not control that standalone path.

## Development results on December 31, 2026

The checkout was `8491c5a` plus local changes, including an in-progress ordered Discover queue. A synthetic burst of 50 equivalent queries dropped from 50 requests to one. The eight-search fixture dropped from eight dispatches to one when the first request returned 429. Fifteen repeated ranges after a media denial made zero additional media requests. These counts describe fixtures. A queue of 50 different recordings can still need 50 separate lookups.

| Run | Observed result |
| --- | --- |
| Web type check, web build and Docker engine build | Passed |
| Focused client search and recovery | 58 passed |
| Full web suite | 5,167 passed, 17 skipped, 5 failed in `shuffle-start.test.tsx`. All five reproduced with the original `ytmusic.ts` from `8491c5a` and the same pending queue changes. |
| Windows Node tests | 188 passed |
| Docker and browser selection | 192 passed sequentially. A concurrent run missed one replay-cache hit after rapid skips. |
| Android debug JVM tests | 862 passed, including 15 stream-reason and 17 linked-preload tests |

In the final sequential Chromium run, a prepared press produced non-silent output after 72 ms with networking disabled. Fifteen media keys reached the expected row in 1,136 ms measured through the playing event. The latter observation does not measure audible output on a device. No release, deployment or live provider download was performed.
