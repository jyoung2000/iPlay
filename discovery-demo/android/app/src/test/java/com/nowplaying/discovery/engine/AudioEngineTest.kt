package com.nowplaying.discovery.engine

import com.nowplaying.discovery.dsp.TransitionStyle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The engine's behaviour, not its DSP (DspParityTest covers that): when a blend starts, that the
 * incoming song is never restarted when it is promoted, repeat-one, the mixer off, seeking, and that
 * every frame rendered reaches the output. Synthetic sources and a stand-in planner keep it exact.
 */
class AudioEngineTest {
  @Test fun pausedDoesNotImplyReadyAndResumeChecksTheSelectedDecoder() {
    val (eng, _, _) = engine()
    var primed = false
    var failed = false
    val source = object : PcmSource by Tone(440.0, 5.0) {
      override val ready get() = primed
      override val error get() = if (failed) IllegalStateException() else null
    }
    eng.load("paused",source,play=false)
    eng.renderQuanta(2)
    assertFalse(eng.snapshot.buffering)
    assertFalse(eng.canResume("paused"))
    primed = true
    assertTrue(eng.canResume("paused"))
    assertFalse(eng.canResume("other"))
    failed = true
    assertFalse(eng.canResume("paused"))
    eng.load("new",Tone(330.0, 5.0),play=false)
    eng.renderQuanta(2)
    assertTrue(eng.canResume("new"))
    assertFalse(eng.canResume("paused"))
    eng.close()
    assertFalse(eng.canResume("new"))
  }

  @Test fun previousReusesOnlyTheLastLocalRecordingAndOnlyOnce() {
    val (eng, _, _) = engine()
    val a = Tone(440.0, 5.0)
    val b = Tone(660.0, 5.0)
    eng.load("a", a, localSource = "file-a")
    eng.setNext("b", b, localSource = "file-b")
    eng.renderQuanta(8)
    eng.playPrepared("b", true, "file-b") { assertTrue(it) }
    eng.renderQuanta(8)
    assertEquals(null, eng.takePrevious("a", "replacement"))
    assertEquals(null, eng.takePrevious("other", "file-a"))
    assertEquals(a, eng.takePrevious("a", "file-a"))
    assertEquals(0L, a.positionFrames)
    assertEquals(null, eng.takePrevious("a", "file-a"))
    eng.load("a", a, localSource = "file-a")
    eng.renderQuanta(8)
    assertTrue(a.positionFrames > 0)
    assertFalse(b.closed)
    eng.close()
    assertTrue(a.closed && b.closed)
  }

  @Test fun keepsOnlyOneBackTrackAndNeverRetainsStreams() {
    val (eng, _, _) = engine()
    val a = Tone(440.0, 5.0)
    val b = Tone(660.0, 5.0)
    val c = Tone(880.0, 5.0)
    eng.load("a", a, localSource = "a1")
    eng.load("b", b, localSource = "b1")
    eng.load("stream", c)
    eng.renderQuanta(8)
    assertTrue(a.closed)
    eng.load("d", Tone(220.0, 5.0), localSource = "d1")
    eng.renderQuanta(8)
    assertTrue(b.closed && c.closed)
    eng.close()
  }

  @Test fun signalsOneStartUponFirstOutputAndNeverForAPausedOrStarvedDeck() {
    val starts = mutableListOf<String>()
    val eng = AudioEngine(Capture(), planner, object : AudioEngine.Listener {
      override fun onStarted(key: String) { starts += key }
    })
    var dry = true
    val a = Tone(440.0, 5.0)
    val delayed = object : PcmSource by a {
      override val ready get() = !dry
      override fun read(dst: Array<FloatArray>, offset: Int, frames: Int) = if (dry) 0 else a.read(dst, offset, frames)
    }
    eng.load("a", delayed, play = false)
    eng.renderQuanta(2)
    eng.play()
    eng.renderQuanta(2)
    assertTrue(starts.isEmpty())
    dry = false
    eng.renderQuanta(20)
    eng.setNext("b", Tone(660.0, 5.0))
    eng.playPrepared("b", true) { assertTrue(it) }
    eng.renderQuanta(20)
    assertEquals(listOf("a", "b"), starts)
    eng.close()
  }

  @Test fun supersededPromotionCannotReplaceTheSoundingDeckDuringAnOutputWrite() {
    val (eng, _, _) = engine()
    val current = Tone(440.0, 5.0)
    val next = Tone(660.0, 5.0)
    eng.load("old", current)
    eng.setNext("skipped", next)
    eng.renderQuanta(2)
    val before = current.positionFrames
    var selected = true
    var accepted: Boolean? = null
    eng.playPrepared("skipped", true, stillSelected = { selected }) { accepted = it }
    selected = false
    eng.renderQuanta(2)
    assertEquals(false, accepted)
    assertEquals("old", eng.snapshot.key)
    assertTrue(current.positionFrames > before)
    assertEquals(0L, next.positionFrames)
    eng.close()
  }

