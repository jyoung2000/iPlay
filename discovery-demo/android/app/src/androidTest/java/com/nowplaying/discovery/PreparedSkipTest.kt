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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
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
    @Volatile var closed = false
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
    override fun close() { closed = true }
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

  @Test fun aBurstReachesAWarmSelectionWhileBothOldOpensAreStillBlocked() = burst(target = 8, warm = true)

  @Test fun aBurstPastTenCanStartAConfirmedDockerFileOutsideTheWarmWindow() = burst(target = 16, warm = false)

  @Test fun aWarmBurstCanBypassAStalledWarmDecoder() = burst(target = 17, warm = true, allWarm = true)

  private fun burst(target: Int, warm: Boolean, allWarm: Boolean = false) {
    val rows = (0 until 40).map {
      MediaHub.Song("burst$it", "Song $it", "Test", null, null, 60000, false, null)
    }
    val held = rows.associate { it.id to "https://soundcloud.com/held/${it.id}" }
    val stalled = held.values.take(2).associateWith { CountDownLatch(1) }
    val releaseOld = CountDownLatch(1)
    val opens = CopyOnWriteArrayList<Pair<String, Source>>()
    val providers = CopyOnWriteArrayList<String>()
    lateinit var player: EnginePlayer
    instr.runOnMainSync {
      player = EnginePlayer(instr.targetContext, Looper.getMainLooper(), manageFocus = false, output = Output(),
        resolve = { null }, measure = null, hubSource = held::get, stream = { providers.add(it.id); null },
        hubWarm = { allWarm || (warm && it !in stalled) },
        hubStream = { url, _ ->
          stalled[url]?.let { it.countDown(); releaseOld.await(15, TimeUnit.SECONDS) }
          Source().also { opens.add(url to it) }
        })
      player.linkedQueue(rows, shuffle = false, discover = false)
      player.pageLoad(rows.first(), null, 0, true, Int.MAX_VALUE)
    }
    try {
      assertTrue("first open started", stalled.values.first().await(3, TimeUnit.SECONDS))
      instr.runOnMainSync { player.seekToNext() }
      assertTrue("second open started", stalled.values.last().await(3, TimeUnit.SECONDS))
      val start = SystemClock.elapsedRealtime()
      instr.runOnMainSync {
        for (i in 2..target) {
          player.seekToNext()
          assertEquals(rows[i].id, player.snapshotForPage().getString("id"))
        }
      }
      val url = held.getValue(rows[target].id)
      until("latest ready stream must bypass both obsolete opens") {
        opens.any { it.first == url && it.second.positionFrames > 0 }
      }
      Log.i("JPlaySkip", "${target-1} rapid presses through first decoded frames, warm=$warm: ${SystemClock.elapsedRealtime()-start} ms")
      releaseOld.countDown()
      until("late opens closed") { opens.count { it.first in stalled && it.second.closed } == 2 }
      assertTrue(opens.filter { it.first in stalled }.all { it.second.positionFrames == 0L })
      val next = held.getValue(rows[target+1].id)
      until("sounding selection published and spare deck refilled") {
        var sounding = false
        instr.runOnMainSync { sounding = player.snapshotForPage().optString("sounding") == rows[target].id }
        sounding && opens.any { it.first == next }
      }
      instr.runOnMainSync {
        val state = player.snapshotForPage()
        assertTrue(state.getBoolean("fromHub"))
        assertEquals(rows[target].id, state.getString("sounding"))
        val keys = state.getJSONArray("preloadKeys")
        assertEquals(rows.drop(target).take(11).map { it.id }, (0 until keys.length()).map { keys.getString(it) })
        player.seekToNext()
      }
      until("following press plays the spare deck") { opens.any { it.first == next && it.second.positionFrames > 0 } }
      assertEquals(1, opens.count { it.first == next })
      assertTrue(providers.isEmpty())
    } finally {
      releaseOld.countDown()
      instr.runOnMainSync { player.release() }
    }
  }

  @Test fun failedWarmDecoderKeepsTheSoundingSongAliveDuringProviderFallback() {
    val rows = (0..2).map { MediaHub.Song("keep$it", "Song $it", "Test", null, null, 60000,
      false, "https://soundcloud.com/held/keep$it") }
    val first = Source()
    val broken = object : PcmSource by Source() {
      override val error = java.io.IOException("failed second range")
    }
    val replacement = Source()
    val resolving = CountDownLatch(1)
    val release = CountDownLatch(1)
    lateinit var player: EnginePlayer
    instr.runOnMainSync {
      player = EnginePlayer(instr.targetContext, Looper.getMainLooper(), manageFocus = false, output = Output(),
        resolve = { null }, measure = null, hubSource = { id -> rows.firstOrNull { it.id == id }?.source },
        hubWarm = { true }, hubStream = { url, _ -> when (url) {
          rows[0].source -> first
          rows[2].source -> broken
          // Hold the intermediate selection unprimed so the first deck is
          // deterministically the one sounding when the second press arrives.
          else -> object : PcmSource by Source() { override val ready = false }
        } }, scStream = { resolving.countDown(); release.await(8, TimeUnit.SECONDS); replacement })
      player.linkedQueue(rows, shuffle = false, discover = false)
      player.pageLoad(rows.first(), null, 0, true, Int.MAX_VALUE)
    }
    try {
      until("first song audible") { first.positionFrames > 0 }
      instr.runOnMainSync { player.seekToNext(); player.seekToNext() }
      assertTrue(resolving.await(3, TimeUnit.SECONDS))
      val before = first.positionFrames
      until("old deck continues through failed open") { first.positionFrames > before }
      release.countDown()
      until("replacement audible") { replacement.positionFrames > 0 }
      // The audio snapshot publishes after the output accepts the first chunk.
      until("replacement published") {
        var sounding = false
        instr.runOnMainSync { sounding = player.snapshotForPage().optString("sounding") == "keep2" }
        sounding
      }
    } finally {
      release.countDown()
      instr.runOnMainSync { player.release() }
    }
  }

  @Test fun anEvictedPrefixFallsBackOnceWithoutReopeningDocker() {
    val url = "https://soundcloud.com/held/evicted"
    val row = MediaHub.Song("evicted", "Song", "Fixture", null, null, 60000, false, url)
    val calls = CopyOnWriteArrayList<String>()
    val provider = Source()
    lateinit var player: EnginePlayer
    instr.runOnMainSync {
      player = EnginePlayer(instr.targetContext, Looper.getMainLooper(), manageFocus = false, output = Output(),
        resolve = { null }, measure = null, hubSource = { url }, hubWarm = { true },
        hubStream = { _, _ -> calls.add("docker"); null },
        scStream = { calls.add("provider"); provider }, stream = { calls.add("lookup"); null })
      player.pageLoad(row, null, 0, true, 0)
    }
    try {
      until("fallback decoded") { provider.positionFrames > 0 }
      assertEquals(listOf("docker", "provider"), calls)
      instr.runOnMainSync {
        val state = player.snapshotForPage()
        assertTrue(state.getBoolean("streaming") && !state.getBoolean("fromHub"))
      }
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
