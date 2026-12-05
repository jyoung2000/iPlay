package com.nowplaying.discovery

import org.json.JSONObject

/**
 * YT-COOKIES-TEST-001 (owner, 2026-12-05: "you didnt make a button to test the users youtube cookies ... ensure the
 * youtube cookie feature fully works"). Settings' "Test sign-in" asks yt-dlp, with the saved cookies and the same
 * default clients playback uses, for an age-restricted test video, and turns what yt-dlp says into one verdict the
 * listener can act on. Mirrors windows/yt-cookies.cjs classifyTest.
 *
 * Measured 2026-12-05 with the owner's own export: yt-dlp found the account cookies, then warned "The provided YouTube
 * account cookies are no longer valid. They have likely been rotated in the browser" and refused the video for age.
 * That is the commonest failure (cookies exported from a browser window that stayed open), so it gets its own advice.
 */
object YtCookieCheck {
  /** Age-restricted videos, tried in order (a later one only when an earlier one is gone). Signed out, both refuse. */
  val VIDEOS = listOf("https://www.youtube.com/watch?v=Tq92D6wQ1mg", "https://www.youtube.com/watch?v=HtVdAasjOgU")

  enum class Verdict { WORKS, NONE, ROTATED, AGE_UNVERIFIED, BOT, GONE, NO_AUDIO, NETWORK, SETUP, OTHER }

  data class Result(val verdict: Verdict, val message: String) {
    val ok get() = verdict == Verdict.WORKS
    fun json(testedAt: Long): JSONObject = JSONObject().put("ok", ok).put("verdict", verdict.name.lowercase()).put("message", message).put("tested_at", testedAt)
  }

  fun message(v: Verdict): String = when (v) {
    Verdict.WORKS -> "Works. YouTube accepted your sign-in and opened an age-restricted test video."
    Verdict.NONE -> "No YouTube sign-in is saved. Paste your cookies first."
    Verdict.ROTATED -> "YouTube has signed this sign-in out. Press Sign in again. (Pasted cookies: export them from a private (incognito) window and close that window straight away; a browser that keeps using them makes YouTube sign them out.)"
    Verdict.AGE_UNVERIFIED -> "You are signed in, but YouTube still refuses age-restricted videos for this account. " +
      "Confirm your age on youtube.com (open any age-restricted video there), then test again."
    Verdict.BOT -> "YouTube asked to confirm this is not a bot. Wait a while and test again, or paste fresh cookies."
    Verdict.GONE -> "The test video is no longer on YouTube, so the sign-in could not be tested."
    Verdict.NO_AUDIO -> "YouTube accepted your sign-in, but jPlay could not get the audio yet. Its YouTube tools may be updating; test again in a few minutes."
    Verdict.NETWORK -> "Could not reach YouTube. Check the connection and test again."
    Verdict.SETUP -> "jPlay is still setting up its YouTube tools. Test again in a minute."
    Verdict.OTHER -> "YouTube did not accept the sign-in."
  }

  /** What one yt-dlp run said: [ok] it printed the video, [output] its stdout and stderr (never contains cookies). */
  fun classify(ok: Boolean, output: String): Verdict {
    val o = output.lowercase()
    return when {
      ok && !o.contains("error:") -> Verdict.WORKS
      o.contains("no longer valid") || o.contains("have likely been rotated") -> Verdict.ROTATED
      o.contains("not a bot") -> Verdict.BOT
      o.contains("confirm your age") || o.contains("age-restricted") || o.contains("inappropriate for some users") -> Verdict.AGE_UNVERIFIED
      o.contains("video unavailable") || o.contains("private video") || o.contains("has been removed") -> Verdict.GONE
      o.contains("requested format is not available") || o.contains("only images are available") -> Verdict.NO_AUDIO
      o.contains("unable to download") || o.contains("getaddrinfo") || o.contains("timed out") || o.contains("failed to resolve") ||
        o.contains("network is unreachable") || o.contains("connection refused") || o.contains("no address associated") -> Verdict.NETWORK
      else -> Verdict.OTHER
    }
  }

  /** The verdict plus, for an unexplained refusal, yt-dlp's own last error line (it names no cookie). */
  fun result(ok: Boolean, output: String): Result {
    val v = classify(ok, output)
    if (v != Verdict.OTHER) return Result(v, message(v))
    val line = output.lineSequence().map { it.trim() }.lastOrNull { it.startsWith("ERROR:") }?.removePrefix("ERROR:")?.trim()?.take(200)
    return Result(v, if (line.isNullOrEmpty()) message(v) else "${message(v)} YouTube said: $line")
  }

  /** yt-dlp options for the test: default clients (as signed-in playback), print the id, download nothing. */
  fun options(cookies: String, js: String? = null): List<Pair<String, String?>> = listOf(
    "--ignore-config" to null, "--no-colors" to null, "--no-cache-dir" to null, "--no-playlist" to null,
    "--skip-download" to null, "--print" to "id", "--cookies" to cookies,
  ) + listOfNotNull(js?.let { "--js-runtimes" to it })
}