  @Test fun manualNextReusesOnlyTheRequestedDeck() {
    val (eng, _, _) = engine()
    val current = Tone(440.0, 5.0)
    val next = Tone(660.0, 5.0)
    val replies = mutableListOf<Boolean>()
    eng.load("old", current)
    eng.setNext("new", next, localSource = "file-new")
    eng.playPrepared("new", true, "stale-link") { replies.add(it) }
    eng.playPrepared("unrelated", true, "file-new") { replies.add(it) }
    eng.renderQuanta(2)
    assertEquals("old", eng.snapshot.key)
    eng.playPrepared("new", true, "file-new") { replies.add(it) }
    eng.renderQuanta(2)
    assertEquals("new", eng.snapshot.key)
    assertEquals(listOf(false, false, true), replies)
    assertTrue(current.closed)
    assertFalse(next.closed)
    assertTrue(next.positionFrames > 0)
    eng.close()
    assertTrue(next.closed)
  }

  /** A tone of known length; reports exactly what it was asked for, like a fully buffered song. */
  private class Tone(val hz: Double, seconds: Double, val amp: Double = 0.3) : PcmSource {
    override val durationFrames = (seconds * 48000).toLong()
    override var positionFrames = 0L
    override val ready get() = true
    override val ended get() = positionFrames >= durationFrames
    override val error: Throwable? = null
    var seeks = mutableListOf<Long>()
    var closed = false
    override fun read(dst: Array<FloatArray>, offset: Int, frames: Int): Int {
      val n = min(frames.toLong(), durationFrames - positionFrames).toInt().coerceAtLeast(0)
      for (i in 0 until n) {
        val v = (amp * sin(2 * PI * hz * (positionFrames + i) / 48000.0)).toFloat()
        dst[0][offset + i] = v
        dst[1][offset + i] = v
      }
      positionFrames += n
      return n
    }
    override fun seekTo(frame: Long) { seeks += frame; positionFrames = frame.coerceIn(0, durationFrames) }
    override fun close() { closed = true }
  }

  /** A song whose decoder can be made to run dry, as a stalled network read does (STUTTER-FREE-001). */
  private class Interruptible(private val tone: Tone) : PcmSource by tone {
    var dry = false
    override val ready: Boolean get() = !dry
    override fun read(dst: Array<FloatArray>, offset: Int, frames: Int): Int =
      if (dry) 0 else tone.read(dst, offset, frames)
  }

  /**
   * The written audio is the song, unbroken: every frame the source gave was written exactly once
   * (so nothing was dropped or replayed), and no silence was spliced into the music. The engine's
   * own gain ramp scales the opening frames, so the check is on frame counts and on silence, not on
   * absolute levels.
   */
  private fun assertContinuous(out: Capture, consumed: Long) {
    // The engine writes whole quanta, so "as many frames written as the source gave" is exactly the
    // no-silence rule: a padded or silent quantum would write frames the song never supplied, and a
    // skip would leave frames unwritten.
    assertEquals("frames written", consumed, out.left.size.toLong())
    // And what was written is the music, not a quiet run: the resumed tail carries the tone.
    val tail = out.left.takeLast(512)
    assertTrue("the resumed audio is audible", tail.maxOf { abs(it) } > 0.05)
  }

  private class Capture(private val cap: Int = Int.MAX_VALUE) : AudioOutput {
    override val sampleRate = 48000
    val left = ArrayList<Float>()
    var playing = false
    var flushes = 0
    var writes = 0
    /** Accepts at most [cap] frames per call, as a real output does when its buffer is nearly full. */
    override fun write(interleaved: FloatArray, frames: Int): Int {
      val n = min(cap, frames)
      writes++
      for (i in 0 until n) left += interleaved[2 * i]
      return n
    }
    override fun play() { playing = true }
    override fun pause() { playing = false; pausedWithPending += pending }
    override fun flush() { flushes++; lostToFlush += pending; pending = 0 }
    /** FULL-END-001: frames written and not heard yet, as the test sets it; a flush or a pause before they are heard loses them. */
    var pending = 0L
    var lostToFlush = 0L
    var pausedWithPending = 0L
    override fun pendingFrames() = pending
    override fun close() {}
  }

  private class Events : AudioEngine.Listener {
    val log = mutableListOf<String>()
    var blendSeconds = 0.0
    var onAdvance: () -> Unit = {}
    val heard = mutableListOf<AudioEngine.Heard>()
    override fun onEnded(key: String, heard: AudioEngine.Heard) { log += "ended:$key"; this.heard += heard }
    override fun onAdvanced(key: String, outgoing: AudioEngine.Heard) { log += "advanced:$key"; heard += outgoing; onAdvance() }
    override fun onRepeated(key: String, heard: AudioEngine.Heard) { log += "repeated:$key"; this.heard += heard }
    override fun onBlendStarted(key: String, seconds: Double, style: TransitionStyle) { log += "blend:$key:${style.id}"; blendSeconds = seconds }
    var planned: BlendPlan? = null
    override fun onBlendPlanned(key: String, plan: BlendPlan) { planned = plan }
  }

