package com.nowplaying.discovery

import android.content.Context
import android.os.Looper
import androidx.media3.common.util.UnstableApi
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.EnginePlayer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@UnstableApi
@RunWith(AndroidJUnit4::class)
class NativeSourceFailureTest {
  private val instr get() = InstrumentationRegistry.getInstrumentation()
  private val ctx: Context get() = ApplicationProvider.getApplicationContext()
  private fun song(id: String, url: String) = MediaHub.Song(id, id, "Artist", null, null, 136_000, false, url)
  private fun snapshot(p: EnginePlayer): JSONObject {
    val result = AtomicReference<JSONObject>()
    instr.runOnMainSync { result.set(p.snapshotForPage()) }
    return result.get()
  }
  @Test fun terminalAgeRefusalReachesThePageImmediatelyWithoutFailingOrSkippingTheSong() {
    val calls = AtomicInteger()
    val p = AtomicReference<EnginePlayer>()
    val bad = song("selected", "https://music.youtube.com/watch?v=agefixture")
    try {
      instr.runOnMainSync {
        p.set(EnginePlayer(ctx, Looper.getMainLooper(), resolve = { null }, measure = null, manageFocus = false,
          streamResult = { calls.incrementAndGet(); StreamResult.Failed(FailReason.AGE_VERIFICATION) }))
        p.get().pageLoad(bad, bad.id, 0, true, 0)
      }
      val until = System.currentTimeMillis() + 3000
      var state = snapshot(p.get())
      while (state.isNull("sourceFailure") && System.currentTimeMillis() < until) { Thread.sleep(25); state = snapshot(p.get()) }
      val failure = state.getJSONObject("sourceFailure")
      assertEquals(bad.id, failure.getString("id"))
      assertEquals(bad.source, failure.getString("url"))
      assertEquals("age_verification", failure.getString("reason"))
      assertTrue("waiting for a replacement, not a fake ended/skip", state.getBoolean("waiting"))
      assertTrue("source refusal is not a whole-song playback failure", state.isNull("error"))
      assertEquals(bad.id, state.getString("id"))
      Thread.sleep(300)
      assertEquals("one lookup, not repeated 120-second retries", 1, calls.get())
      assertEquals(failure.getLong("sequence"), snapshot(p.get()).getJSONObject("sourceFailure").getLong("sequence"))
    } finally { instr.runOnMainSync { p.get()?.release() } }
  }

  @Test fun unsupportedProgressiveAudioDoesNotRejectAValidHlsDownload() {
    val p = AtomicReference<EnginePlayer>()
    try {
      instr.runOnMainSync {
        p.set(EnginePlayer(ctx, Looper.getMainLooper(), resolve = { null }, measure = null, manageFocus = false,
          streamResult = { StreamResult.Failed(FailReason.OTHER) }))
        val t = song("hls", "https://soundcloud.com/artist/song")
        p.get().pageLoad(t, t.id, 0, true, 0)
      }
      Thread.sleep(350)
      val state = snapshot(p.get())
      assertTrue(state.isNull("sourceFailure"))
      assertTrue(state.getBoolean("waiting"))
      assertTrue(state.isNull("error"))
    } finally { instr.runOnMainSync { p.get()?.release() } }
  }

  @Test fun aSlowRefusalFromThePreviousSongCannotReplaceTheNewChoice() {
    val entered = CountDownLatch(1)
    val done = CountDownLatch(1)
    val p = AtomicReference<EnginePlayer>()
    try {
      instr.runOnMainSync {
        p.set(EnginePlayer(ctx, Looper.getMainLooper(), resolve = { null }, measure = null, manageFocus = false,
          streamResult = { t ->
            if (t.id == "old") { entered.countDown(); check(done.await(5, TimeUnit.SECONDS)); StreamResult.Failed(FailReason.AGE_VERIFICATION) }
            else StreamResult.Failed(FailReason.OTHER)
          }))
        val t = song("old", "https://music.youtube.com/watch?v=oldfixture")
        p.get().pageLoad(t, t.id, 0, true, 0)
      }
      assertTrue(entered.await(3, TimeUnit.SECONDS))
      instr.runOnMainSync {
        val t = song("new", "https://soundcloud.com/artist/song")
        p.get().pageLoad(t, t.id, 0, true, 0)
      }
      done.countDown(); Thread.sleep(350)
      val state = snapshot(p.get())
      assertEquals("new", state.getString("id"))
      assertTrue(state.isNull("sourceFailure"))
    } finally { done.countDown(); instr.runOnMainSync { p.get()?.release() } }
  }
}
