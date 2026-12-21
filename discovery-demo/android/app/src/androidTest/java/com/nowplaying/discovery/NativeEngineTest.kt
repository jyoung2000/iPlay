package com.nowplaying.discovery

import android.content.Context
import android.net.Uri
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.AudioOutput
import com.nowplaying.discovery.engine.BlendPlan
import com.nowplaying.discovery.engine.BlendPlanner
import com.nowplaying.discovery.engine.CuePlanner
import com.nowplaying.discovery.engine.TrackCues
import com.nowplaying.discovery.engine.DecodedSource
import com.nowplaying.discovery.engine.EnginePlayer
import com.nowplaying.discovery.dsp.TransitionStyle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The native engine on a real device: the platform codec decodes real files, the resampler brings
 * them to 48 kHz, and [EnginePlayer] plays a queue with no Activity and no WebView involved.
 * Every file is a WAV written by the test with a known tone, so each assertion measures audio
 * against an exact expectation instead of trusting that "something played".
 */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class NativeEngineTest {
  private val ctx: Context get() = ApplicationProvider.getApplicationContext()
  private val instr get() = InstrumentationRegistry.getInstrumentation()

  /** A 16-bit PCM WAV of a sine at [hz], amplitude 0.5, [channels] channels, at [rate]. */
  private fun wav(name: String, hz: Double, seconds: Double, rate: Int = 44100, channels: Int = 2): Uri {
    val frames = (seconds * rate).toInt()
    val data = ByteBuffer.allocate(frames * channels * 2).order(ByteOrder.LITTLE_ENDIAN)
    for (i in 0 until frames) {
      val v = (0.5 * sin(2 * PI * hz * i / rate) * 32767).toInt().toShort()
      repeat(channels) { data.putShort(v) }
    }
    val f = File(ctx.cacheDir, name)
    RandomAccessFile(f, "rw").use { raf ->
      raf.setLength(0)
      val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
      h.put("RIFF".toByteArray()).putInt(36 + data.capacity()).put("WAVE".toByteArray())
      h.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(channels.toShort()).putInt(rate)
        .putInt(rate * channels * 2).putShort((channels * 2).toShort()).putShort(16)
      h.put("data".toByteArray()).putInt(data.capacity())
      raf.write(h.array())
      raf.write(data.array())
    }
    return Uri.fromFile(f)
  }

  /** Read [frames] frames from [src], waiting for the decoder (bounded), as the engine would over time. */
  private fun readAll(src: DecodedSource, frames: Int): Array<FloatArray> {
    val out = arrayOf(FloatArray(frames), FloatArray(frames))
    var got = 0
    val deadline = System.currentTimeMillis() + 10_000
    while (got < frames && !src.ended && System.currentTimeMillis() < deadline) {
      val n = src.read(out, got, minOf(1024, frames - got))
      if (n == 0) Thread.sleep(2) else got += n
    }
    assertEquals("decoded every frame asked for", frames, got)
    return out
  }

  /** Estimated frequency from zero crossings, and RMS, over [x]. */
  private fun measure(x: FloatArray, rate: Double = 48000.0): Pair<Double, Double> {
    var crossings = 0
    for (i in 1 until x.size) if (x[i - 1] < 0 && x[i] >= 0) crossings++
    val rms = sqrt(x.sumOf { (it * it).toDouble() } / x.size)
    return crossings * rate / x.size to rms
  }

  @Test fun decodesAndResamplesToFortyEightKilohertzWithTheRightPitchAndLevel() {
    for (rate in listOf(44100, 48000, 22050)) {
      val src = DecodedSource(ctx, wav("tone-$rate.wav", 1000.0, 3.0, rate))
      try {
        assertEquals("duration in engine frames at $rate", 3.0 * 48000, src.durationFrames.toDouble(), 48.0)
        val pcm = readAll(src, 48000 * 2)
        val (hz, rms) = measure(pcm[0].copyOfRange(4800, pcm[0].size - 4800))
        assertEquals("pitch survives resampling from $rate", 1000.0, hz, 2.0)
        assertEquals("level survives resampling from $rate", 0.5 / sqrt(2.0), rms, 0.005)
        assertTrue("right channel decoded too", pcm[1].copyOfRange(4800, 9600).any { abs(it) > 0.1f })
      } finally {
        src.close()
      }
    }
  }

  /** An AAC-LC .m4a of a [hz] sine (amplitude 0.5, stereo, 44.1 kHz), encoded on the device. */
  private fun m4a(name: String, hz: Double, seconds: Double): Uri {
    val rate = 44100
    val f = File(ctx.cacheDir, name).apply { delete() }
    val fmt = android.media.MediaFormat.createAudioFormat(android.media.MediaFormat.MIMETYPE_AUDIO_AAC, rate, 2).apply {
      setInteger(android.media.MediaFormat.KEY_AAC_PROFILE, android.media.MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(android.media.MediaFormat.KEY_BIT_RATE, 256_000)
      setInteger(android.media.MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
    }
    val enc = android.media.MediaCodec.createEncoderByType(android.media.MediaFormat.MIMETYPE_AUDIO_AAC)
    enc.configure(fmt, null, null, android.media.MediaCodec.CONFIGURE_FLAG_ENCODE)
    enc.start()
    val mux = android.media.MediaMuxer(f.path, android.media.MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    var track = -1
    val total = (seconds * rate).toInt()
    var fed = 0
    var inputDone = false
    val info = android.media.MediaCodec.BufferInfo()
    while (true) {
      if (!inputDone) {
        val i = enc.dequeueInputBuffer(10_000)
        if (i >= 0) {
          val buf = enc.getInputBuffer(i)!!.order(ByteOrder.LITTLE_ENDIAN)
          val frames = minOf(buf.remaining() / 4, total - fed, 1024)
          for (k in 0 until frames) {
            val v = (0.5 * sin(2 * PI * hz * (fed + k) / rate) * 32767).toInt().toShort()
            buf.putShort(v); buf.putShort(v)
          }
          val pts = fed * 1_000_000L / rate
          fed += frames
          inputDone = fed >= total
          enc.queueInputBuffer(i, 0, frames * 4, pts, if (inputDone) android.media.MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
        }
      }
      val o = enc.dequeueOutputBuffer(info, 10_000)
      if (o == android.media.MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { track = mux.addTrack(enc.outputFormat); mux.start() }
      else if (o >= 0) {
        if (info.size > 0 && (info.flags and android.media.MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) mux.writeSampleData(track, enc.getOutputBuffer(o)!!, info)
        enc.releaseOutputBuffer(o, false)
        if ((info.flags and android.media.MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
      }
    }
    enc.stop(); enc.release(); mux.stop(); mux.release()
    return Uri.fromFile(f)
  }

  @Test fun decodesARealCompressedSongTheWayDownloadsAreStored() {
    // The downloader stores AAC/Opus, not WAV: this is the path real songs take (compressed codec,
    // float output requested), so pitch, level, length and a seek are measured on it too.
    val src = DecodedSource(ctx, m4a("tone.m4a", 1000.0, 3.0))
    try {
      assertEquals("duration", 3.0 * 48000, src.durationFrames.toDouble(), 0.05 * 48000)
      val pcm = readAll(src, 96000)
      val (hz, rms) = measure(pcm[0].copyOfRange(9600, 86400))
      assertEquals("pitch", 1000.0, hz, 2.0)
      assertEquals("level within 0.2 dB", 0.5 / sqrt(2.0), rms, 0.5 / sqrt(2.0) * 0.023)
      src.seekTo(48000)
      assertEquals(48000L, src.positionFrames)
      val after = readAll(src, 48000)
      val (hz2, rms2) = measure(after[0].copyOfRange(2400, 45600))
      assertEquals("pitch after seek", 1000.0, hz2, 2.0)
      assertEquals("level after seek", rms, rms2, rms * 0.023)
    } finally {
      src.close()
    }
  }

  @Test fun monoFilesPlayOnBothSides() {
    val src = DecodedSource(ctx, wav("mono.wav", 440.0, 1.0, 48000, channels = 1))
    try {
      val pcm = readAll(src, 24000)
      for (i in 2000 until 24000 step 97) assertEquals(pcm[0][i], pcm[1][i], 1e-6f)
    } finally {
      src.close()
    }
  }

  @Test fun seeksAreSampleAccurate() {
    // At 48 kHz in and out there is no resampling, so after a seek the very first frame must be the
    // tone's exact value at the target: proof that nothing before the target leaks through.
    val src = DecodedSource(ctx, wav("seek.wav", 997.0, 6.0, 48000))
    try {
      readAll(src, 4800)
      for (target in listOf(100_000L, 7L, 250_123L, 48_000L)) {
        src.seekTo(target)
        assertEquals(target, src.positionFrames)
        val pcm = readAll(src, 256)
        for (k in 0 until 256) {
          val want = (0.5 * sin(2 * PI * 997.0 * (target + k) / 48000) * 32767).toInt().toShort() / 32768f
          assertEquals("frame ${target + k}", want, pcm[0][k], 2e-4f)
        }
        assertEquals(target + 256, src.positionFrames)
      }
    } finally {
      src.close()
    }
  }

  @Test fun reachesTheEndAndReportsIt() {
    val src = DecodedSource(ctx, wav("short.wav", 500.0, 0.5, 44100))
    try {
      val got = arrayOf(FloatArray(48000), FloatArray(48000))
      var total = 0
      val deadline = System.currentTimeMillis() + 5000
      while (!src.ended && System.currentTimeMillis() < deadline) {
        val n = src.read(got, total, minOf(1024, 48000 - total))
        if (n == 0) Thread.sleep(2) else total += n
      }
      assertTrue("ended", src.ended)
      assertEquals("all 0.5 s, no more, no less", 24000.0, total.toDouble(), 64.0)
    } finally {
      src.close()
    }
  }

  /** Records what the engine plays, paced like a real device (it blocks, as AudioTrack does). */
  private class PacedOutput : AudioOutput {
    override val sampleRate = 48000
    val left = ArrayList<Float>(48000 * 20)
    @Volatile var playing = false
    override fun write(interleaved: FloatArray, frames: Int): Int {
      synchronized(left) { for (i in 0 until frames) left += interleaved[2 * i] }
      Thread.sleep((frames * 1000L / 48000).coerceAtLeast(1) / 4) // 4x real time keeps the test short
      return frames
    }
    override fun play() { playing = true }
    override fun pause() { playing = false }
    override fun flush() {}
    override fun pendingFrames(): Long = 0
    override fun close() {}
  }

  @Test fun shuffledAdvanceOpensTheUnfinishedSongAndKeepsItsCarId() {
    val a = MediaHub.Song("local", "Local", "A", null, null, 2000, ready = true, source = "x:local")
    val b = MediaHub.Song("remote", "Remote", "B", null, null, 2000, ready = false,
      source = "https://archive.org/download/shuffle-test/remote.mp3")
    val local = wav("shuffle-local.wav", 440.0, 2.0)
    val requested = java.util.concurrent.CountDownLatch(1)
    val player = AtomicReference<EnginePlayer>()
    instr.runOnMainSync {
      val p = EnginePlayer(ctx, Looper.getMainLooper(), resolve = { if (it.id == a.id) local else null },
        lookup = { id -> if (id == "list|local") a else b }, output = PacedOutput(), manageFocus = false,
        stream = { song -> if (song.id == b.id) requested.countDown(); null })
      player.set(p)
      p.setMediaItems(listOf("list|local", "list|remote").map { MediaItem.Builder().setMediaId(it).build() }, 0, 0)
      p.shuffleModeEnabled = true
      p.prepare()
      p.play()
    }
    try {
      assertTrue("automatic shuffle requested the stream", requested.await(10, java.util.concurrent.TimeUnit.SECONDS))
      instr.runOnMainSync {
        val p = player.get()
        assertEquals("list|remote", p.currentMediaItem?.mediaId)
        assertEquals(listOf("list|local", "list|remote"), p.queueEntries().map { it.first })
      }
    } finally { instr.runOnMainSync { player.get().release() } }
  }

  @Test fun theServicePlayerPlaysAQueueToTheEndWithoutTheApp() {
    val songs = listOf(
      MediaHub.Song("s1", "One", "A", null, null, 2000, ready = true, source = "x:s1"),
      MediaHub.Song("s2", "Two (not on the phone)", "A", null, null, 2000, ready = true, source = "x:s2"),
      MediaHub.Song("s3", "Three", "A", null, null, 1000, ready = true, source = "x:s3"),
    )
    val files = mapOf("s1" to wav("q1.wav", 440.0, 2.0), "s3" to wav("q3.wav", 880.0, 1.0))
    val out = PacedOutput()
    val planner = BlendPlanner { _, _, _, _ -> BlendPlan(0.0, 0.0, TransitionStyle.CUT) }
    val player = AtomicReference<EnginePlayer>()
    instr.runOnMainSync {
      val p = EnginePlayer(
        ctx, Looper.getMainLooper(), planner,
        resolve = { files[it.id] },
        lookup = { id -> songs.firstOrNull { it.id == id } },
        output = out,
        manageFocus = false,
      )
      p.setMediaItems(songs.map { MediaItem.Builder().setMediaId(it.id).build() }, 0, 0)
      p.prepare()
      p.play()
      player.set(p)
    }
    val seen = ArrayList<String>()
    val deadline = System.currentTimeMillis() + 15_000
    var state = Player.STATE_IDLE
    while (System.currentTimeMillis() < deadline) {
      instr.runOnMainSync {
        state = player.get().playbackState
        val id = player.get().currentMediaItem?.mediaId
        if (id != null && seen.lastOrNull() != id) seen += id
      }
      if (state == Player.STATE_ENDED) break
      Thread.sleep(20)
    }
    instr.runOnMainSync { player.get().release() }
    assertEquals("reached the end", Player.STATE_ENDED, state)
    assertEquals("played 1 then 3, skipping the song that is not on the phone", listOf("s1", "s3"), seen)
    // The audio itself: 2 s of 440 Hz, then (after however long song 3 takes to open) 1 s of 880 Hz.
    val pcm = synchronized(out.left) { out.left.toFloatArray() }
    val onset = pcm.indexOfFirst { abs(it) > 0.01f }
    val last = pcm.indexOfLast { abs(it) > 0.01f }
    assertTrue("sound started", onset >= 0)
    val (hz1, _) = measure(pcm.copyOfRange(onset + 4800, onset + 4800 + 48000))
    val (hz3, _) = measure(pcm.copyOfRange(last - 36000, last - 12000))
    assertEquals("first song is the 440 Hz file", 440.0, hz1, 3.0)
    assertEquals("the last song is the 880 Hz file", 880.0, hz3, 3.0)
    val gap = (last - onset + 1) - 3 * 48000
    assertTrue("the whole of both songs played, nothing cut (gap ${gap} frames)", gap >= -64)
    assertTrue("no long silence between songs (gap ${gap} frames)", gap < 48000 / 2)
  }

  @Test fun aChosenSongOpensTheMomentItsDownloadLandsNotOnTheNextLook() {
    // DL-FAST-001: the song is chosen before its file exists. When the download says it landed, the
    // player opens it at once; before, it waited for its once-a-second look.
    val song = MediaHub.Song("w1", "Waiting", "A", null, null, 2000, ready = true, source = "x:w1")
    val file = wav("w1.wav", 440.0, 2.0)
    val held = java.util.concurrent.atomic.AtomicBoolean(false)
    val looks = java.util.concurrent.atomic.AtomicInteger(0)
    val listeners = java.util.concurrent.CopyOnWriteArrayList<(String) -> Unit>()
    val out = PacedOutput()
    val player = AtomicReference<EnginePlayer>()
    instr.runOnMainSync {
      val p = EnginePlayer(
        ctx, Looper.getMainLooper(),
        resolve = { looks.incrementAndGet(); if (held.get()) file else null },
        lookup = { id -> song.takeIf { it.id == id } },
        output = out,
        manageFocus = false,
        landed = { l -> listeners.add(l); { listeners.remove(l) } },
      )
      p.setMediaItems(listOf(MediaItem.Builder().setMediaId("w1").build()), 0, 0)
      p.prepare()
      p.play()
      player.set(p)
    }
    // Let it find the file missing and start waiting. Then land the file just after one of its looks,
    // the worst moment for a player that only looks: it would see it about a second later.
    Thread.sleep(1300)
    var before = Player.STATE_IDLE
    instr.runOnMainSync { before = player.get().playbackState }
    assertEquals("waits for the chosen song", Player.STATE_BUFFERING, before)
    val seen = looks.get()
    while (looks.get() == seen) Thread.sleep(1)
    Thread.sleep(20)
    held.set(true)
    val landedAt = System.nanoTime()
    listeners.forEach { it("x:w1") }
    var openedMs = -1L
    while ((System.nanoTime() - landedAt) / 1_000_000 < 3000) {
      var state = Player.STATE_IDLE
      instr.runOnMainSync { state = player.get().playbackState }
      if (state == Player.STATE_READY) { openedMs = (System.nanoTime() - landedAt) / 1_000_000; break }
      Thread.sleep(5)
    }
    instr.runOnMainSync { player.get().release() }
    android.util.Log.i("NativeEngineTest", "opened ${openedMs} ms after the file landed")
    assertTrue("opened at all ($openedMs ms)", openedMs >= 0)
    // Opening (decoding the start of the file) takes about 200 ms on the emulator; a look is 1000 ms away.
    assertTrue("opened within 500 ms of landing, not on the next look ($openedMs ms)", openedMs < 500)
    assertEquals("one listener while alive, none after release", 0, listeners.size)
  }

  @Test fun firstPlayOpensTheSongSelectedByANewLibraryWithoutAPageLoad() {
    val uri = wav("first-play-${java.util.UUID.randomUUID()}.wav", 440.0, 6.0)
    val song = MediaHub.Song("first", "First", "Fixture", null, null, 6000, ready = true, source = "x:first")
    val created = AtomicReference<EnginePlayer>()
    val opens = java.util.concurrent.atomic.AtomicInteger()
    val out = PacedOutput()
    try {
      instr.runOnMainSync {
        val p = EnginePlayer(ctx, Looper.getMainLooper(), resolve = { opens.incrementAndGet(); uri },
          output = out, manageFocus = false)
        created.set(p)
        p.page = object : EnginePlayer.Page {
          override val live = true
          override fun command(cmd: org.json.JSONObject) {}
          override fun state(json: org.json.JSONObject) {}
        }
        p.libraryChanged(listOf(song), false, Player.REPEAT_MODE_OFF)
        assertEquals(song.id, p.currentMediaItem?.mediaId)
        assertTrue("no autoplay on first discovery", !p.playWhenReady)
        p.pagePlay(true)
        p.pagePlay(false)
        p.pagePlay(true)
      }
      val deadline = android.os.SystemClock.elapsedRealtime() + 3000
      fun heard() = synchronized(out.left) { out.left.any { abs(it) > 0.01f } }
      while (!heard() && android.os.SystemClock.elapsedRealtime() < deadline) Thread.sleep(10)
      assertTrue("Play on the initial selection must produce PCM", heard())
      assertEquals("resume while opening keeps one decoder", 1, opens.get())
    } finally {
      instr.runOnMainSync { created.get()?.release() }
      File(uri.path!!).delete()
    }
  }

  /** A real local WAV, with the resolver deliberately held across duplicate page loads and a seek. */
  @Test fun cachedLoadStartsPcmOnceAndKeepsASeekMadeWhileOpening() {
    val uri = wav("cached-start-${java.util.UUID.randomUUID()}.wav", 997.0, 12.0)
    val song = MediaHub.Song("cached-start", "Cached", "Fixture", null, null, 12000, ready = true, source = "x:cached-start")
    val entered = java.util.concurrent.CountDownLatch(1)
    val release = java.util.concurrent.CountDownLatch(1)
    val opens = java.util.concurrent.atomic.AtomicInteger()
    val out = PacedOutput()
    lateinit var p: EnginePlayer
    val created = AtomicReference<EnginePlayer>()
    try {
      instr.runOnMainSync {
        p = EnginePlayer(ctx, Looper.getMainLooper(), resolve = {
          opens.incrementAndGet(); entered.countDown()
          check(release.await(5, java.util.concurrent.TimeUnit.SECONDS))
          uri
        }, stream = { error("a held local file must not stream") }, output = out, manageFocus = false)
        created.set(p)
        p.pageLoad(song, song.id, 0, true, 0)
      }
      assertTrue("local open started", entered.await(3, java.util.concurrent.TimeUnit.SECONDS))
      var generation = 0
      val gen = EnginePlayer::class.java.getDeclaredField("loadGeneration").apply { isAccessible = true }
      instr.runOnMainSync {
        generation = gen.getInt(p)
        p.pageSeek(3500)
        repeat(8) { p.pageLoad(song, song.id, 0, true, 0) }
        assertEquals("duplicate loads keep the decoder generation", generation, gen.getInt(p))
      }
      val start = android.os.SystemClock.elapsedRealtime()
      release.countDown()
      var firstPcmMs = -1L
      val deadline = start + 3000
      while (android.os.SystemClock.elapsedRealtime() < deadline) {
        if (synchronized(out.left) { out.left.any { abs(it) > 0.01f } }) {
          firstPcmMs = android.os.SystemClock.elapsedRealtime() - start; break
        }
        Thread.sleep(5)
      }
      android.util.Log.i("NativeEngineTest", "cached local file release-to-first-PCM=${firstPcmMs}ms")
      assertTrue("actual decoded PCM within 750ms, got $firstPcmMs", firstPcmMs in 0..749)
      instr.runOnMainSync {
        assertEquals(1, opens.get())
        assertEquals(generation, gen.getInt(p))
        assertTrue("opening did not reset the pending seek: ${p.currentPosition}", p.currentPosition >= 3500)
      }
    } finally {
      release.countDown()
      instr.runOnMainSync { created.get()?.release() }
      File(uri.path!!).delete()
    }
  }

  @Test fun waitingSongMetadataDoesNotRestartItsStreamOrLoseItsPendingSeek() {
    val uri = wav("waiting-echo-${java.util.UUID.randomUUID()}.wav", 440.0, 12.0)
    val song = MediaHub.Song("waiting-echo", "Waiting", "Fixture", null, null, 12000, ready = false,
      source = "https://music.youtube.com/watch?v=latency0001")
    val held = java.util.concurrent.atomic.AtomicBoolean(false)
    val calls = java.util.concurrent.atomic.AtomicInteger()
    val streamEntered = java.util.concurrent.CountDownLatch(1)
    val releaseStream = java.util.concurrent.CountDownLatch(1)
    val listeners = java.util.concurrent.CopyOnWriteArrayList<(String) -> Unit>()
    val created = AtomicReference<EnginePlayer>()
    val out = PacedOutput()
    try {
      instr.runOnMainSync {
        val p = EnginePlayer(ctx, Looper.getMainLooper(), resolve = { if (held.get()) uri else null },
          stream = { calls.incrementAndGet(); streamEntered.countDown(); releaseStream.await(5, java.util.concurrent.TimeUnit.SECONDS); null },
          landed = { l -> listeners.add(l); { listeners.remove(l) } }, output = out, manageFocus = false)
        created.set(p); p.pageLoad(song, song.id, 0, true, 0)
      }
      assertTrue("initial stream lookup started", streamEntered.await(3, java.util.concurrent.TimeUnit.SECONDS))
      val gen = EnginePlayer::class.java.getDeclaredField("loadGeneration").apply { isAccessible = true }
      instr.runOnMainSync {
        val p = created.get()
        val before = gen.getInt(p)
        p.pageSeek(4000)
        repeat(8) { p.pageLoad(song, song.id, 0, true, 0) }
        assertEquals("waiting metadata keeps the stream's generation", before, gen.getInt(p))
      }
      held.set(true); listeners.forEach { it(song.source!!) }
      val start = android.os.SystemClock.elapsedRealtime()
      var ready = false
      while (android.os.SystemClock.elapsedRealtime() - start < 3000) {
        instr.runOnMainSync { ready = created.get().playbackState == Player.STATE_READY && created.get().currentPosition >= 4000 }
        if (ready) break
        Thread.sleep(5)
      }
      assertTrue("file landing preserved the latest pending seek", ready)
      assertEquals("metadata did not launch another source lookup", 1, calls.get())
      assertTrue("real file PCM was rendered", synchronized(out.left) { out.left.any { abs(it) > 0.01f } })
    } finally {
      releaseStream.countDown()
      instr.runOnMainSync { created.get()?.release() }
      File(uri.path!!).delete()
    }
  }

  @Test fun rapidCarPressesSurviveSameSongEchoesAndRejectLatePageLoads() {
    val uri = wav("rapid-car-${java.util.UUID.randomUUID()}.wav", 440.0, 12.0)
    val songs = (1..3).map { i -> MediaHub.Song("rapid-$i", "Song $i", "Fixture", null, null, 12000, ready = true, source = "x:$i") }
    val commands = mutableListOf<String>()
    val created = AtomicReference<EnginePlayer>()
    try {
      instr.runOnMainSync {
        val p = EnginePlayer(ctx, Looper.getMainLooper(), resolve = { uri },
          lookup = { id -> songs.find { it.id == id } }, output = PacedOutput(), manageFocus = false)
        created.set(p)
        p.setMediaItems(songs.map { MediaItem.Builder().setMediaId(it.id).build() }, 0, 0)
        p.page = object : EnginePlayer.Page {
          override val live = true
          override fun command(cmd: org.json.JSONObject) { commands.add(cmd.optString("type")) }
          override fun state(json: org.json.JSONObject) {}
        }
        p.seekToNextMediaItem(); p.seekToNextMediaItem()
        // This is not an answer, and used to cancel the last fallback via pageLoads/queue.version.
        p.pageLoad(songs[0], songs[0].id, 0, false, p.rev)
      }
      val start = android.os.SystemClock.elapsedRealtime()
      var reached = false
      while (android.os.SystemClock.elapsedRealtime() - start < 4000) {
        instr.runOnMainSync { reached = created.get().currentMediaItem?.mediaId == songs[2].id }
        if (reached) break
        Thread.sleep(10)
      }
      instr.runOnMainSync {
        val p = created.get()
        assertTrue("both rapid presses moved one song each", reached)
        assertEquals(listOf("next", "next"), commands)
        assertEquals("native advances are recorded exactly once per press", 2, p.pending().length())
        p.pageLoad(songs[1], songs[1].id, 0, true, 0)
        assertEquals("late response cannot undo the native fallback", songs[2].id, p.currentMediaItem?.mediaId)
        p.pageLoad(songs[2], songs[2].id, 0, true, 0)
        assertTrue("a stale same-song echo cannot resume paused playback", !p.playWhenReady)
      }
    } finally {
      instr.runOnMainSync { created.get()?.release() }
      File(uri.path!!).delete()
    }
  }

  /** A blocked speculative open cannot sit ahead of a chosen, already-held local song. */
  @Test fun aBlockedNextPreparationCannotDelayATappedCachedFile() {
    val uri = wav("cached-priority-${java.util.UUID.randomUUID()}.wav", 660.0, 12.0)
    val a = MediaHub.Song("priority-a", "Current", "Fixture", null, null, 12000, ready = true, source = "x:a")
    val b = a.copy(id = "priority-b", source = "x:b")
    val c = a.copy(id = "priority-c", source = "x:c")
    val nextEntered = java.util.concurrent.CountDownLatch(1)
    val unblock = java.util.concurrent.CountDownLatch(1)
    val out = PacedOutput()
    lateinit var p: EnginePlayer
    val created = AtomicReference<EnginePlayer>()
    try {
      instr.runOnMainSync {
        p = EnginePlayer(ctx, Looper.getMainLooper(), resolve = {
          if (it.id == b.id) {
            nextEntered.countDown(); check(unblock.await(5, java.util.concurrent.TimeUnit.SECONDS))
          }
          uri
        }, lookup = { id -> listOf(a, b, c).find { it.id == id } }, output = out, manageFocus = false)
        created.set(p)
        p.pageLoad(a, a.id, 0, true, 0)
        p.pageCue(b)
      }
      assertTrue("speculative next open reached", nextEntered.await(3, java.util.concurrent.TimeUnit.SECONDS))
      val start = android.os.SystemClock.elapsedRealtime()
      instr.runOnMainSync { p.pageLoad(c, c.id, 0, true, 0) }
      var openedMs = -1L
      while (android.os.SystemClock.elapsedRealtime() - start < 2500) {
        var ready = false
        instr.runOnMainSync { ready = p.currentMediaItem?.mediaId == c.id && p.playbackState == Player.STATE_READY && p.currentPosition > 0 }
        if (ready) { openedMs = android.os.SystemClock.elapsedRealtime() - start; break }
        Thread.sleep(5)
      }
      android.util.Log.i("NativeEngineTest", "cached tap despite blocked prepare=${openedMs}ms")
      assertTrue("cached tap did not wait for the blocked preparation: $openedMs", openedMs in 0..749)
      assertEquals("preparation still blocked at the assertion", 1L, unblock.count)
    } finally {
      unblock.countDown()
      instr.runOnMainSync { created.get()?.release() }
      File(uri.path!!).delete()
    }
  }

  @Test fun servicePlayerWaitsForDecoderEndThenFadesNextFromZeroDespiteLegacyCues() = assertServiceCompletionHandoff(60)

  @Test fun servicePlayerPreparesNextSilentlyAndHandsOverAtEndWithMixerOff() = assertServiceCompletionHandoff(0)

  private fun assertServiceCompletionHandoff(mix: Int) {
    // Real EnginePlayer queue/opener/analyst/decoder/output: a blocked next-file open must never
    // steal main metadata, and malicious legacy planners/cues must never shorten the original.
    val songs = listOf(
      MediaHub.Song("dj-a", "Outgoing", "A", null, null, 8000, ready = true, source = "x:dj-a"),
      MediaHub.Song("dj-b", "Incoming", "B", null, null, 4000, ready = true, source = "x:dj-b"),
    )
    val files = mapOf("dj-a" to wav("dj-a.wav", 440.0, 8.0), "dj-b" to wav("dj-b.wav", 660.0, 4.0))
    val nextOpening = java.util.concurrent.CountDownLatch(1)
    val releaseNext = java.util.concurrent.CountDownLatch(1)
    val planned = java.util.concurrent.atomic.AtomicInteger()
    val out = PacedOutput()
    val player = AtomicReference<EnginePlayer>()
    instr.runOnMainSync {
      val p = EnginePlayer(ctx, Looper.getMainLooper(),
        planner = BlendPlanner { _, _, _, _ -> planned.incrementAndGet(); BlendPlan(1.0, 1.0, TransitionStyle.BLEND) },
        cuePlanner = CuePlanner { _, _, _, _, _, _ ->
          planned.incrementAndGet()
          BlendPlan(1.0, 1.0, TransitionStyle.BASS_SWAP, endAt = 2.0, inStart = 0.5, rate = 0.94)
        },
        measure = { uri ->
          val duration = if (uri.lastPathSegment == "dj-a.wav") 8.0 else 4.0
          TrackCues(duration, 0.5, 2.0, 1.0, null, null)
        },
        resolve = {
          if (it.id == "dj-b") {
            nextOpening.countDown()
            check(releaseNext.await(5, java.util.concurrent.TimeUnit.SECONDS)) { "next opener was not released" }
          }
          files[it.id]
        },
        lookup = { id -> songs.firstOrNull { it.id == id } },
        output = out, manageFocus = false,
      )
      p.setMix(mix); p.setPlayThrough(50)
      p.setMediaItems(songs.map { MediaItem.Builder().setMediaId(it.id).build() }, 0, 0)
      p.prepare(); p.play(); player.set(p)
    }
    val seen = ArrayList<String>()
    var firstIncomingFrame = -1
    var state = Player.STATE_IDLE
    var events = org.json.JSONArray()
    try {
      assertTrue("next prepares even with mixer off", nextOpening.await(5, java.util.concurrent.TimeUnit.SECONDS))
      instr.runOnMainSync {
        assertEquals("preparing next cannot replace main metadata", "dj-a", player.get().currentMediaItem?.mediaId)
        assertEquals("page main matches live source", "dj-a", player.get().snapshotForPage().getString("id"))
      }
      releaseNext.countDown()
      val deadline = System.currentTimeMillis() + 20_000
      while (System.currentTimeMillis() < deadline) {
        instr.runOnMainSync {
          state = player.get().playbackState
          val id = player.get().currentMediaItem?.mediaId
          if (id != null && seen.lastOrNull() != id) seen += id
          if (id == "dj-b" && firstIncomingFrame < 0) firstIncomingFrame = synchronized(out.left) { out.left.size }
          if (id == "dj-b") assertEquals("page and native metadata agree", id, player.get().snapshotForPage().getString("id"))
          events = player.get().pending()
        }
        if (state == Player.STATE_ENDED) break
        Thread.sleep(5)
      }
    } finally {
      releaseNext.countDown()
      instr.runOnMainSync { player.get().release() }
    }
    assertEquals("finished both full songs", Player.STATE_ENDED, state)
    assertTrue("main changes only after original PCM (allow one queued output chunk): $firstIncomingFrame", firstIncomingFrame >= 8 * 48000 - 1024)
    assertEquals(listOf("dj-a", "dj-b"), seen)
    assertEquals("legacy overlap planners cannot drive live playback", 0, planned.get())
    assertTrue("handoff records complete original", events.getJSONObject(0).getJSONObject("from").getLong("heardMs") >= 8000)
    val pcm = synchronized(out.left) { out.left.toFloatArray() }
    val onset = pcm.indexOfFirst { abs(it) > 0.01f }
    assertTrue("first song was audible", onset >= 0)
    val (aHz, aRms) = measure(pcm.copyOfRange(onset + 48000, onset + 48000 * 2))
    val (tailHz, tailRms) = measure(pcm.copyOfRange(onset + (7.6 * 48000).toInt(), onset + (7.95 * 48000).toInt()))
    val (bHz, _) = measure(pcm.copyOfRange(onset + 48000 * 9, onset + 48000 * 10))
    assertEquals(440.0, aHz, 3.0); assertEquals("original tail is still the original", 440.0, tailHz, 3.0)
    assertTrue("original tail is not faded", tailRms > aRms * 0.95)
    assertEquals(660.0, bHz, 3.0)
    val end = pcm.indexOfLast { abs(it) > 0.01f }
    val playedSeconds = (end - onset) / 48000.0
    assertTrue("all 8 + 4 seconds, with no original-song overlap: $playedSeconds", playedSeconds in 11.98..12.4)
  }
}