  /** Stand-in for mixPlan: blend the last 5% of the outgoing song, at most 1 s, starting at the play-through point. */
  private val planner = BlendPlanner { slider, out, _, minPlayed ->
    if (slider <= 0 || !out.isFinite()) BlendPlan(0.0, Double.POSITIVE_INFINITY, TransitionStyle.CUT)
    else {
      val start = out * minPlayed
      BlendPlan(min(1.0, out - start), start, TransitionStyle.BLEND)
    }
  }

  private fun engine(events: Events = Events(), out: Capture = Capture()) = Triple(AudioEngine(out, planner, events), events, out)
  private fun quantaFor(seconds: Double) = (seconds * 48000 / 128).toInt()

  /** RMS of the captured left channel over [from, to) seconds, and its correlation with a pure tone. */
  private fun rms(out: Capture, from: Double, to: Double): Double {
    val a = (from * 48000).toInt(); val b = min((to * 48000).toInt(), out.left.size)
    var s = 0.0
    for (i in a until b) s += out.left[i].toDouble() * out.left[i]
    return sqrt(s / max(1, b - a))
  }

  private fun toneLevel(out: Capture, hz: Double, from: Double, to: Double): Double {
    val a = (from * 48000).toInt(); val b = min((to * 48000).toInt(), out.left.size)
    var re = 0.0; var im = 0.0
    for (i in a until b) {
      val w = 2 * PI * hz * i / 48000.0
      re += out.left[i] * kotlin.math.cos(w); im += out.left[i] * sin(w)
    }
    return 2 * sqrt(re * re + im * im) / max(1, b - a)
  }

  @Test fun legacyPlayThroughAndEarlyCuePlanCannotStartTheNextSongBeforeDecoderEnd() {
    val plan = BlendPlan(1.0, 1.0, TransitionStyle.BLEND, endAt = 2.0, inStart = 0.5, rate = 0.96, beat = BeatFit.LOCKED)
    val (eng, ev, out) = cued(plan)
    val a = Tone(440.0, 10.0); val b = Tone(660.0, 10.0)
    eng.setMix(50)
    eng.setPlayThrough(50)
    eng.load("a", a)
    eng.setNext("b", b)
    eng.setCues("a", TrackCues(10.0, 0.0, 2.0, 1.0, null, null))
    eng.renderQuanta(quantaFor(9.9))
    assertEquals("the actual source remains primary", "a", eng.snapshot.key)
    assertTrue("no pre-end transition: ${ev.log}", ev.log.isEmpty())
    assertEquals("no incoming frames skipped or read", 0L, b.positionFrames)
    assertTrue("no cue seek before completion", b.seeks.isEmpty())
    assertTrue("original tail stays at full level", toneLevel(out, 440.0, 9.0, 9.8) > 0.25)
    assertTrue("no incoming audio over original", toneLevel(out, 660.0, 9.0, 9.8) < 0.01)
  }

  @Test fun aSongPlaysToTheEndAndTheControllerIsToldOnce() {
    val (eng, ev, out) = engine()
    eng.load("one", Tone(440.0, 2.0))
    eng.renderQuanta(quantaFor(3.0))
    assertEquals(listOf("ended:one"), ev.log)
    assertEquals("the whole song was heard", listOf(AudioEngine.Heard("one", 96000, 96000)), ev.heard)
    assertFalse("stops after the end", eng.snapshot.playing)
    assertFalse("output paused", out.playing)
    // Every frame of the song (plus the quantum it ended in) reached the output, and it was audible.
    assertTrue(out.left.size >= 96000 && out.left.size < 96000 + 128 * AudioEngine.CHUNK_QUANTA)
    assertTrue("audible", rms(out, 0.5, 1.5) > 0.1)
  }

  /**
   * FULL-END-001 (owner, 2026-11-22): "for some reason songs do not finish their last second, ensure songs can play
   * 100% by default on platforms". The end of the decoder is not the end of the sound: the output still holds the last
   * quarter second or more. Pausing and telling the controller at once let the next song's load flush it away.
   */
  @Test fun theEndIsNotReportedUntilTheOutputHasPlayedTheLastFrames() {
    val (eng, ev, out) = engine()
    eng.load("one", Tone(440.0, 1.0))
    eng.renderQuanta(1) // the load itself flushes the output
    out.pending = 12288 // the output's buffer: 256 ms written and not heard yet
    eng.renderQuanta(quantaFor(2.0))
    assertEquals("not ended while the tail is still to be heard", emptyList<String>(), ev.log)
    assertTrue("still playing the tail", out.playing)
    assertTrue("the engine says so too", eng.snapshot.playing)
    assertEquals("nothing was paused away", 0L, out.pausedWithPending)
    val written = out.left.size
    eng.renderQuanta(quantaFor(0.5))
    assertEquals("no silence is piled on while it waits", written, out.left.size)
    out.pending = 0 // the listener has now heard every frame
    eng.renderQuanta(1)
    assertEquals(listOf("ended:one"), ev.log)
    assertEquals(listOf(AudioEngine.Heard("one", 48000, 48000)), ev.heard)
    assertFalse(out.playing)
    eng.load("two", Tone(660.0, 1.0))
    eng.renderQuanta(1)
    assertEquals("the next song's load had nothing of the last one to throw away", 0L, out.lostToFlush)
  }

