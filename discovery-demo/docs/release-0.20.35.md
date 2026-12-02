# jPlay 0.20.35 — shared playlists and cross-platform recovery

Android version code: 98. Local signed Android build. No new commit, push, tag or public release is part of this delivery; the source snapshot includes the working-tree changes after 545760c6c68a713457cffa11517273fbcce7ca66.

## Changed
- Phone and Android Auto read saved playlists from the same service-owned database. Names, membership, song order and playback contexts refresh after edits, including with no phone Activity. Playlist-only updates preserve the current queue.
- Concurrent playlist mutations serialize the complete read/modify/persist operation. Successful responses and publication wait for durable storage; failed writes do not publish speculative state. Bounded snapshot chunks publish atomically, stale UI mirrors cannot overwrite service-owned lists, and cancelled reads cannot replace newer state.
- Normal discovery can gather SoundCloud candidates from non-SoundCloud seeds. Starred-artist and selected-artist Customize paths also ask for bounded, identity-verified SoundCloud artist uploads. Existing ranking, cancellation, cache/network budgets and full-song checks still apply.
- Selected, non-preloaded songs can recover automatically from a rejected source without another Play press. Native terminal age refusals stop the inappropriate retry loop; failure information reaches the player; rejected URLs are excluded and usable alternatives are remembered. A rejected YouTube source now asks SoundCloud before trying another YouTube mirror. Recording identity, version and duration checks remain mandatory.

## Verified
- 3,596 web tests passed; 10 skipped. TypeScript and Vite production build passed.
- 507 Android JVM tests passed; 102 Windows shell tests passed. No Windows installer was built.
- Targeted Android instrumentation: three native source-failure tests and one real legacy Android Auto playlist protocol test passed independently. The initial combined instrumentation run encountered a cold engine-startup 503; it is not counted as passing.
- Physical Samsung phone upgraded in place with the existing signing identity; data was never cleared. The original playlist's 16 entries and order, settings, original seed and all 726 existing feedback records survived verification. New metadata/cache entries are not claimed byte-identical.
- On the phone: temporary playlist creation/rename/removal/deletion appeared in the service's car library; the phone rendered the same playlist. Temporary playlists were deleted. Familiarity slider persisted and was restored; touch seeking and keyboard seeking worked.
- A fresh, previously uncached SoundCloud URL for Tooly? — A fuckin joke completed on the phone. Its 2,742,153-byte file decoded completely to 135.883175 seconds of non-silent audio (mean volume -9.8 dB).
- The real uncached YouTube source was age-refused in 4,624 ms; the actual player-facing local-file response exposed its failure. With that rejected URL excluded, the phone's production fallback resolver returned the matching SoundCloud upload in 622 ms. This stage-by-stage phone test is not represented as an end-to-end single-tap fault-injection test.
- The final non-debuggable production APK was installed, its version/signature and diagnostic/production web-asset parity checked, its real native playback observed advancing without an error, and its Saved screen opened with the original 16-entry playlist.

## Limits
No physical car head unit, hardware microphone or human audible-output verification is claimed. Native playing state, complete audio decoding and non-muted system volume are separate evidence, not a claim that a human heard the speaker. Full-queue gapless/audio-continuity instrumentation was not revalidated; a prior baseline test had failed. The whole app is not exhaustively certified by these targeted checks. External provider availability can change; no sign-in, cookies, DRM workaround, preview substitution or different-recording substitution was added.
