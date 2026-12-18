package com.nowplaying.discovery

import java.net.URI

/**
 * Which YouTube player clients yt-dlp asks, in order (DL-FAST-001).
 *
 * yt-dlp's default clients make every download fetch YouTube's player script and solve its JS
 * challenge in quickjs, measured on the emulator at 5.4 s of a 16.4 s download whose audio took
 * 0.8 s. The visionOS client answers with the same Opus audio (format 251) and no challenge: 8.1 s
 * on five songs out of five. It is asked first; when it fails, the same download runs again with
 * yt-dlp's own defaults, so a song that needs them still arrives, only no faster than before.
 *
 * Mirrored by windows/downloads.cjs (`clientAttempts`).
 */
object YtdlpClients {
  const val FAST = "youtube:player_client=visionos"

  /** MOBILE-SPEED-001: a metered connection should not spend minutes repeating a stalled socket before trying
   * the next source/client. These yt-dlp options bound *inactivity and network retries*, not the length or
   * quality of a song. A slowly progressing full download may still take as long as it needs. On unmetered Wi-Fi, or
   * if Android cannot report whether this connection is metered, keep yt-dlp's own defaults. */
  fun meteredOptions(metered: Boolean, signedIn: Boolean = false): List<Pair<String, String>> = if (metered && !signedIn) listOf(
    "--socket-timeout" to "15",
    "--retries" to "2",
  ) else emptyList()

  /** A slowly *progressing* whole song has no deadline. Only an anonymous YouTube attempt on metered data that
   * has delivered no new download percentage for 75 seconds can yield to the next client/queue song. */
  const val STALL_MS = 75_000L
  fun stalled(metered: Boolean, anonymousYouTube: Boolean, lastProgressMs: Long, nowMs: Long, complete: Boolean = false): Boolean =
    metered && anonymousYouTube && !complete && nowMs - lastProgressMs >= STALL_MS

  private val YOUTUBE = setOf("youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com")

  /**
   * One entry per attempt: the `--extractor-args` value, or null for yt-dlp's defaults. YT-SIGNIN-FAST-001: a video known
   * to be age-gated, with a sign-in to open it, skips the fast client, which cannot carry a sign-in and would only refuse.
   */
  fun attempts(url: String, gatedAndSignedIn: Boolean = false): List<String?> {
    val host = runCatching { URI(url).host?.lowercase() }.getOrNull()
    return if (host in YOUTUBE && !gatedAndSignedIn) listOf(FAST, null) else listOf(null)
  }
}