  /**
   * STUTTER-FREE-002: an output takes only what fits, so a chunk can be accepted in pieces. The engine
   * ignored the accepted count and moved on, dropping the rest of the chunk: an audible skip roughly
   * every chunk, and the song ended early because frames it had rendered were never heard.
   */
  @Test fun aChunkTheOutputTakesInPiecesIsWrittenWholeNotDropped() {
    val out = Capture(cap = 200) // under one 1024-frame chunk, so every chunk needs several writes
    val (eng, ev, _) = engine(out = out)
    eng.load("one", Tone(440.0, 2.0))
    eng.renderQuanta(quantaFor(3.0))
    // Every rendered frame reached the output. Note the engine's own accounting cannot see this: it
    // reports the song fully heard either way, which is why the drop was inaudible to the tests.
    // The limiter delays its input by 6 ms. Exactly 96000 frames of music
    // must follow that latency, including the tail after the decoder ends.
    val delay = 288
    assertTrue(out.left.take(delay).all { it == 0f })
    assertEquals("no frames dropped", 96000L, out.left.size.toLong() - delay)
    assertTrue("the delayed last samples reached the output", out.left.takeLast(32).any { abs(it) > 0.01f })
    assertTrue("the chunk was taken in pieces, so the retry is what carried it", out.writes > 96000 / 200)
    // And what arrived is continuous music: a missing piece of every chunk would still look loud in
    // RMS, so check the 440 Hz line survives from start to end.
    assertTrue("continuous tone at the start", toneLevel(out, 440.0, 0.1, 0.6) > 0.25)
    assertTrue("continuous tone at the end", toneLevel(out, 440.0, 1.4, 1.9) > 0.25)
    assertEquals(listOf("ended:one"), ev.log)
    assertEquals("the whole song was heard", listOf(AudioEngine.Heard("one", 96000, 96000)), ev.heard)
  }

  @Test fun anOutputThatNeverEmptiesCannotHoldTheEndForEver() {
    var now = 0L
    val ev = Events(); val out = Capture()
    val eng = AudioEngine(out, planner, ev, clock = { now })
    eng.load("one", Tone(440.0, 1.0))
    eng.renderQuanta(1)
    out.pending = 12288
    eng.renderQuanta(quantaFor(2.0))
    assertEquals(emptyList<String>(), ev.log)
    now += 4_000_000_000L // far past 256 ms and its margin
    eng.renderQuanta(1)
    assertEquals(listOf("ended:one"), ev.log)
  }

  @Test fun aSeekBackWhileTheTailPlaysKeepsTheSongGoing() {
    val (eng, ev, out) = engine()
    eng.load("one", Tone(440.0, 1.0))
    eng.renderQuanta(1)
    out.pending = 12288
    eng.renderQuanta(quantaFor(2.0))
    eng.seekTo(0)
    out.pending = 0
    eng.renderQuanta(quantaFor(0.25))
    assertEquals("the song was sent back, so it has not ended", emptyList<String>(), ev.log)
    assertTrue(eng.snapshot.playing)
    eng.renderQuanta(quantaFor(2.0))
    assertEquals(listOf("ended:one"), ev.log)
  }

  @Test fun repeatOneReplaysTheSongAndNeverBlends() {
    val (eng, ev, _) = engine()
    val a = Tone(440.0, 2.0)
    eng.setMix(100)
    eng.setRepeatOne(true)
    eng.load("a", a)
    eng.setNext("b", Tone(660.0, 2.0))
    eng.renderQuanta(quantaFor(2.1))
    assertEquals(listOf("repeated:a"), ev.log)
    assertTrue(eng.snapshot.playing)
    assertTrue("restarted near the top: ${a.positionFrames}", a.positionFrames < 48000 * 0.2)
  }

  @Test fun pausedRendersNothing() {
    val (eng, _, out) = engine()
    eng.load("a", Tone(440.0, 5.0), play = false)
    eng.renderQuanta(100)
    assertEquals(0, out.left.size)
    eng.play()
    eng.renderQuanta(8)
    assertEquals(1024, out.left.size)
  }

