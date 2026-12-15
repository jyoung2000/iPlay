# jPlay 0.20.99 discovery checks

The Android and Windows apps share the ranking code in `web/src/engine`. Test with improved ranking enabled and the default formula. Choose **Find new music** after changing the profile. Songs already in the queue retain their positions.

## What counts

- The profile reads recording tags from feedback, saved metadata, matched imports and the queue. Compatible artist tags can add detail. Guesses copied from a starting song do not teach the profile.
- The extra preference score uses every artist starred in the active algorithm. Discovery rotates through long lists when making bounded provider requests. Each star gives three units of support.
- Liking, saving or keeping a recording contributes a single vote worth two units before confidence scaling. Saved list and album tracks without a separate vote receive diminishing credit for up to three recordings per artist. Saving an album creates no playback events.
- Completed plays, replays and partial or qualified plays use the existing event weights. Skips count against a match. The extra preference score counts a given event kind once per recording per UTC day, with listening evidence halving every 45 days. The recent listening mood and the older taste model retain their own time windows.
- The [ranking formula](../ranking-formula.md) uses the strongest positive match. A genre family contributes less than a specific style. Locking a mood takes priority over automatic refinement. With little evidence the app can still show only a broad genre.
- A manual or established automatic mood checks new rows before appending them. Conflicting families are excluded. With a specific style, an unrelated title hit or a broad chart placement alone cannot qualify. A direct artist or audio connection can support a track whose provider has no genre. A matching subgenre is a preference within the family, so adjacent styles can appear.

## Repeatable checks

1. Run the tests in `listener-preferences.test.ts`. Compare tied candidates with different artists, then different subgenres in the same family. Star and unstar an artist outside the six most recent stars. Save and remove an album. Complete, replay and skip individual songs. Check both the score and its explanation.
2. Use `mood-panel.test.tsx` and the manual mood tests to select Hip-hop and Trap together. Verify that the locked selection survives a reload. Switch to automatic mood and confirm that a compatible saved style can refine a broad recent listen.
3. Use `color-discovery.test.ts` and `candidate-mix.test.ts` to check artist credits, collaborations, three consecutive discovery runs and the 13 provider sources. The fixture supplies fresh collaborators on later pages so that the artist repetition limit stays in effect.
4. In a clean app profile, wait for the starter queue. Lock Hip-hop with Trap, then request a batch. Compare the original row IDs and inspect new songs for title-only matches or unrelated artists with a similar name. Repeat discovery with Plugg selected as well. Live results vary with provider availability and metadata.

## Release checks

- Type checking passed. Vitest ran 4,287 passing tests with 17 skipped. Windows Node tests passed 143 of 143. A forced Android debug unit test run passed 705 of 705.
- With Hip-hop and Trap locked, the packaged Windows app appended 50 unique songs in two passes in about 135 seconds. The first 100 IDs stayed in order. Earlier false matches from an artist name and a broad genre chart were absent on the repeat run. Provider results and timings are variable.
- The universal APK opened on an Android 14 x86_64 emulator with the prior queue and locked Hip-hop, Trap and Plugg choices intact. Both signed APKs and the packaged Windows app matched the same 68 web assets byte for byte. The portable executable launched and exited successfully.
- These checks cover behavior on test profiles. The ARM64 APK was signature and package checked only. The installer payload was compared to the tested Windows files without installing over a local app.
