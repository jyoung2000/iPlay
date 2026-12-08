package com.nowplaying.discovery

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.AudioOutput
import com.nowplaying.discovery.engine.EngineHub
import com.nowplaying.discovery.engine.EnginePlayer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * SPEAKER-QUIET-001, heard on a device: the phone's own speaker is 95% quieter, headphones/Bluetooth/Auto are not.
 *
 * Two things are checked here that the JVM test cannot: that the rule is read off the real audio service on a real
 * device (nothing is attached to an emulator, so its answer is the phone speaking for itself, and the [AudioRoute]
 * watcher must report it), and that the reduction really reaches the engine's audio output — measured as the level
 * of a known tone the service's own player rendered, with the rule on and with it off, through the same
 * `EngineHub` -> `EnginePlayer` -> `MixBus` path a phone uses.
 *
 * The tone is measured through an in-memory [AudioOutput] rather than a speaker, exactly as [NativeSoundTest] does
 * for the EQ: this is what the app hands to the phone, not what a room hears.
 */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class SpeakerQuietSoundTest {
  private val ctx: Context get() = ApplicationProvider.getApplicationContext()
  private val instr get() = InstrumentationRegistry.getInstrumentation()

  /** 1 kHz, 0.25 amplitude, [seconds] long: 48 samples a cycle, so a whole second is 1000 whole cycles. */
  private fun tone(seconds: Double): Uri {
    val rate = 48000
    val frames = (seconds * rate).toInt()
    val data = ByteBuffer.allocate(frames * 4).order(ByteOrder.LITTLE_ENDIAN)
    for (i in 0 until frames) {
      val v = (0.25 * sin(2 * PI * 1000.0 * i / rate) * 32767).toInt().toShort()
      data.putShort(v); data.putShort(v)
    }
    val f = File(ctx.cacheDir, "speaker-quiet-1k.wav")
    RandomAccessFile(f, "rw").use { raf ->
      raf.setLength(0)
      val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
      h.put("RIFF".toByteArray()).putInt(36 + data.capacity()).put("WAVE".toByteArray())
      h.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(2).putInt(rate)
        .putInt(rate * 4).putShort(4).putShort(16)
      h.put("data".toByteArray()).putInt(data.capacity())
      raf.write(h.array())
      raf.write(data.array())
    }
    return Uri.fromFile(f)
  }

  private class Recorder : AudioOutput {
    override val sampleRate = 48000
    private var buf = FloatArray(48000 * 8)
    @Volatile var size = 0
      private set

    override fun write(interleaved: FloatArray, frames: Int): Int {
      synchronized(this) {
        if (size + frames > buf.size) buf = buf.copyOf(maxOf(buf.size * 2, size + frames))
        for (i in 0 until frames) buf[size + i] = interleaved[2 * i]
        size += frames
      }
      Thread.sleep((frames * 1000L / 48000).coerceAtLeast(1))
      return frames
    }

    fun pcm(): FloatArray = synchronized(this) { buf.copyOf(size) }
    override fun play() {}
    override fun pause() {}
    override fun flush() {}
    override fun pendingFrames(): Long = 0
    override fun close() {}
  }

  private fun hubField(name: String) = EngineHub::class.java.getDeclaredField(name).apply { isAccessible = true }

  /**
   * What one run heard, the level the listener's slider was left reading, and the gain the engine was handed.
   * [level] and [handed] are not the same number, because the master path ends in a limiter/compressor whose makeup
   * gain is level-dependent: at a very low gain the compressor barely engages, so the audible ratio drifts a little
   * from the arithmetic one (measured on an emulator: 0.055 where the gain ratio is 0.050, about 0.8 dB).
   */
  private class Heard(val level: Double, val askedFor: Double, val handed: Double)

  /**
   * Plays the tone through a fresh service player on [EngineHub] with the rule set to [speakerOnly]/[carConnected],
   * the way the service sets it, and returns what the engine wrote to its output.
   */
  private fun levelAsHeard(speakerOnly: Boolean, carConnected: Boolean, switchOn: Boolean = true): Heard {
    val rec = Recorder()
    val song = MediaHub.Song("sq", "sq", "Test", null, null, 0, ready = true, source = "x:sq")
    val prevPlayer = hubField("player").get(EngineHub) as EnginePlayer?
    val prevSettings = JSONObject((hubField("settings").get(EngineHub) as JSONObject).toString())
    val player = AtomicReference<EnginePlayer>()
    val askedFor = AtomicReference(0.0)
    val handed = AtomicReference(0.0)
    instr.runOnMainSync {
      EngineHub.routeChanged(speakerOnly)
      EngineHub.carAttached(carConnected)
      player.set(EnginePlayer(
        ctx, Looper.getMainLooper(),
        resolve = { if (it.id == "sq") tone(3.0) else null },
        lookup = { if (it == "sq") song else null },
        output = rec,
        manageFocus = false,
      ))
    }
    try {
      EngineHub.attachPlayer(player.get())
      // SPEAKER-QUIET-002: the Settings switch rides the same settings op the page sends.
      EngineHub.fromPage(JSONObject().put("op", "settings").put("volume", 1.0).put("mix", 0).put("speakerQuiet", switchOn).toString())
      instr.waitForIdleSync()
      instr.runOnMainSync {
        askedFor.set(EngineHub.volume())
        handed.set(EngineHub.effectiveVolume())
        val p = player.get()
        p.setMediaItems(listOf(MediaItem.Builder().setMediaId("sq").build()), 0, 0)
        p.prepare()
        p.play()
      }
      var state = Player.STATE_IDLE
      val deadline = System.currentTimeMillis() + 60_000
      while (System.currentTimeMillis() < deadline) {
        instr.runOnMainSync { state = player.get().playbackState }
        if (state == Player.STATE_ENDED) break
        Thread.sleep(20)
      }
      assertEquals("played to the end", Player.STATE_ENDED, state)
      val pcm = rec.pcm()
      val onset = pcm.indexOfFirst { kotlin.math.abs(it) > 1e-6f }
      assertTrue("sound started", onset >= 0)
      // A whole second of a 1 kHz tone: 48000 frames from the first frame of sound, 1000 whole cycles.
      return Heard(rms(pcm, onset, 48_000), askedFor.get(), handed.get())
    } finally {
      instr.runOnMainSync {
        player.get().release()
        EngineHub.routeChanged(false)
        EngineHub.carAttached(false)
      }
      EngineHub.detachPlayer(player.get())
      instr.waitForIdleSync()
      hubField("settings").set(EngineHub, prevSettings)
      instr.runOnMainSync { if (prevPlayer != null) EngineHub.attachPlayer(prevPlayer) }
      instr.waitForIdleSync()
    }
  }

  private fun rms(pcm: FloatArray, from: Int, frames: Int): Double {
    val n = minOf(frames, pcm.size - from)
    assertTrue("a second of sound was rendered ($n frames)", n > 24_000)
    var s = 0.0
    for (i in from until from + n) s += pcm[i].toDouble() * pcm[i]
    return sqrt(s / n)
  }

  /** The rule is read from the phone's own audio service, and the watcher reports that answer. */
  @Test fun thePhoneOnItsOwnReportsThatItIsSpeakering() {
    val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val viaService = AudioRoute.speakerOnly(am)
    val told = AtomicReference<Boolean?>(null)
    val latch = CountDownLatch(1)
    val watcher = AudioRoute.Watcher.of(ctx, Handler(Looper.getMainLooper())) { only ->
      told.set(only); latch.countDown()
    }
    assertTrue("the audio system answers on this device", watcher != null)
    watcher!!.start()
    assertTrue("the watcher reports at once", latch.await(5, TimeUnit.SECONDS))
    watcher.stop()
    assertEquals("the watcher and a direct read agree", viaService, told.get())
    assertTrue("nothing is attached, so the phone's own speaker is the way out", viaService)
    // A second watcher, started after the first stopped, still reports: stopping does not poison the callback list.
    val again = AtomicReference<Boolean?>(null)
    val latch2 = CountDownLatch(1)
    val second = AudioRoute.Watcher.of(ctx, Handler(Looper.getMainLooper())) { only -> again.set(only); latch2.countDown() }
    second!!.start()
    assertTrue("a new watcher reports too", latch2.await(5, TimeUnit.SECONDS))
    second.stop()
    assertEquals(true, again.get())
  }

  /**
   * The car library is usable on a plain phone: it answers on a device with no head unit at all, and it says no car
   * is projecting — the state the reduction must treat as "the phone is on its own".
   */
  @Test fun aPlainPhoneAllowsTheCarFlagToBeReadAndSaysNoCarIsProjecting() {
    val told = AtomicReference<Boolean?>(null)
    val latch = CountDownLatch(1)
    val watcher = CarProjection.Watcher.of(ctx, Handler(Looper.getMainLooper())) { projected ->
      told.set(projected); latch.countDown()
    }
    watcher.start()
    try {
      assertTrue("the car library answers on a plain phone", latch.await(20, TimeUnit.SECONDS))
      assertEquals("no head unit is projecting", false, told.get())
    } finally {
      watcher.stop()
    }
  }

  @Test fun thePhonesOwnSpeakerIsHeardAtFivePercentOfTheLevelAsked() {
    val quiet = levelAsHeard(speakerOnly = true, carConnected = false)
    val loud = levelAsHeard(speakerOnly = false, carConnected = false)
    val ratio = quiet.level / loud.level
    android.util.Log.i("SpeakerQuietSoundTest", "phone speaker ${quiet.level} vs headphone/Bluetooth ${loud.level}: ratio $ratio")
    // The rule itself, exactly: while the phone is on its own speaker the engine is handed 5% of the level asked for.
    assertEquals("the engine is handed 5% of the level asked for", SpeakerQuiet.GAIN, quiet.handed, 1e-9)
    assertEquals("a headset gets the level asked for", 1.0, loud.handed, 1e-9)
    // And it is really heard that much quieter, allowing for the limiter's makeup gain described on [Heard].
    assertTrue("the phone's own speaker is at least 93% quieter (ratio $ratio)", ratio in 0.03..0.07)
    assertTrue("but it is not silent", quiet.level > 0.001)
    // What the listener chose is still what the page's slider and the car's Volume button read.
    assertEquals("the requested level is left alone", 1.0, quiet.askedFor, 1e-9)
  }

  @Test fun androidAutoIsHeardAtTheLevelAskedEvenWithNothingElseAttached() {
    val car = levelAsHeard(speakerOnly = true, carConnected = true)
    val loud = levelAsHeard(speakerOnly = false, carConnected = false)
    val ratio = car.level / loud.level
    android.util.Log.i("SpeakerQuietSoundTest", "Android Auto ${car.level} vs headphone/Bluetooth ${loud.level}: ratio $ratio")
    assertEquals("the car is not quieter than the level asked for", 1.0, ratio, 0.01)
  }

  /** SPEAKER-QUIET-002: with the Settings switch off, the phone's own speaker plays at the level asked for. */
  @Test fun withTheSwitchOffThePhonesOwnSpeakerIsHeardAtTheLevelAsked() {
    val off = levelAsHeard(speakerOnly = true, carConnected = false, switchOn = false)
    val loud = levelAsHeard(speakerOnly = false, carConnected = false)
    val ratio = off.level / loud.level
    android.util.Log.i("SpeakerQuietSoundTest", "switch off: phone speaker ${off.level} vs headphone/Bluetooth ${loud.level}: ratio $ratio")
    assertEquals("the engine is handed the level asked for", 1.0, off.handed, 1e-9)
    assertEquals("the phone's own speaker is not reduced", 1.0, ratio, 0.01)
    // And back on: the same speaker is reduced again, without a restart.
    val on = levelAsHeard(speakerOnly = true, carConnected = false, switchOn = true)
    assertEquals("on again, the engine is handed 5%", SpeakerQuiet.GAIN, on.handed, 1e-9)
  }
}
