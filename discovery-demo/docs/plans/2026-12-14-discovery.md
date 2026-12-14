# jPlay 0.20.98 discovery checks

This update follows de539d6 (0.20.97). Android and Windows use the same TypeScript engine.

## What guides a recommendation

- [Ranking v2](../ranking-formula.md) compares the amount of evidence available for each starting song. A lone tempo match has less influence when another starting song also has acoustic and genre evidence. Sparse catalogues still work. The default affinity gives the listening mood at most 18% influence. This is a tuning choice. It keeps the starting songs and longer-term taste in control.
- Listening mood samples playback at 8, 22 and 45 seconds heard. Seeking and waiting on a paused song do not advance the meter. The live signal is temporary. Recent likes, replays, completed songs and requests for similar music help choose starting points across artists. Imported feedback and removed songs do not provide these starting points. A broad locked genre can start a discovery on its own.
- [Find similar sound](../similar-sound.md) searches beyond the first twelve related candidates. It uses available audio measurements before spending the comparison budget. The selected recording remains the reference. A lower measured match and an unmeasured fallback have separate labels.
- The progress bar includes songs that appear while audio is being compared. Each pass resets its provisional count when those rows are committed. The bar can reach the target while comparisons finish.

## Reproducing the checks

Start a clean test profile, wait for the starter queue, lock Rock in Listening mood with no starting songs, then choose Find new music. Check the count during discovery and compare the original track keys with the start of the resulting list. Choose Find similar sound on the first song. Check measurements against the threshold in Settings and check the original keys again.

On the packaged Windows app the first 100 rows remained in the same order. The counter showed 10 of 50 with 110 visible songs and 50 of 50 with 150. Find similar sound on Christmas Time Is Here returned two results meeting the 70% threshold and one labelled below. All 150 original row IDs still appeared in order, and the 153 IDs were unique.

The Android API 34 x86_64 emulator retained the locked genre after an update. The visible queue grew from 147 to 197 and displayed 50 of 50 while previews were being compared. Find similar sound on Dracula (with JENNIE) added ten songs meeting the 70% threshold, bringing the visible count to 207.

For deterministic cases run the web tests in BUILD.md, including engine-v2, cold-start, mood-discover, mood-manual-api, mood-plan-v2, crossfader-live, press-progress and both similar-sound suites. They cover sparse evidence, opt-out, a locked mood, changing taste, pauses, seeks, repeated passes, recording duplicates, ties and missing audio.

## Build verification

- TypeScript passed. Vitest reported 4,273 passed and 17 skipped. The Windows Node tests passed all 143 cases. The Android debug unit test task ran 705 tests with no failures or skips.
- Both signed APKs and the unpacked Windows app contained the same 68 files from the web build. The Windows setup and portable executables contained identical application archives. The portable executable opened a responsive jPlay window in an isolated profile. The installer was checked without installing over an existing copy.

These checks establish the tested behaviors. Results and timing vary with the catalogue and connection. No listener preference study or physical ARM phone test was performed.