  @Test fun aSkippedStretchIsNotCountedAsHeard() {
    val (eng, ev, _) = engine()
    eng.load("a", Tone(440.0, 4.0))
    eng.renderQuanta(quantaFor(1.0))
    eng.seekTo(3 * 48000)
    eng.renderQuanta(quantaFor(1.5))
    assertEquals(listOf("ended:a"), ev.log)
    val h = ev.heard.single()
    assertEquals("heard = 1 s before the seek + the last 1 s, not 4 s", 2.0 * 48000, h.heardFrames.toDouble(), 2.0 * 128)
    assertEquals(4L * 48000, h.durationFrames)
  }

  /** A stand-in for the cue planner: whatever plan the test wants, for a song whose cues are known. */
  private fun cued(plan: BlendPlan, events: Events = Events(), out: Capture = Capture()): Triple<AudioEngine, Events, Capture> {
    val cuePlanner = CuePlanner { slider, _, _, _, _, _ -> if (slider <= 0) BlendPlan(0.0, Double.POSITIVE_INFINITY, TransitionStyle.CUT) else plan }
    return Triple(AudioEngine(out, planner, events, cuePlanner = cuePlanner), events, out)
  }
  private val anyCues = TrackCues(10.0, 0.0, 10.0, 10.0, null, null)

  @Test fun measuredDjMovesTheBassOnTheGridAndIntensityDoesNotSetTheLength() {
    val a = TrackCues(200.0, 0.0, 200.0, 200.0, null, BeatGrid(120.0, 0.0, 2.0))
    val b = TrackCues(180.0, 0.0, 180.0, 180.0, BeatGrid(119.0, 0.0, 2.0), null)
    val quiet = djPlan(5, 200.0, 180.0, a, b)!!
    val vivid = djPlan(100, 200.0, 180.0, a, b)!!
    assertEquals(TransitionStyle.BLEND, quiet.style)
    assertEquals(TransitionStyle.FILTER, vivid.style)
    assertEquals(8.0, vivid.seconds, 1e-6)
    assertEquals(quiet.seconds, vivid.seconds, 1e-6)
    assertEquals(BeatFit.LOCKED, vivid.beat)
    assertEquals(120.0 / 119, vivid.rate, 1e-6)
    assertEquals(4.0, vivid.swapAt!! + vivid.swapSeconds / 2, 1e-6)
    assertTrue(djPlan(100, 200.0, 180.0, a, b.copy(head = BeatGrid(91.0, 0.0, 2.0)))!!.seconds <= 2.4)
    assertNull(djPlan(0, 200.0, 180.0, a, b))
    assertNull(djPlan(50, 200.0, Double.NaN, a, b))
  }

  @Test fun djRendersBothLocalSourcesThenPromotesOnceWithoutReplayingTheIntro() {
    val (eng, events, output) = engine()
    val b = Tone(660.0, 80.0)
    eng.setMix(50)
    eng.load("a", Tone(440.0, 80.0), startFrame = 76 * 48000L, localSource = "file-a")
    eng.setNext("b", b, "file-b")
    eng.renderQuanta(quantaFor(2.0))
    assertEquals("a", eng.snapshot.key)
    assertEquals("b", eng.snapshot.blendingInto)
    assertTrue(toneLevel(output, 440.0, 1.6, 2.0) > 0.10)
    assertTrue(toneLevel(output, 660.0, 1.6, 2.0) > 0.10)
    val atPause = b.positionFrames
    eng.pause(); eng.renderQuanta(32)
    assertEquals(atPause, b.positionFrames)
    eng.play(); eng.renderQuanta(quantaFor(2.2))
    assertEquals(listOf("blend:b:bass-swap", "advanced:b"), events.log)
    assertEquals("b", eng.snapshot.key)
    assertTrue(b.positionFrames > 3.5 * 48000)
    assertTrue(b.seeks.isEmpty())
    eng.close()
  }

  @Test fun disablingDjOrSeekingRestoresTheCurrentLocalDeckAndKeepsTheCue() {
    val (eng, events, _) = engine()
    val b = Tone(660.0, 80.0)
    eng.setMix(80)
    eng.load("a", Tone(440.0, 80.0), startFrame = 77 * 48000L, localSource = "file-a")
    eng.setNext("b", b, "file-b")
    eng.renderQuanta(50)
    assertTrue(b.positionFrames > 0)
    eng.seekTo(70 * 48000L); eng.renderQuanta(10)
    assertEquals(0L, b.positionFrames)
    eng.seekTo(77 * 48000L); eng.renderQuanta(10)
    assertTrue(b.positionFrames > 0)
    eng.setMix(0); eng.renderQuanta(10)
    assertNull(eng.snapshot.blendingInto)
    assertEquals(0L, b.positionFrames)
    eng.renderQuanta(quantaFor(3.0))
    assertEquals(1, events.log.count { it == "advanced:b" })
    eng.close()
  }

