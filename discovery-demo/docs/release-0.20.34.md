# jPlay 0.20.34 — controls, settings and download progress

Android version code: 97. Local commit/build; no GitHub push or public release is authorized by this delivery. Windows version metadata is kept in sync, but this delivery builds Android only.

## Fixed
- Download outlines use measured progress, not blinking/spinning. Missing samples retain the last known active-job progress; rows and player controls agree.
- Familiar–Adventurous input saves for mouse, touch and keyboard. Pending settings are applied before discovery or export; concurrent settings/artist changes no longer overwrite each other.
- Customize discovery reads loaded defaults, permits fine keyboard era adjustment, guards duplicate starts and honors early cancellation.
- Player scrubbing previews during dragging, seeks once on release, cancels safely and does not jump back to stale native positions. Android seek has a 44px touch area.
- Installed data export reaches the local database and Android document picker, includes separately stored user metadata, and survives Activity recreation by staging JSON privately.
- Reset clears stale artist stars and resets volume, microphone selection, custom discovery and download format while preserving permanently kept music.
- Audio-model recovery retries the bundled loader and updates the live pipeline; a missing package reports an actionable error rather than a successful no-op.

This commit builds on the earlier recommendation audit fixes already in its history: era matching, listening-data accuracy and consumption, artist-size matching across discovery paths, and feedback/import hygiene.

## Verification and limits
The controls change set was exercised in packaged Windows Electron and Android emulator: settings persistence, EQ bands, mouse/touch/keyboard seeking, live discovery and custom runs, exports, reset and real audio-model preview comparisons. Android export was checked across actual onDestroy/onCreate with the system picker open.

Fresh build/test results and the exact source commit are supplied with the delivered APK. No physical phone, head unit, hardware microphone or human audible-output verification is claimed. OS permissions and third-party service availability remain environment-dependent.
