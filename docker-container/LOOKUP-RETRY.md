# One-time catalog retry

The normal lookup cache is automatic. For a planned retry after a quota reset, the server can read a private `lookup-retry.json` from its data volume at startup. This is an operator file. There is no remote job submission endpoint.

| Field | Meaning |
|---|---|
| `start` | UTC instant with an explicit time zone, after the expected reset |
| `window` | Ordered array of up to 50 distinct recording fingerprints from the listening client |
| `slots` | Distinct one-based positions in that window, in the order to check |

A fingerprint is the first 12 lowercase hexadecimal characters of SHA-256 over the UTF-8 queue key. These short fingerprints help locate the original selection and are unsuitable for authentication. Keep both files private. Only a single linked phone library containing every fingerprint qualifies. Queue changes cannot redirect a position to a replacement song.

The server rechecks the library and skips a matching held file before each lookup. It uses the first artist and title query from the recording search, sends it through the configured shared catalog as background work, and respects the same concurrency, daily and per-minute limits as ordinary searches. It waits at least 12 seconds between slots. A cooldown can defer the same slot up to six times across the job. Quota exhaustion, disabled access or ambiguous queue ownership stops the job. The run expires two hours after its start.

`lookup-retry-status.json` in the same volume contains the plan digest, next eligible time in milliseconds, result counts and terminal state. Each position is recorded before dispatch. An interrupted request stays marked as interrupted on restart so the server will not spend a second search on it. An unchanged completed plan is inert. Removing the plan cancels future dispatches. Keep the progress file through restarts.

An `ok` result means public candidates were found. Check the artist, version, duration and recording identity against the listener's existing library before testing audio. Measure preparation separately from the time to the first non-silent sample. A metadata result cannot mark a track ready for immediate playback.
