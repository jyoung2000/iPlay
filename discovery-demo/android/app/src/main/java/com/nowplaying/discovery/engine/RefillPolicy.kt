package com.nowplaying.discovery.engine

/**
 * STUTTER-FREE-001: how much decoded audio a song must hold before it is allowed to sound.
 *
 * A song starts on its plan's opening threshold. Every time the decoded ring runs completely dry the
 * next resume asks for twice as much, so a weak link produces one longer wait instead of a second-by
 * -second stammer; once the ring is full again the song has caught up and the opening threshold
 * applies once more. Seeking starts the whole judgement afresh.
 *
 * Pure state, no Android: [DecodedSource] owns one of these behind its lock.
 */
class RefillPolicy(private val plan: SourceBuffering.Plan) {
  private var dryRuns = 0

  /** Frames that must be decoded before the song may play. */
  var need: Int = plan.startFrames
    private set

  /** The ring emptied with more song still to come. */
  fun ranDry() {
    dryRuns = (dryRuns + 1).coerceAtMost(SourceBuffering.MAX_DOUBLINGS)
    need = SourceBuffering.resumeFrames(plan, dryRuns)
  }

  /** [count] frames are decoded and waiting: a full ring means the source caught up with the song. */
  fun filled(count: Int) {
    if (count >= SourceBuffering.banked(plan)) reset()
  }

  /** A seek (or a fresh song) judges the link from scratch. */
  fun reset() {
    dryRuns = 0
    need = plan.startFrames
  }

  fun satisfied(count: Int): Boolean = count >= need
}
