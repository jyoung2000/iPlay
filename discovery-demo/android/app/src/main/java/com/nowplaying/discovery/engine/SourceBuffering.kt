package com.nowplaying.discovery.engine

/**
 * STUTTER-FREE-001: how much of a song must be decoded before it is allowed to sound, and how much
 * ring it gets to hold.
 *
 * A file already on the device is read in microseconds, so a quarter of a second in hand is plenty.
 * A song played from its source over the network while it downloads (STREAM-DL-001 — this is what a
 * song chosen from search does) arrives in bursts behind a link that can stall for seconds, so it
 * needs seconds of audio in hand before the first sound and a ring deep enough to bank a burst.
 * Both thresholds are frames at [PcmSource.SAMPLE_RATE].
 */
object SourceBuffering {
  /** [capacityFrames]: the decoded ring. [startFrames]: decoded audio needed before playing or after running dry. */
  data class Plan(val capacityFrames: Int, val startFrames: Int, val network: Boolean)

  /** True for a URI the audio has to travel a network for. */
  fun networkScheme(scheme: String?): Boolean =
    when (scheme?.lowercase()) {
      "http", "https", "rtsp", "rtmp", "rtmps" -> true
      else -> false
    }

  /**
   * How much must be banked before a song that ran dry plays again. A link that starved once tends
   * to starve again, and resuming on the thin opening threshold makes the music flap between playing
   * and refilling every second or so. Each successive dry run asks for twice as much, so playback
   * comes back once and stays up, capped at what the ring can actually hold.
   */
  fun resumeFrames(plan: Plan, dryRuns: Int): Int =
    minOf(banked(plan), plan.startFrames.toLong() shl dryRuns.coerceIn(0, MAX_DOUBLINGS)).toInt()

  /** A ring this full means the source has caught up with the song. */
  fun banked(plan: Plan): Long = plan.capacityFrames.toLong() * 3 / 4

  /** Beyond this the ring could not hold the request anyway. */
  const val MAX_DOUBLINGS = 3

  fun plan(scheme: String?): Plan =
    if (networkScheme(scheme)) Plan(NETWORK_CAPACITY_FRAMES, NETWORK_START_FRAMES, true)
    else Plan(LOCAL_CAPACITY_FRAMES, LOCAL_START_FRAMES, false)

  /** STUTTER-FREE-003: half a second in hand at four times playback speed. */
  fun fastStart(frames: Int, elapsedMs: Long): Boolean = frames >= RATE / 2 && elapsedMs in 0L..125L

  private const val RATE = PcmSource.SAMPLE_RATE

  /** ~4 s: plenty for a GC pause or a slow storage read, small enough to seek cheaply. */
  const val LOCAL_CAPACITY_FRAMES = 4 * RATE
  /** ~250 ms, the long-standing local threshold. */
  const val LOCAL_START_FRAMES = RATE / 4
  /** ~12 s banked audio for a network song: measured stalls on a slow link ran to several seconds. */
  const val NETWORK_CAPACITY_FRAMES = 12 * RATE
  /** ~2 s in hand before a network song sounds, and again before it resumes after running dry. */
  const val NETWORK_START_FRAMES = 2 * RATE
}