  @Test fun handoffHappensOnlyAfterTheLastOriginalFrameAndIncomingStartsAtZero() {
    val (eng, ev, out) = engine()
    val a = Tone(440.0, 1.0); val b = Tone(660.0, 8.0)
    var atPromotion = -1L
    ev.onAdvance = { atPromotion = b.positionFrames }
    eng.setMix(50); eng.load("a", a); eng.setNext("b", b)
    eng.renderQuanta(374)
    assertTrue(ev.log.isEmpty()); assertEquals("a", eng.snapshot.key)
    assertEquals(0L, b.positionFrames)
    eng.renderQuanta(1)
    assertEquals(listOf("blend:b:blend", "advanced:b"), ev.log)
    assertEquals(48000, out.left.size)
    assertEquals(0L, atPromotion)
    assertEquals(listOf(0L), b.seeks)
    assertEquals(listOf(AudioEngine.Heard("a", 48000, 48000)), ev.heard)
    assertTrue(a.closed); assertEquals("b", eng.snapshot.key)
    eng.renderQuanta(100)
    assertEquals("promotion never restarts the new source", listOf(0L), b.seeks)
    assertEquals(12800L, b.positionFrames)
  }

  @Test fun originalTailIsUnattenuatedAndPostEndRampSurvivesPreparingAnotherSong() {
    val (eng, ev, out) = engine()
    eng.setVolume(0.7); eng.setMix(50)
    eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", Tone(660.0, 20.0))
    eng.renderQuanta(375)
    assertEquals(2.0, ev.blendSeconds, 0.0)
    assertTrue(toneLevel(out, 440.0, 0.7, 0.99) > 0.19)
    assertTrue(toneLevel(out, 660.0, 0.7, 0.99) < 0.01)
    eng.setNext("c", Tone(880.0, 8.0))
    eng.renderQuanta(quantaFor(2.5))
    val early = toneLevel(out, 660.0, 1.02, 1.10)
    val late = toneLevel(out, 660.0, 3.1, 3.4)
    assertTrue("not cut to full level on promotion/preparation: $early vs $late", early < late / 4)
    assertTrue("ramp reaches full level: $late", late > 0.19)
    assertEquals("slider never changes master volume", 0.7, eng.bus.masterGain().toDouble(), 0.0001)
    assertEquals("c is only prepared, not primary", "b", eng.snapshot.key)
  }

  private fun assertDurationCannotTriggerHandoff(reported: Long) {
    val (eng, ev, out) = engine()
    val real = Tone(440.0, 2.0)
    val misleading = object : PcmSource by real { override val durationFrames = reported }
    val b = Tone(660.0, 8.0)
    eng.setMix(100); eng.setPlayThrough(50)
    eng.load("a", misleading); eng.setNext("b", b)
    eng.renderQuanta(quantaFor(1.9))
    assertEquals("a", eng.snapshot.key); assertTrue(ev.log.isEmpty())
    assertEquals(0L, b.positionFrames)
    assertTrue(toneLevel(out, 440.0, 1.2, 1.8) > 0.25)
    eng.renderQuanta(quantaFor(0.2))
    assertEquals("b", eng.snapshot.key)
    assertEquals(96000L, ev.heard.single().heardFrames)
  }

  @Test fun unknownDurationWaitsForActualDecoderEnd() = assertDurationCannotTriggerHandoff(PcmSource.UNKNOWN)
  @Test fun shortenedContainerDurationDoesNotCutOriginalPcm() = assertDurationCannotTriggerHandoff(24000)
  @Test fun overlongContainerDurationDoesNotDelayActualCompletion() = assertDurationCannotTriggerHandoff(480000)

  @Test fun partialFinalQuantumIsRenderedBeforeIncomingIsRead() {
    val (eng, ev, out) = engine()
    val a = Tone(440.0, 1.001); val b = Tone(660.0, 8.0)
    eng.setMix(20); eng.load("a", a); eng.setNext("b", b)
    eng.renderQuanta(376)
    assertEquals(a.durationFrames, ev.heard.single().heardFrames)
    assertEquals(0L, b.positionFrames)
    assertTrue(out.left.size >= a.durationFrames)
    eng.renderQuanta(1); assertEquals(128L, b.positionFrames)
  }

  @Test fun temporaryUnderrunIsNotCompletionEvenPastReportedDuration() {
    val (eng, ev, _) = engine()
    var allow = false
    val real = Tone(440.0, 2.0)
    val source = object : PcmSource by real {
      override val durationFrames = 1L
      override fun read(dst: Array<FloatArray>, offset: Int, frames: Int) = if (allow) real.read(dst, offset, frames) else 0
    }
    val b = Tone(660.0, 8.0)
    eng.setMix(50); eng.load("a", source); eng.setNext("b", b)
    eng.renderQuanta(20)
    assertTrue(ev.log.isEmpty()); assertEquals(0L, b.positionFrames)
    allow = true
    eng.renderQuanta(quantaFor(2.1)); assertEquals("b", eng.snapshot.key)
  }

