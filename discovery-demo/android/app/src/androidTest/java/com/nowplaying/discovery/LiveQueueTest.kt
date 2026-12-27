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
import com.nowplaying.discovery.engine.AudioBlocks
import com.nowplaying.discovery.engine.DecodedSource
import com.nowplaying.discovery.engine.ProgressiveAudio
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Opt in on a clean device with -e liveQueue direct, catalog, recovery or prepared.
 * For prepared, put QnkKrFKaqW4.opus and fxU8dKWIZYM.opus in the test app cache.
 * The catalog case uses the IDs of two silent clips from the server's public search.
 * No recommendation, autoplay query or user media is involved.
 */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class LiveQueueTest {
  private fun verifyCatalog() {
    val items = HostedYouTube.search(JSONObject().put("query","15 seconds of silence")
      .put("limit",10).put("background",false)).getJSONArray("items")
    for ((id, seconds) in listOf("QnkKrFKaqW4" to 15, "fxU8dKWIZYM" to 20)) {
      assertTrue("Silent test clip missing", (0 until items.length()).any { i ->
        val row = items.getJSONObject(i)
        row.optString("id") == id && row.optInt("duration") == seconds &&
          row.optString("title").equals("$seconds seconds of silence", ignoreCase = true)
      })
    }
    Log.i("JPlayLive", "Verified both silent clips via server catalog")
  }

  @Test fun playsTwoSourcesInOrder() {
    val mode = InstrumentationRegistry.getArguments().getString("liveQueue")
    val archive = mode == "publicDomain" || mode == "publicSearch"
    val cold = mode == "libraryHttp"
    val library = mode == "library" || cold
    assumeTrue(archive || library || mode == "head" || mode == "early" || mode == "direct" || mode == "catalog" || mode == "prepared" || mode == "recovery")
    val instr = InstrumentationRegistry.getInstrumentation()
    val context = instr.targetContext
    assertTrue("Media tools unavailable", Downloads.awaitReady(context, 45000))
    if (mode == "catalog") verifyCatalog()
    val rows = if (archive) {
      // Opt in only. Historical public-domain recordings. Search for
      // metadata without requesting either stream before the timed selection.
      listOf(
        Triple("music", "B0qo6IQQiaY", "Vess Ossman Little Bit Of Everything Medley 1906"),
        Triple("www", "feh_1d7sjDI", "That Loving Soul Kiss Sophie Tucker PUBLIC DOMAIN")
      ).map { (host, id, query) ->
        val payload = JSONObject().put("query",query).put("limit",14)
        val response = if (mode == "publicSearch") HubLink.handle(context,
          JSONObject().put("action","youtube-public").put("payload",payload)) else HostedYouTube.search(payload)
        val items = response.getJSONArray("items")
        val hit = (0 until items.length()).map { items.getJSONObject(it) }.first { it.optString("id") == id }
        val url = "https://$host.youtube.com/watch?v=$id"
        check(Downloads.localFile(context, url) == null)
        MediaHub.Song(id, hit.getString("title"), "Edison", null, null, hit.getLong("duration") * 1000, false, url)
      }
    } else if (library) {
      // Two opt-in local files. No network fallback in library mode.
      listOf("music", "www").mapIndexed { index, host ->
        val id = requireNotNull(InstrumentationRegistry.getArguments().getString("video$index"))
        require(id.matches(Regex("[a-zA-Z0-9_-]{11}")))
        MediaHub.Song("library$index", "Library item $index", "Library", null, null, 0, true,
          "https://$host.youtube.com/watch?v=$id")
      }
    } else listOf(
      if (mode == "direct") MediaHub.Song("speech", "Me at the zoo", "Test", null, null, 19000, false,
        "https://www.youtube.com/watch?v=jNQXAC9IVRw")
      else MediaHub.Song("twenty", "20 seconds of silence", "Test", null, null, 20000, false,
        "https://www.youtube.com/watch?v=fxU8dKWIZYM"),
      MediaHub.Song("quiet", "15 seconds of silence", "Test", null, null, 15000, false,
        "https://music.youtube.com/watch?v=QnkKrFKaqW4")
    ).let { if (mode != "direct") it.reversed() else it }
    val heard = mutableListOf<String>()
    lateinit var player: EnginePlayer
    var start = SystemClock.elapsedRealtime()
    var last = start
    var position = 0L
    var gap = 0L
    var ended = false
    instr.runOnMainSync {
      player = EnginePlayer(context, Looper.getMainLooper(),
        lookup = { key -> rows.firstOrNull { it.id == key } }, manageFocus = false, hostedFallback = !library && mode != "prepared",
        // A caller-supplied library on adb reverse. No media is placed in
        // the queue cache and no outside provider is contacted in this mode.
        hubSource = { id -> if (cold) rows.find { it.id == id }?.source else null },
        hubStream = if (!cold) null else ({ url, file ->
          val endpoint = java.net.URL("http://127.0.0.1:14551/" + url.substringAfterLast('='))
          val data = ProgressiveAudio(AudioBlocks(file) { start ->
            (endpoint.openConnection() as java.net.HttpURLConnection).apply {
              instanceFollowRedirects = false
              connectTimeout = 3000
              readTimeout = 5000
              setRequestProperty("Range", "bytes=$start-")
            }
          })
          DecodedSource(context, android.net.Uri.parse(url), data = data)
        }),
        streamResult = if (mode == "recovery" || cold) ({ _ -> StreamResult.Failed(FailReason.OTHER) }) else null,
        resolve = { song ->
          if (cold) null else if (library || mode == "prepared") {
            val file = java.io.File(context.cacheDir, song.source!!.substringAfterLast('=') + ".opus")
            check(file.isFile && file.length() > 0)
            android.net.Uri.fromFile(file)
          } else song.source?.let { Downloads.localFile(context, it)?.first }
        })
      if (mode == "head" || mode == "early") player.warmHead(rows.first().source!!)
    }
    if (mode == "head") Thread.sleep(14000)
    if (mode == "early") Thread.sleep(180)
    instr.runOnMainSync {
      start = SystemClock.elapsedRealtime()
      last = start
      player.setMediaItems(rows.map { MediaItem.Builder().setMediaId(it.id).build() }, 0, 0)
      player.prepare()
      player.play()
    }
    try {
      while (!ended && SystemClock.elapsedRealtime() - last < 30000 && SystemClock.elapsedRealtime() - start < (if (library || archive) 600000 else 80000)) {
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
