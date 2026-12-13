# 2026-12-13 — The phone radio player takes the Now Playing control deck (RADIO-DOCK-GRID-001)

Owner request: "See the UI fixes on the player for the now playing tab and apply the UI fixes for the player on the now playing tab to the player on the radio tab."

## What the Now Playing fix was

Since 0.20.92 (`web/src/dock-centre.css`, phones up to 599 px) the docked song player lays its controls on a fixed five-column grid: a transport row with the mode toggles at the ends (shuffle, previous, play, next, repeat) above a row of song actions, every control at least 44 px (main button 52 px), positions fixed whatever is present, the deck centred under 440 px.

## Change

- `web/src/RadioPlayer.tsx`: the controls and the side actions are wrapped in `.radio-player__deck`, transparent (`display:contents`) on wider layouts.
- `web/src/radio.css` (RADIO-DOCK-GRID-001, last block): on phones the deck is the same five-column, two-row grid. Row 1: shuffle, previous, pause, next, LIVE. Row 2: rewind 15, the artist's star, Add to playlist, Download. Same cell sizes, gap, 440 px cap and breakpoint as the song dock. Nothing is hidden.

## Verification

- `tsc --noEmit` clean; vitest 4245 passed, 17 skipped (4 new tests in `radio-dock-grid.test.ts`; the older `radio-dock-size` rules still pass).
- Android 14 x86_64 emulator (API 34), debug build of this commit, measured over Chrome DevTools at 320, 360, 390, 412 and 598 CSS px with a station playing: no overlapping controls, none outside the player, none under 44 px, no clipped labels, no horizontal page overflow. At 412 px the radio deck's two rows sit on the same five columns as the song dock (x = 36, 108, 180, 253, 325) and the deck is 104 px tall, the same as the song dock's.
- The first build placed Rewind on the first row over Shuffle and left the main button 50 px tall; both came from older radio rules outranking the new ones and were fixed by raising the new rules' specificity before this commit.

## Limitations

- Geometry was measured; the pixels were not reviewed by eye (the vision model was unavailable).
- Not run on a physical phone, in Android Auto or on Windows (the deck applies only below 600 px, so the Windows window is unaffected).
