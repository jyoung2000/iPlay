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

  private class Source : PcmSource {
    override val durationFrames = 60L * PcmSource.SAMPLE_RATE
    @Volatile override var positionFrames = 0L
    override val ready = true
    override val ended = false
    override val error: Throwable? = null
    override fun read(dst: Array<FloatArray>, offset: Int, frames: Int): Int {
      dst.forEach { it.fill(0.02f, offset, offset + frames) }
      positionFrames += frames
      return frames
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

  @Test fun manualSkipReusesTheExactPairedStreamAndKeepsItsOrigin() {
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
      player.pageCue(rows[1])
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
