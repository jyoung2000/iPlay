# jPlay listening rules

Apply these rules to changes for Android, Windows and Docker/web, including background playback and Android Auto.

- Keep playback responsive. Prepare the next playable track ahead of time, bound retries and let foreground playback take priority over background discovery and downloads.
- Honor each rapid Next or Back press in order. Let the latest selection start without waiting on skipped tracks. Ignore late replies, refill from the new position, and test bursts longer than the preload window.
- Keep the next 10 distinct songs preloaded in playback order, in addition to the current track. Refill after each advance or queue change, including in the background and Android Auto. Use an existing local file or stream a confirmed Docker copy before starting a provider lookup or duplicate download. Keep offline saves explicit and respect preload opt-outs, network and storage limits.
- Keep automatic Discover playback fresh across sessions and devices. Match history by recording as well as source key. Use the listener's taste and current mood. Request more unheard music when the queue runs dry. Preserve explicit selections, Back and saved playlist playback.
- Keep the queue and playlists in their chosen order. When an earlier source is unavailable, keep the remaining order stable and let the next ready track play. Check that Up Next, preloads and automatic transitions agree.
- Keep keyless YouTube and YouTube Music paths working. Coalesce equivalent searches, cache results, honor rate limits and check recovery. Use only the signed-in listener's authorized personal backup or configured server catalog credentials. Never put secrets in logs, synced preferences or release files.
- Sync progress, settings, history, queue, radio filters, algorithm profiles and EQ for the same login. Isolate guest and account libraries. Keep volume independent on every device.
- Exercise these behaviors using fixtures before release. Test a slow queue head, a dry Discover queue, a rate-limited source, a server restart, account switching and a second device. Report live hardware and provider checks separately. Follow [BUILD.md](BUILD.md) for package and signature checks.