  @Test fun mixerOffStillPromotesPreparedNextButNeverSchedulesFade() {
    val (eng, ev, _) = engine()
    eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", Tone(660.0, 8.0))
    eng.renderQuanta(375)
    assertEquals(listOf("advanced:b"), ev.log)
    assertEquals("b", eng.snapshot.key)
    assertEquals(null, eng.snapshot.blendingInto)
  }

  @Test fun turningMixerOffKeepsPreparedNextForEndOnlyHandoff() {
    val (eng, ev, _) = engine()
    val b = Tone(660.0, 8.0)
    eng.setMix(50); eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", b)
    eng.renderQuanta(200); eng.setMix(0); eng.renderQuanta(175)
    assertEquals(listOf("advanced:b"), ev.log); assertFalse(b.closed)
  }

  @Test fun seekKeepsPreparedNextButNeverUsesAnEarlyCueBoundary() {
    val (eng, ev, _) = cued(BlendPlan(1.0, 3.0, TransitionStyle.BLEND, endAt = 4.0, inStart = 0.5))
    val b = Tone(660.0, 8.0)
    eng.setMix(50); eng.load("a", Tone(440.0, 10.0)); eng.setNext("b", b); eng.setCues("a", anyCues)
    eng.renderQuanta(quantaFor(5.0)); eng.seekTo(2 * 48000); eng.renderQuanta(quantaFor(7.9))
    assertTrue(ev.log.isEmpty()); assertEquals("a", eng.snapshot.key); assertEquals(0L, b.positionFrames)
    eng.renderQuanta(quantaFor(0.2))
    assertEquals(listOf("blend:b:blend", "advanced:b"), ev.log); assertEquals(listOf(0L), b.seeks)
  }

  @Test fun legacyTempoAndIntroCuesCannotSkipOrRetimeTheIncomingSource() {
    val plan = BlendPlan(1.0, 0.0, TransitionStyle.BASS_SWAP, endAt = 0.5, inStart = 0.75, rate = 0.94, beat = BeatFit.LOCKED)
    val (eng, _, _) = cued(plan)
    val b = Tone(660.0, 8.0)
    eng.setMix(60); eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", b); eng.setCues("a", anyCues)
    eng.renderQuanta(375); eng.renderQuanta(100)
    assertEquals(listOf(0L), b.seeks); assertEquals(12800L, b.positionFrames)
  }

  @Test fun sliderControlsPostEndFadeDurationOnly() {
    fun span(slider: Int): Double {
      val (eng, ev, _) = engine()
      eng.setMix(slider); eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", Tone(660.0, 120.0))
      eng.renderQuanta(375)
      assertEquals(48000L, ev.heard.single().heardFrames)
      return ev.blendSeconds.also { eng.close() }
    }
    assertTrue(span(1) < span(25)); assertEquals(2.0, span(50), 0.0)
  }

  @Test fun shortIncomingSongLimitsFadeToTenPercentAndUnknownDurationUsesTwoSeconds() {
    for ((reported, expected) in listOf(192000L to 0.4, PcmSource.UNKNOWN to 2.0)) {
      val (eng, ev, _) = engine()
      val tone = Tone(660.0, 8.0)
      val b = object : PcmSource by tone { override val durationFrames = reported }
      eng.setMix(100); eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", b)
      eng.renderQuanta(375)
      assertEquals(expected, ev.blendSeconds, 0.000001)
      assertEquals(0L, b.positionFrames)
      eng.close()
    }
  }

  @Test fun incomingDecoderErrorCannotInterruptOrShortenTheOriginal() {
    val (eng, ev, _) = engine()
    val tone = Tone(660.0, 8.0)
    val broken = object : PcmSource by tone { override val error = IllegalStateException("bad incoming decoder") }
    eng.setMix(100); eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", broken)
    eng.renderQuanta(374)
    assertTrue(ev.log.isEmpty()); assertEquals("a", eng.snapshot.key)
    eng.renderQuanta(1)
    assertEquals(listOf("ended:a"), ev.log); assertEquals(0L, tone.positionFrames)
    assertEquals(48000L, ev.heard.single().heardFrames)
  }

  @Test fun primedSkipKeepsQueuedAudioButASeekStillFlushesIt() {
    val (eng, _, out) = engine()
    eng.load("a", Tone(440.0, 10.0))
    eng.renderQuanta(20)
    out.pending = 512
    eng.load("b", Tone(660.0, 8.0))
    eng.renderQuanta(20)
    assertEquals("b", eng.snapshot.key)
    assertEquals(0L, out.lostToFlush)
    eng.seekTo(48000L)
    eng.renderQuanta(1)
    assertEquals(512L, out.lostToFlush)
  }

  @Test fun explicitManualLoadMayReplaceTheOriginalBeforeEnd() {
    val (eng, ev, _) = engine()
    eng.load("a", Tone(440.0, 10.0)); eng.renderQuanta(100)
    eng.load("b", Tone(660.0, 8.0)); eng.renderQuanta(1)
    assertEquals("b", eng.snapshot.key); assertTrue(ev.log.isEmpty())
  }

