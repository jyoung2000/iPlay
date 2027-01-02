package com.nowplaying.discovery

import android.net.Uri
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.AudioBlocks
import com.nowplaying.discovery.engine.DecodedSource
import com.nowplaying.discovery.engine.ProgressiveAudio
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RetainedRangeTest {
  @Test fun readAheadFailureDrainsSilentIntroAndMusicBeforeReportingError() {
    // A 900 ms silent lead-in exceeds the initial half-second priming threshold.
    // Retain ~2.7 s of a longer WAV and disconnect before starting the decoder.
    val rate = 24000
    val length = rate * 2 * 16
    val wave = ByteBuffer.allocate(44 + length).order(ByteOrder.LITTLE_ENDIAN)
    wave.put("RIFF".toByteArray()).putInt(36 + length).put("WAVEfmt ".toByteArray()).putInt(16)
      .putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
      .put("data".toByteArray()).putInt(length)
    repeat(length / 2) { frame ->
      wave.putShort(when { frame < rate * 9 / 10 -> 0; frame % 48 < 24 -> 2000; else -> -2000 }.toShort())
    }
    val url = "https://example.test/intro.wav"
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val blocks = AudioBlocks { pos ->
      object : HttpURLConnection(URL(url)) {
        override fun connect() {}
        override fun usingProxy() = false
        override fun disconnect() {}
        override fun getResponseCode() = 206
        override fun getHeaderField(name: String?) = "bytes $pos-${wave.capacity() - 1}/${wave.capacity()}"
        override fun getInputStream() = wave.array().inputStream(pos.toInt(), wave.capacity() - pos.toInt())
      }
    }
    blocks.use {
      blocks.prepareStart()
      val data = ProgressiveAudio(blocks.reader(offline = true))
      DecodedSource(context, Uri.parse(url), data = data).use { source ->
        assertTrue(source.awaitStart(2500))
        val pcm = Array(2) { FloatArray(1024) }
        assertEquals(1024, source.read(pcm, 0, 1024))
        assertTrue(pcm[0].all { abs(it) < 0.0001f })
        // Let read-ahead reach the missing range before pulling any more PCM.
        val deadline = SystemClock.elapsedRealtime() + 4000
        while (data.failure == null && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(10)
        assertNotNull("fixture did not cross the retained range", data.failure)
        assertNull("future read failure discarded valid PCM", source.error)
        var audible = false
        while (source.error == null && source.positionFrames < 4 * 48000) {
          val n = source.read(pcm, 0, 1024)
          assertTrue("decoder stalled after range failure", n > 0)
          if ((0 until n).any { abs(pcm[0][it]) > 0.001f }) audible = true
        }
        assertTrue("never got past the silent intro", audible)
        assertNotNull("missing range must trigger recovery after drain", source.error)
        assertFalse("interrupted stream promoted the next track", source.ended)
      }
    }
  }
}
