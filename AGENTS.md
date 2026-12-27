# jPlay listening rules

Apply these rules to changes for Android, Windows and Docker/web, including background playback and Android Auto.

- Keep playback responsive. Prepare the next playable track ahead of time, bound retries and let foreground playback take priority over background discovery and downloads.
- Keep automatic Discover playback fresh across sessions and devices. Match history by recording as well as source key. Use the listener's taste and current mood. Request more unheard music when the queue runs dry. Preserve explicit selections, Back and saved playlist playback.
- Keep the queue and playlists in their chosen order. When an earlier source is unavailable, keep the remaining order stable and let the next ready track play. Check that Up Next, preloads and automatic transitions agree.
- Keep keyless YouTube and YouTube Music paths working. Coalesce equivalent searches, cache results, honor rate limits and check recovery. Use only the signed-in listener's authorized personal backup or configured server catalog credentials. Never put secrets in logs, synced preferences or release files.
- Sync progress, settings, history, queue, radio filters, algorithm profiles and EQ for the same login. Isolate guest and account libraries. Keep volume independent on every device.
- Exercise these behaviors using fixtures before release. Test a slow queue head, a dry Discover queue, a rate-limited source, a server restart, account switching and a second device. Report live hardware and provider checks separately. Follow [BUILD.md](BUILD.md) for package and signature checks.
