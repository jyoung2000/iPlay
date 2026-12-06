package com.nowplaying.discovery

import android.os.SystemClock
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.PcmSource
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * SC-STREAM-001 on a real device, against real SoundCloud (network needed): a SoundCloud song page opens through
 * [ScHls], makes sound quickly, has its real length, and a seek lands on the same audio as playing up to that
 * point. Run with
 * `gradlew connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=com.nowplaying.discovery.ScHlsLiveTest`.
 */
@RunWith(AndroidJUnit4::class)
class ScHlsLiveTest {
  private val page = "https://soundcloud.com/user-290523936/stayed-together"
  private val rate = PcmSource.SAMPLE_RATE

  private fun readFrames(s: PcmSource, n: Int, timeoutMs: Long): FloatArray {
    val out = FloatArray(n)
    val buf = arrayOf(FloatArray(1024), FloatArray(1024))
    var got = 0
    val end = SystemClock.elapsedRealtime() + timeoutMs
    while (got < n && SystemClock.elapsedRealtime() < end) {
      s.error?.let { throw AssertionError("decode failed", it) }
      val k = s.read(buf, 0, minOf(1024, n - got))
      if (k > 0) { System.arraycopy(buf[0], 0, out, got, k); got += k } else Thread.sleep(2)
    }
    assertTrue("only $got of $n frames within $timeoutMs ms (position ${s.positionFrames / rate.toDouble()} s)", got == n)
    return out
  }

  private fun waitReady(s: PcmSource, timeoutMs: Long): Long {
    val t0 = SystemClock.elapsedRealtime()
    while (!s.ready && SystemClock.elapsedRealtime() - t0 < timeoutMs) { s.error?.let { throw AssertionError(it) }; Thread.sleep(5) }
    return SystemClock.elapsedRealtime() - t0
  }

  @Test fun aSoundCloudSongStreamsHasItsLengthAndSeeksExactly() {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val t0 = SystemClock.elapsedRealtime()
    val opened = ScHls.open(context, page)
    val tResolved = SystemClock.elapsedRealtime() - t0
    val straight = ScHlsSource(context, page, opened)
    val tSound = SystemClock.elapsedRealtime() - t0 + waitReady(straight, 30_000)
    val durationS = straight.durationFrames / rate
    // Play straight through to 1:30 (decoding runs far faster than real time), then keep 0.5 s of audio.
    val mark = 90L * rate
    readFrames(straight, (mark - straight.positionFrames).toInt(), 60_000)
    val expected = readFrames(straight, rate / 2, 10_000)
    straight.close()

    // A fresh stream (the client id is remembered now) that seeks to 1:30 at once.
    val t1 = SystemClock.elapsedRealtime()
    val opened2 = ScHls.open(context, page)
    val tResolved2 = SystemClock.elapsedRealtime() - t1
    val jumped = ScHlsSource(context, page, opened2)
    val tSound2 = SystemClock.elapsedRealtime() - t1 + waitReady(jumped, 30_000)
    jumped.seekTo(mark)
    val tSeek = waitReady(jumped, 20_000)
    val posAfterSeek = jumped.positionFrames
    val got = readFrames(jumped, rate / 2, 10_000)
    jumped.close()

    // Compare after the first 0.1 s (the resampler restarts at a seek, so its first samples differ slightly).
    var dot = 0.0; var ea = 0.0; var eb = 0.0; var peak = 0f
    for (i in rate / 10 until rate / 2) { dot += expected[i] * got[i]; ea += expected[i] * expected[i]; eb += got[i] * got[i]; peak = maxOf(peak, abs(got[i])) }
    val corr = dot / sqrt(ea * eb + 1e-12)
    val line = "SC-LIVE first: resolved=${tResolved}ms sound=${tSound}ms | second: resolved=${tResolved2}ms sound=${tSound2}ms | " +
      "length=${durationS}s seek(1:30)=${tSeek}ms pos=${posAfterSeek / rate.toDouble()}s corr=${"%.4f".format(corr)} peak=$peak"
    Log.i("ScHlsLiveTest", line)
    println(line)
    assertTrue("length: $line", durationS in 130..150)
    assertTrue("position after seek: $line", abs(posAfterSeek - mark) < rate / 10)
    assertTrue("audio after seek is not the song at 1:30: $line", corr > 0.98 && peak > 0.01f)
  }
}