  @Test fun unavailableNextReportsEndWithoutReadingIt() {
    val (eng, ev, _) = engine()
    val b = Tone(660.0, 8.0)
    val waiting = object : PcmSource by b { override val ready = false }
    eng.setMix(50); eng.load("a", Tone(440.0, 1.0)); eng.setNext("b", waiting)
    eng.renderQuanta(375)
    assertEquals(listOf("ended:a"), ev.log); assertEquals(0L, b.positionFrames)
  }

  /**
   * CAR-RESUME-001 (measured on the DHU): Android Auto showed the spinner on a song that was playing, its
   * session flipping between BUFFERING and PLAYING many times a minute, because "buffering" meant less
   * than 250 ms decoded ahead. Buffering is now a song whose audio actually ran short.
   */
  @Test fun aSongWithLittleDecodedAheadIsPlayingNotBuffering() {
    val (e, _, _) = engine()
    val tone = Tone(440.0, 10.0)
    val thin = object : PcmSource by tone { override val ready = false } // always under the 250 ms mark, never short
    e.load("a", thin)
    e.renderQuanta(4)
    assertFalse(e.snapshot.buffering)
  }

  @Test fun aSongWhoseAudioRanShortIsBufferingUntilItIsBack() {
    val (e, _, _) = engine()
    val tone = Tone(440.0, 10.0)
    var dry = true
    val src = object : PcmSource by tone {
      override val ready get() = !dry
      override fun read(dst: Array<FloatArray>, offset: Int, frames: Int): Int = if (dry) 0 else tone.read(dst, offset, frames)
    }
    e.load("a", src)
    e.renderQuanta(4)
    assertTrue(e.snapshot.buffering)
    dry = false
    e.renderQuanta(4)
    assertFalse(e.snapshot.buffering)
  }

  /**
   * STUTTER-FREE-001. A song played from its source over the network (what a song chosen from search
   * does) runs out of decoded audio when the link stalls. The engine used to render a quantum of
   * silence for every empty read, so a slow link came out as a string of dropouts with the position
   * frozen. Nothing may be written while the song is dry, and when it comes back the music must
   * continue, not restart or skip.
   */
  @Test fun aDryLiveSongWritesNoSilenceAndCarriesOnWhereItStopped() {
    val tone = Tone(440.0, 10.0)
    val src = Interruptible(tone)
    val (e, _, out) = engine()
    e.load("a", src)
    e.renderQuanta(8)
    val written = out.left.size
    val heard = tone.positionFrames
    assertEquals(8 * 128, written)
    assertTrue(out.playing)

    src.dry = true
    e.renderQuanta(40)
    // Nothing rendered, the output parked, and the song did not move on without the listener.
    assertEquals(written, out.left.size)
    assertFalse(out.playing)
    assertEquals(heard, tone.positionFrames)
    // The song is still the playing song, reported as buffering.
    assertTrue(e.snapshot.playing)
    assertTrue(e.snapshot.buffering)

    src.dry = false
    e.renderQuanta(8)
    assertTrue(out.playing)
    assertEquals(written + 8 * 128, out.left.size)
    assertFalse(e.snapshot.buffering)
    // One continuous song: no silence spliced in, nothing dropped and nothing replayed.
    assertContinuous(out, tone.positionFrames)
  }

  /** STUTTER-FREE-001: a song whose first audio has not arrived yet makes no sound at all until it has. */
  @Test fun aSongWithNothingDecodedYetStaysSilentRatherThanStuttering() {
    val tone = Tone(440.0, 10.0)
    val src = Interruptible(tone).apply { dry = true }
    val (e, _, out) = engine()
    e.load("a", src)
    e.renderQuanta(40)
    assertEquals(0, out.left.size)
    assertFalse(out.playing)
    assertTrue(e.snapshot.buffering)
    src.dry = false
    e.renderQuanta(4)
    assertEquals(4 * 128, out.left.size)
    assertTrue(out.playing)
    assertContinuous(out, tone.positionFrames)
  }

  /** STUTTER-FREE-001: pressing play while the song is still refilling does not start the output on silence. */
  @Test fun playWhileRefillingWaitsForTheSongsAudio() {
    val tone = Tone(440.0, 10.0)
    val src = Interruptible(tone)
    val (e, _, out) = engine()
    e.load("a", src)
    e.renderQuanta(4)
    src.dry = true
    e.renderQuanta(8)
    assertFalse(out.playing)
    e.pause()
    e.play()
    e.renderQuanta(8)
    assertFalse(out.playing)
    assertEquals(4 * 128, out.left.size)
    src.dry = false
    e.renderQuanta(4)
    assertTrue(out.playing)
    assertContinuous(out, tone.positionFrames)
  }
}
