package com.nowplaying.discovery

import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.EnginePlayer
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Opt in on a clean device with -e liveQueue direct, catalog or prepared.
 * For prepared, put QnkKrFKaqW4.opus and fxU8dKWIZYM.opus in the test app cache.
 * The catalog case uses the IDs of two silent clips from the server's public search.
 * No recommendation, autoplay query or user media is involved.
 */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class LiveQueueTest {
  private fun verifyCatalog() {
    val base = "https://jplay.jymedia.cc"
    fun open(path: String) = (URL(base + path).openConnection() as HttpURLConnection).apply {
      connectTimeout = 10000
      readTimeout = 30000
      instanceFollowRedirects = false
    }
    val home = open("/")
    val session = try {
      assertEquals(200, home.responseCode)
      home.getHeaderField("Set-Cookie")?.substringBefore(';')
    } finally { home.disconnect() }
    check(session?.startsWith("jp=") == true)
    val search = open("/hub/youtube-public")
    try {
      search.requestMethod = "POST"
      search.doOutput = true
      search.setRequestProperty("Origin", base)
      search.setRequestProperty("Cookie", session)
      search.setRequestProperty("X-jPlay", "guest")
      search.outputStream.use { it.write("""{"query":"15 seconds of silence","limit":10,"background":false}""".toByteArray()) }
      assertEquals(200, search.responseCode)
      val items = JSONObject(search.inputStream.bufferedReader().use { it.readText() }).getJSONArray("items")
      for ((id, seconds) in listOf("QnkKrFKaqW4" to 15, "fxU8dKWIZYM" to 20)) {
        assertTrue("Silent test clip missing", (0 until items.length()).any { i ->
          val row = items.getJSONObject(i)
          row.optString("id") == id && row.optInt("duration") == seconds &&
            row.optString("title").equals("$seconds seconds of silence", ignoreCase = true)
        })
      }
      Log.i("JPlayLive", "Verified both silent clips via server catalog")
    } finally { search.disconnect() }
  }

  @Test fun playsTwoSourcesInOrder() {
    val mode = InstrumentationRegistry.getArguments().getString("liveQueue")
    assumeTrue(mode == "direct" || mode == "catalog" || mode == "prepared")
    val instr = InstrumentationRegistry.getInstrumentation()
    val context = instr.targetContext
    assertTrue("Media tools unavailable", Downloads.awaitReady(context, 45000))
    if (mode == "catalog") verifyCatalog()
    val rows = listOf(
      if (mode == "direct") MediaHub.Song("speech", "Me at the zoo", "Test", null, null, 19000, false,
        "https://www.youtube.com/watch?v=jNQXAC9IVRw")
      else MediaHub.Song("twenty", "20 seconds of silence", "Test", null, null, 20000, false,
        "https://www.youtube.com/watch?v=fxU8dKWIZYM"),
      MediaHub.Song("quiet", "15 seconds of silence", "Test", null, null, 15000, false,
        "https://music.youtube.com/watch?v=QnkKrFKaqW4")
    ).let { if (mode != "direct") it.reversed() else it }
    val heard = mutableListOf<String>()
    lateinit var player: EnginePlayer
    val start = SystemClock.elapsedRealtime()
    var last = start
    var position = 0L
    var gap = 0L
    var ended = false
    instr.runOnMainSync {
      player = EnginePlayer(context, Looper.getMainLooper(),
        lookup = { key -> rows.firstOrNull { it.id == key } }, manageFocus = false,
        resolve = { song ->
          if (mode == "prepared") {
            val file = java.io.File(context.cacheDir, song.source!!.substringAfterLast('=') + ".opus")
            check(file.isFile && file.length() > 0)
            android.net.Uri.fromFile(file)
          } else song.source?.let { Downloads.localFile(context, it)?.first }
        })
      player.setMediaItems(rows.map { MediaItem.Builder().setMediaId(it.id).build() }, 0, 0)
      player.prepare()
      player.play()
    }
    try {
      while (!ended && SystemClock.elapsedRealtime() - last < 30000 && SystemClock.elapsedRealtime() - start < 80000) {
        instr.runOnMainSync {
          val id = player.currentMediaItem?.mediaId
          val at = player.currentPosition
          val now = SystemClock.elapsedRealtime()
          if (id != null && player.isPlaying && at > 100 && (at > position || heard.lastOrNull() != id)) {
            if (heard.isNotEmpty()) gap = maxOf(gap, now - last)
            if (heard.lastOrNull() != id) {
              heard.add(id)
              Log.i("JPlayLive", "playing=$id elapsedMs=${now-start} positionMs=$at intervalMs=${now-last}")
            }
            last = now
            position = at
          }
          ended = player.playbackState == Player.STATE_ENDED
        }
        Thread.sleep(50)
      }
      Log.i("JPlayLive","ended=$ended order=$heard worstProgressIntervalMs=$gap lastPositionMs=$position")
      assertEquals(rows.map { it.id }, heard)
      assertTrue("Did not complete second clip", ended && position > 13000)
      assertTrue("Playback stopped advancing for $gap ms", gap < 1000)
    } finally {
      instr.runOnMainSync { player.release() }
    }
  }
}
