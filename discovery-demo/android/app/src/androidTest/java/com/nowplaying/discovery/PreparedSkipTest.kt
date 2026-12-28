package com.nowplaying.discovery

import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.AudioOutput
import com.nowplaying.discovery.engine.EnginePlayer
import com.nowplaying.discovery.engine.PcmSource
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Clocked in-memory audio. No device speaker, downloaded file, or external provider. */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class PreparedSkipTest {
  private val instr = InstrumentationRegistry.getInstrumentation()

  private class Output : AudioOutput {
    override val sampleRate = PcmSource.SAMPLE_RATE
    override fun write(interleaved: FloatArray, frames: Int): Int {
      SystemClock.sleep((frames * 1000L / sampleRate).coerceAtLeast(1))
      return frames
    }
    override fun play() = Unit
    override fun pause() = Unit
    override fun flush() = Unit
    override fun pendingFrames() = 0L
    override fun close() = Unit
  }

  private class Source(override val durationFrames: Long = 60L * PcmSource.SAMPLE_RATE) : PcmSource {
    @Volatile override var positionFrames = 0L
    override val ready = true
    override val ended get() = positionFrames >= durationFrames
    override val error: Throwable? = null
    override fun read(dst: Array<FloatArray>, offset: Int, frames: Int): Int {
      val n = minOf(frames.toLong(), durationFrames - positionFrames).toInt()
      dst.forEach { it.fill(0.02f, offset, offset + n) }
      positionFrames += n
      return n
    }
    override fun seekTo(frame: Long) { positionFrames = frame }
    override fun close() = Unit
  }

  private fun until(reason: String, ready: () -> Boolean) {
    val limit = SystemClock.elapsedRealtime() + 4000
    while (!ready()) {
      assertTrue(reason, SystemClock.elapsedRealtime() < limit)
      SystemClock.sleep(5)
    }
  }

  @Test fun backgroundDeckAdvancesThroughTenDockerMatchesByKeyWithoutReopeningThem() {
    val rows = (0..10).map {
      MediaHub.Song("row$it", "Song $it", "Test", null, null, 600, false,
        if (it % 2 == 0) null else "https://soundcloud.com/stale/song$it")
    }
    val held = rows.associate { it.id to "https://soundcloud.com/held/${it.id}" }
    val opens = CopyOnWriteArrayList<Pair<String, Source>>()
    lateinit var player: EnginePlayer
    instr.runOnMainSync {
      player = EnginePlayer(instr.targetContext, Looper.getMainLooper(), manageFocus = false, output = Output(),
        resolve = { null }, measure = null, hubSource = held::get, stream = { null },
        hubStream = { url, _ -> Source(PcmSource.SAMPLE_RATE * 3L / 5).also { opens.add(url to it) } })
      player.linkedQueue(rows,shuffle=false,discover=false)
      player.pageLoad(rows.first(),null,0,true,Int.MAX_VALUE)
    }
    try {
      for ((i,row) in rows.withIndex()) {
        until("decoded row $i") {
          var sounding = false
          instr.runOnMainSync { sounding = player.snapshotForPage().optString("sounding") == row.id }
          sounding && (opens.getOrNull(i)?.second?.positionFrames ?: 0) > 0
        }
        instr.runOnMainSync {
          val state = player.snapshotForPage()
          assertEquals(row.id,state.getString("id"))
          assertTrue(state.getBoolean("fromHub"))
          assertEquals(row.id,state.getString("sounding"))
          val keys = state.getJSONArray("preloadKeys")
          assertEquals(rows.drop(i).map { it.id },(0 until keys.length()).map { keys.getString(it) })
        }
      }
      assertEquals(held.values.toList(),opens.map { it.first })
    } finally { instr.runOnMainSync { player.release() } }
  }

  @Test fun queueBridgeRetainsOnlyPublicPreloadHintsWithoutClaimingLocalOwnership() {
    val links = listOf("https://soundcloud.com/held/song", "https://music.youtube.com/watch?v=abcdefghijk",
      "file:///private", "https://soundcloud.com/held/song?secret=fixture", "imported:content://fixture")
    val data = org.json.JSONArray()
    for ((id,url) in links.withIndex()) data.put(org.json.JSONObject()
      .put("id","row$id").put("ready",false).put("source",url))
    val songs = MediaHub.songsOf(data)
    assertTrue(songs.none { it.ready })
    assertEquals(links.take(2) + listOf(null,null,null),songs.map { it.source })
  }

  @Test fun manualSkipReusesTheExactPairedStreamAndKeepsItsOrigin() = manualSkip(false)
  @Test fun manualSkipReusesAKeyOnlyPairedStream() = manualSkip(true)

  private fun manualSkip(keyOnly:Boolean) {
    val rows = listOf("aaaaaaaaaaa", "bbbbbbbbbbb").map {
      MediaHub.Song(it, it, "Fixture", null, null, 60000, false, "https://music.youtube.com/watch?v=$it")
    }
    val opens = CopyOnWriteArrayList<Pair<String, Source>>()
    lateinit var player: EnginePlayer
    instr.runOnMainSync {
      player = EnginePlayer(instr.targetContext, Looper.getMainLooper(), manageFocus = false, output = Output(),
        resolve = { null }, measure = null, hubSource = { key -> rows.find { it.id == key }?.source },
        hubStream = { url, _ -> Source().also { opens.add(url to it) } })
      player.pageLoad(rows[0], null, 0, true, 0)
      player.pageCue(if (keyOnly) rows[1].copy(source=null) else rows[1])
    }
    try {
      until("next stream prepared") { opens.size >= 2 && opens[0].second.positionFrames > 4800 }
      assertEquals(0L, opens[1].second.positionFrames)
      val before = SystemClock.elapsedRealtime()
      instr.runOnMainSync { player.seekToNext() }
      until("next stream rendered") { opens.last().second.positionFrames > 0 }
      val elapsed = SystemClock.elapsedRealtime() - before
      Log.i("JPlaySkip", "press to first decoded frames: $elapsed ms, opens=${opens.size}")
      assertEquals(rows.map { it.source }, opens.map { it.first })
      assertTrue("the preloaded decoder was used", opens[1].second.positionFrames > 0)
      instr.runOnMainSync {
        val state = player.snapshotForPage()
        assertEquals(rows[1].id, state.getString("id"))
        assertTrue(state.getBoolean("streaming") && state.getBoolean("fromHub"))
      }
    } finally { instr.runOnMainSync { player.release() } }
  }
}
