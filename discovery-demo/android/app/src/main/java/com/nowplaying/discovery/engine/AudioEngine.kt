package com.nowplaying.discovery.engine

import com.nowplaying.discovery.dsp.EqConfig
import com.nowplaying.discovery.dsp.MixBus
import com.nowplaying.discovery.dsp.TransitionShape
import com.nowplaying.discovery.dsp.TransitionStyle
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.math.max
import kotlin.math.min

/**
 * The part of crossfade.ts `mixPlan` the engine acts on. The fields after [style] are only set by a
 * plan made from measured cues (DJ-XFADE-001): where the blend is complete, where the incoming song
 * starts from, its tempo for the blend, and when the low end changes hands.
 */
data class BlendPlan(
  val seconds: Double,
  val startAt: Double,
  val style: TransitionStyle,
  val endAt: Double = Double.NaN,
  val inStart: Double = 0.0,
  val rate: Double = 1.0,
  val swapAt: Double? = null,
  val swapSeconds: Double = 0.0,
  val beat: BeatFit = BeatFit.NONE,
)

/** crossfade.ts `mixPlan(slider, outSeconds, inSeconds, { minPlayedFraction })`, called without tempos as the app does. */
fun interface BlendPlanner {
  fun plan(slider: Int, outSeconds: Double, inSeconds: Double, minPlayedFraction: Double): BlendPlan
}

/** crossfade.ts `mixPlan` with the outgoing song's measured cues, and the incoming song's when known. */
fun interface CuePlanner {
  fun plan(slider: Int, outSeconds: Double, inSeconds: Double, minPlayedFraction: Double, outCues: TrackCues, inCues: TrackCues?): BlendPlan
}

/**
 * The service-owned playback engine: two decks into the parity-tested [MixBus], one [AudioOutput].
 *
 * Decoder end is always the promotion gate. With DJ enabled, two prepared local
 * files can overlap before then. The default, a live stream, a short clip and
 * a repeat always keep the original on its own through its last frame.
 *
 * Threading: every public method only enqueues a command. Commands run on the engine thread between
 * quanta, so [MixBus] (not thread-safe, like an AudioContext's graph) is only ever touched by one
 * thread. [Listener] callbacks also run on the engine thread; hop to your own looper.
 * [renderQuanta] drives the same loop synchronously for tests.
 */
class AudioEngine(
  private val output: AudioOutput,
  private val planner: BlendPlanner,
  private val listener: Listener = object : Listener {},
  initialEq: EqConfig = EqConfig.DEFAULTS,
  private val cuePlanner: CuePlanner? = null,
  /** FULL-END-001: the monotonic clock (nanoseconds) that bounds the wait for the output to play a song's last frames. */
  private val clock: () -> Long = System::nanoTime,
) : AutoCloseable {
  /**
   * How much of a song was actually heard: frames rendered from it while audible (a seek does not
   * count the skipped part), out of its length. The page's listen telemetry, and so the taste it
   * learns, is built from this when it was not awake to measure the song itself.
   */
  data class Heard(val key: String, val heardFrames: Long, val durationFrames: Long)

  interface Listener {
    /** First non-buffering audio written for a newly installed deck. */
    fun onStarted(key: String) {}
    /** The active song reached its end and nothing was blended in: the controller decides what's next. */
    fun onEnded(key: String, heard: Heard) {}
    /** Decoder-end handoff: [key] is now current, retaining its playhead and fade. */
    fun onAdvanced(key: String, outgoing: Heard) {}
    /** Repeat-one restarted [key]. */
    fun onRepeated(key: String, heard: Heard) {}
    /** A blend into [key] started, [seconds] long. */
    fun onBlendStarted(key: String, seconds: Double, style: TransitionStyle) {}
    /** How that blend sits on the beat (DJ-XFADE-001); only blends planned from measured cues say. */
    fun onBlendPlanned(key: String, plan: BlendPlan) {}
    fun onError(key: String, error: Throwable) {}
  }

  /** What the session reads. Positions are in engine frames (48 kHz). */
  data class Snapshot(
    val key: String?,
    val playing: Boolean,
    val buffering: Boolean,
    val positionFrames: Long,
    val durationFrames: Long,
    val blendingInto: String?,
  )

  private class Deck(val id: String) {
    var key: String? = null
    var localSource: String? = null
    /** What is read. A [StretchSource] around [given] once a blend has asked for a tempo. */
    var source: PcmSource? = null
    /** The source as the controller handed it over, for telling a re-offer from a new song. */
    var given: PcmSource? = null
    /** Where the spare was last cued to, so it is seeked once and not on every quantum. */
    var cuedAt = -1L
    /** Frames of [source] rendered while it was audible, for [Heard]. */
    var heard = 0L
    val left = FloatArray(QUANTUM)
    val right = FloatArray(QUANTUM)
    val planar = arrayOf(left, right)
  }

  private enum class NextState { NONE, READY, BLENDING }

  val bus = MixBus(initialEq = initialEq)
  private val decks = mapOf("a" to Deck("a"), "b" to Deck("b"))
  private var active = "a"
  private val other: String get() = if (active == "a") "b" else "a"
  // One rewound local decoder for Back. Ownership moves atomically from the
  // render thread to the player, which can load it or put it on the spare deck.
  private data class Previous(val key: String, val link: String, val audio: PcmSource)
  private val previous = java.util.concurrent.atomic.AtomicReference<Previous?>(null)
  private var pendingStart: String? = null
  private var playing = false
  private var mix = 0
  private var repeatOne = false
  private var next = NextState.NONE
  private var plan: BlendPlan? = null
  private var planned = false
  private var endedReported: String? = null
  /**
   * FULL-END-001 (owner, 2026-11-22): "for some reason songs do not finish their last second, ensure songs can play
   * 100% by default". The decoder's end is not the end of the sound: the output still holds the song's last quarter
   * second or more. The song that has ended, what was heard of it, and the latest the engine waits for the output to
   * play it out; the end is reported, and the output paused, only then.
   */
  private var ending: Heard? = null
  private var endingDeadline = 0L
  /** Output time until the promoted current song finishes fading in. */
  private var fadeUntil = 0.0
  /** Measured cues by song key: the few songs around the playhead. */
  private val cues = object : LinkedHashMap<String, TrackCues>() {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, TrackCues>?) = size > 8
  }

  private val commands = ConcurrentLinkedQueue<() -> Unit>()
  private val lock = Object()
  @Volatile private var closed = false
  @Volatile private var thread: Thread? = null
  @Volatile var snapshot: Snapshot = Snapshot(null, false, false, 0, PcmSource.UNKNOWN, null)
    private set

  // A paused output is never marked buffering, even while the decoder is
  // opening or has failed. Query the live ring for actual resume readiness.
  private data class Resume(val key: String, val source: PcmSource)
  @Volatile private var resume: Resume? = null
  internal fun canResume(key: String): Boolean {
    val current = resume ?: return false
    return !closed && current.key == key && current.source.ready && !current.source.ended && current.source.error == null
  }

  private val out = arrayOf(FloatArray(QUANTUM * CHUNK_QUANTA), FloatArray(QUANTUM * CHUNK_QUANTA))
  private val quantumOut = arrayOf(FloatArray(QUANTUM), FloatArray(QUANTUM))
  private val interleaved = FloatArray(QUANTUM * CHUNK_QUANTA * 2)

  init {
    // Both decks exist for the engine's lifetime, as both <audio> elements do in the app: `a` is live
    // at gain 1, `b` waits at gain 0 (audio-bus.ts attach).
    bus.attach(bus.createSource(), "a")
    bus.attach(bus.createSource(), "b")
  }

  /* -------------------------------------------------------------- commands (any thread) */

  /** Make [source] the current song and (re)start from [startFrame]. Cancels any blend. */
  fun load(key: String, source: PcmSource, startFrame: Long = 0, play: Boolean = true, localSource: String? = null) = post {
    install(key, source, startFrame, play, localSource)
  }

  fun takePrevious(key: String, link: String?): PcmSource? {
    val held = previous.get() ?: return null
    if (held.key != key || held.link != link || !previous.compareAndSet(held, null)) return null
    if (held.audio.error == null && !held.audio.ended) return held.audio
    held.audio.close()
    return null
  }

  /** Manual Next can reuse the spare deck. Ownership never leaves the audio thread. */
  fun playPrepared(key: String, play: Boolean, localSource: String? = null,
                   stillSelected: () -> Boolean = { true }, accepted: (Boolean) -> Unit) = post {
    // A second press may arrive while this command waits behind an output write.
    if (!stillSelected()) { accepted(false); return@post }
    val spare = decks.getValue(other)
    val source = spare.given
    if (next != NextState.READY || spare.key != key || spare.localSource != localSource || source == null || source !== spare.source ||
        source.error != null || source.ended) {
      accepted(false)
      return@post
    }
    spare.source = null
    spare.given = null
    install(key, source, 0, play, spare.localSource)
    accepted(true)
  }

  private fun install(key: String, source: PcmSource, startFrame: Long, play: Boolean, localSource: String?) {
    cancelBlend()
    val deck = decks.getValue(active)
    val outgoing = deck.source
    val oldKey = deck.key
    val oldLink = deck.localSource
    // A primed replacement can follow queued PCM on the same AudioTrack.
    // Flushing would pause the output and force the device to fill again.
    val continuous = playing && play && oldKey != key && outgoing != null && !outgoing.ended &&
      outgoing.error == null && startFrame == 0L && source.ready && !source.ended && source.error == null
    previous.getAndSet(null)?.audio?.close()
    if (outgoing != null && outgoing !== source) {
      if (oldKey != null && oldKey != key && oldLink != null && localSource != null &&
          outgoing === deck.given && outgoing.error == null) {
        outgoing.seekTo(0)
        previous.set(Previous(oldKey, oldLink, outgoing))
      } else outgoing.close()
    }
    deck.key = key
    deck.localSource = localSource
    pendingStart = key
    deck.source = source
    deck.given = source
    deck.heard = 0
    source.seekTo(startFrame)
    resume = Resume(key, source)
    liveShort = true // a new song is buffering until it first sounds
    rebuffering = false
    endedReported = null
    ending = null
    if (!continuous) output.flush()
    playing = play
    // STUTTER-FREE-001: a song with nothing decoded yet renders no silence; renderQuantum parks the
    // output on its first empty read and plays it when the song's own audio is there.
    if (play) output.play() else output.pause()
  }

  /**
   * The song after the current one, for the blend (preview-mixer.ts `prepare`). A source is handed
   * over only when its audio is local; `null` means nothing to blend into, which is a normal handoff.
   * Re-offering the same key keeps the prepared deck.
   */
  fun setNext(key: String?, source: PcmSource?, localSource: String? = null) = post {
    val spare = decks.getValue(other)
    if (key != null && key == spare.key && source === spare.given) return@post
    cancelBlend(resetGain = false)
    if (key == null || source == null) return@post
    spare.key = key
    spare.localSource = localSource
    spare.source = source
    spare.given = source
    spare.cuedAt = -1
    spare.heard = 0
    next = NextState.READY
  }

  fun play() = post {
    if (decks.getValue(active).source != null) {
      playing = true
      if (!rebuffering) output.play()
      // FULL-END-001: a tail paused mid-way gets its time again, so resuming does not cut it.
      if (ending != null) endingDeadline = clock() + (END_MAX_SECONDS * 1e9).toLong()
    }
  }
  fun pause() = post { playing = false; output.pause() }

  /**
   * Jump within the current song. A blend in progress is abandoned (the listener chose a place), but
   * the song lined up next stays lined up and starts only when this source actually ends — preview-mixer.ts keeps its candidate across a seek too. Dropping it here was why a song
   * seeked with the progress bar never blended (the player does not offer the same song twice).
   */
  /** RADIO-GO-LIVE-001: an explicit jump the source itself performs (a live radio ring to its newest audio),
   *  with the same cut and flush as [seekTo]. The ring is the deck's given source (no tempo wrapper on radio). */
  fun seekWith(jump: (PcmSource) -> Unit) = post {
    val deck = decks.getValue(active)
    val src = deck.source ?: return@post
    rewindBlend()
    jump(deck.given ?: src)
    endedReported = null
    ending = null
    output.flush()
  }

  fun seekTo(frame: Long) = post {
    val src = decks.getValue(active).source ?: return@post
    rewindBlend()
    src.seekTo(frame)
    endedReported = null
    ending = null
    output.flush()
  }

  fun setCues(key: String, measured: TrackCues?) = post {
    if (measured == null) cues.remove(key) else cues[key] = measured
    if (next == NextState.READY) planned = false
  }

  fun setEq(config: EqConfig) = post { bus.setEq(config) }
  /** The mixer slider, 0 (off) .. 100. Turning it off cancels a blend, as Player.tsx does. */
  fun setMix(slider: Int) = post {
    if (mix == slider) return@post
    mix = slider.coerceIn(0, 100)
    if (mix == 0) rewindBlend() else planned = false
  }
  /** Legacy persisted percentages are accepted for compatibility, never used to shorten a song. */
  @Suppress("UNUSED_PARAMETER")
  fun setPlayThrough(percent: Int) = Unit
  fun setRepeatOne(on: Boolean) = post { repeatOne = on; if (on) cancelBlend() }
  fun setVolume(v: Double) = post { bus.setMasterGain(v) }

  /** Run the engine on its own thread, paced by the output. */
  fun start() {
    if (thread != null) return
    thread = Thread({ loop() }, "AirwaveAudioEngine").apply {
      priority = Thread.MAX_PRIORITY
      start()
    }
  }

  override fun close() {
    closed = true
    synchronized(lock) { lock.notifyAll() }
    thread?.join(2000)
    thread = null
    previous.getAndSet(null)?.audio?.close()
    decks.values.forEach { it.source?.close(); it.source = null }
    output.close()
  }

  /* -------------------------------------------------------------- engine thread */

  private fun post(cmd: () -> Unit) {
    commands.add(cmd)
    synchronized(lock) { lock.notifyAll() }
  }

  private fun drain() {
    while (true) commands.poll()?.invoke() ?: break
  }

  private fun loop() {
    // RADIO-SMOOTH-001: the screen's render thread runs at -10; at Java MAX_PRIORITY (-8) this thread lost the CPU to it
    // and the output ran dry. Android's own audio threads use URGENT_AUDIO.
    runCatching { android.os.Process.setThreadPriority(AUDIO_THREAD_PRIORITY) }
      .recoverCatching { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO) }
    while (!closed) {
      drain()
      if (!playing) {
        publish()
        synchronized(lock) { if (commands.isEmpty() && !closed) lock.wait(250) }
        continue
      }
      if (ending != null) {
        // FULL-END-001: nothing more to write; let the output play the song's tail, then say it ended.
        if (!settleEnd()) synchronized(lock) { if (commands.isEmpty() && !closed) lock.wait(END_POLL_MS) }
        publish()
        continue
      }
      if (holdForBuffer()) {
        publish()
        synchronized(lock) { if (commands.isEmpty() && !closed) lock.wait(BUFFER_POLL_MS) }
        continue
      }
      renderChunk(CHUNK_QUANTA)
    }
  }

  /** Tests: run pending commands and render [quanta] quanta synchronously (nothing renders while paused). */
  fun renderQuanta(quanta: Int) {
    var left = quanta
    while (left > 0) {
      drain()
      if (!playing) { publish(); return }
      if (ending != null && !settleEnd()) { publish(); return }
      if (!playing) { publish(); return }
      if (holdForBuffer()) { publish(); return }
      val n = min(left, CHUNK_QUANTA)
      renderChunk(n)
      left -= n
    }
    drain()
    publish()
  }

  private fun renderChunk(quanta: Int) {
    var frames = 0
    for (q in 0 until quanta) {
      if (!playing || ending != null) break
      if (!renderQuantum(q * QUANTUM)) break
      frames += QUANTUM
    }
    if (frames == 0) { publish(); return }
    for (i in 0 until frames) {
      interleaved[2 * i] = out[0][i]
      interleaved[2 * i + 1] = out[1][i]
    }
    val wrote = writeAll(frames)
    // A seamless promotion or repeat feeds the limiter continuously. At a
    // stop, submit the final chunk AND its delayed samples before asking
    // AudioTrack how many frames it still has to play.
    if (ending != null) {
      drainLimiter()
      val pending = output.pendingFrames()
      endingDeadline = clock() + ((pending / RATE + END_MARGIN_SECONDS).coerceAtMost(END_MAX_SECONDS) * 1e9).toLong()
      settleEnd()
    }
    publish()
    val key = pendingStart
    if (key != null && wrote && snapshot.key == key && snapshot.playing && !snapshot.buffering) {
      pendingStart = null
      listener.onStarted(key)
    }
  }

  /**
   * STUTTER-FREE-002: the output accepts only what fits (AudioTrack.write returns the frames it took,
   * and a near-full buffer takes fewer than offered). The count was ignored, so the rest of the chunk
   * was dropped and the listener heard a skip. Offer the remainder again, front-aligning what is left.
   * pause/flush/seek all arrive as commands drained on this thread, so none can cut in here; a write
   * that accepts nothing can make no progress, so stop and let the next loop re-check the state.
   */
  private fun writeAll(frames: Int): Boolean {
    var remaining = frames
    while (remaining > 0) {
      val n = output.write(interleaved, remaining)
      if (n <= 0 || n > remaining) break
      remaining -= n
      if (remaining > 0) System.arraycopy(interleaved, n * 2, interleaved, 0, remaining * 2)
    }
    return remaining < frames
  }

  private fun drainLimiter() {
    var left = Math.round(bus.limiter.kernel.latencyTime * RATE).toInt()
    val a = decks.getValue("a")
    val b = decks.getValue("b")
    silence(a)
    silence(b)
    while (left > 0) {
      bus.process(a.planar, b.planar, quantumOut, 0)
      val n = min(left, QUANTUM)
      for (i in 0 until n) {
        interleaved[2 * i] = quantumOut[0][i]
        interleaved[2 * i + 1] = quantumOut[1][i]
      }
      writeAll(n)
      left -= n
    }
  }

  private fun renderQuantum(offset: Int): Boolean {
    val live = decks.getValue(active)
    val spare = decks.getValue(other)
    // Ease the incoming tempo back to its natural rate after promotion.
    (live.source as? StretchSource)?.let {
      it.rate += (1 - it.rate).coerceIn(-SETTLE_PER_QUANTUM, SETTLE_PER_QUANTUM)
      if (it.rate == 1.0 && !it.stretching) live.source = live.given
    }
    val liveRead = fill(live)
    val src0 = live.source
    // STUTTER-FREE-001: the live song has no decoded audio and has not ended, so there is nothing to
    // render. Rendering a quantum of silence here WAS the stutter: the output kept consuming time
    // while the song stood still, so a slow source came out as a string of dropouts. Hold instead
    // (the output plays on from what it already holds) and resume when the song has audio again.
    if (liveRead == 0 && src0 != null && src0.error == null && !src0.ended) {
      liveShort = true
      beginRebuffer()
      return false
    }
    liveShort = liveRead < QUANTUM && live.source?.ended != true
    live.heard += liveRead
    if (!renderOverlap(live, spare, liveRead)) silence(spare)
    // MixBus.process reads its inputs AND writes its output at the same offset, and the deck buffers
    // are one quantum long, so render at 0 into a quantum-sized scratch and place it in the chunk.
    bus.process(decks.getValue("a").planar, decks.getValue("b").planar, quantumOut, 0)
    System.arraycopy(quantumOut[0], 0, out[0], offset, QUANTUM)
    System.arraycopy(quantumOut[1], 0, out[1], offset, QUANTUM)
    val src = live.source
    if (src != null && src.error == null && src.ended) onLiveEnded(live)
    src?.error?.let { e -> live.key?.let { k -> listener.onError(k, e) }; playing = false; output.pause() }
    return true
  }

  /**
   * STUTTER-FREE-001: pause the output while the live song refills. [AudioOutput.pause] keeps the
   * frames already written, so when it plays again the song carries on from exactly where the
   * listener stopped hearing it: a gap, never a skip and never a burst of silence mixed into the
   * music. The logical state stays "playing"; [publish] reports it as buffering.
   */
  private fun beginRebuffer() {
    if (rebuffering) return
    rebuffering = true
    output.pause()
  }

  /**
   * True while the live song is still refilling. Resuming waits for the source to call itself ready
   * ([SourceBuffering] sets that bar), so playback comes back in one piece instead of in scraps.
   */
  private fun holdForBuffer(): Boolean {
    if (!rebuffering) return false
    val src = decks.getValue(active).source
    if (src == null || src.error != null || src.ended || src.ready) {
      rebuffering = false
      if (playing && ending == null) output.play()
      return false
    }
    return true
  }

  /** Read one quantum from a deck's source into its buffers, zero-filling a shortfall. */
  private fun fill(deck: Deck): Int {
    val src = deck.source
    val n = if (src == null || src.error != null) 0 else src.read(deck.planar, 0, QUANTUM)
    if (n < QUANTUM) {
      deck.left.fill(0f, n, QUANTUM)
      deck.right.fill(0f, n, QUANTUM)
    }
    return n
  }

  private fun silence(deck: Deck) {
    deck.left.fill(0f)
    deck.right.fill(0f)
  }

  /** Prepare once near the end, then drive the transition from rendered
   * frames. Pausing freezes both playheads and the bus automation together. */
  private fun renderOverlap(live: Deck, spare: Deck, liveRead: Int): Boolean {
    if (mix <= 0 || repeatOne || next == NextState.NONE || live.localSource == null || spare.localSource == null) return false
    val source = live.source ?: return false
    val incoming = spare.given ?: return false
    if (next == NextState.READY) {
      val at = (source.positionFrames - liveRead) / RATE
      val duration = seconds(source.durationFrames)
      if (!duration.isFinite() || duration - at > 10 || incoming.error != null) return false
      if (!planned) {
        planned = true
        plan = djPlan(mix, duration, seconds(incoming.durationFrames), cues[live.key], cues[spare.key])
        val cue = ((plan?.inStart ?: 0.0) * RATE).toLong()
        if (cue != incoming.positionFrames) incoming.seekTo(cue)
        spare.cuedAt = cue
        spare.source = if (plan?.rate != null && plan?.rate != 1.0) StretchSource(incoming).apply { rate = plan!!.rate } else incoming
      }
      val p = plan ?: return false
      if (at < p.startAt || !incoming.ready || incoming.ended) return false
      val remaining = p.endAt - at
      if (remaining < MIN_USEFUL_SECONDS) return false
      val shape = p.swapAt?.let { TransitionShape(it - (at - p.startAt), p.swapSeconds, mix) }
      bus.transitionTo(spare.id, remaining, p.style, shape)
      next = NextState.BLENDING
      spare.key?.let {
        listener.onBlendPlanned(it, p)
        listener.onBlendStarted(it, remaining, p.style)
      }
    }
    val n = fill(spare)
    if (n < QUANTUM || incoming.error != null) {
      // Never fade out the working deck into an underrun or failed decoder.
      rewindBlend()
      planned = true
      return false
    }
    spare.heard += n
    return true
  }

  /** Restore the active deck while preserving the next decoded file. */
  private fun rewindBlend() {
    val spare = decks.getValue(other)
    if (next == NextState.BLENDING || spare.cuedAt > 0) {
      spare.given?.seekTo(0)
      spare.heard = 0
      next = NextState.READY
    }
    spare.source = spare.given
    spare.cuedAt = -1
    plan = null
    planned = false
    fadeUntil = 0.0
    bus.cut(active)
  }

  /** preview-mixer.ts `finish`: the incoming song keeps its playhead; the old deck is emptied. */
  private fun promote(live: Deck, spare: Deck) {
    previous.getAndSet(null)?.audio?.close()
    val outgoing = heardOf(live)
    live.source?.close()
    live.source = null
    live.given = null
    live.key = null
    active = spare.id
    resume = spare.source?.let { source -> spare.key?.let { Resume(it, source) } }
    next = NextState.NONE
    // transitionTo already made this deck live. Cutting here would destroy its fade-in.
    endedReported = null
    ending = null
    spare.key?.let { listener.onAdvanced(it, outgoing) }
  }

  /** Player.tsx `onEnded` + preview-mixer.ts `finish`. */
  private fun onLiveEnded(live: Deck) {
    val key = live.key ?: return
    if (live.source?.ended != true) return
    if (repeatOne) {
      cancelBlend()
      val heard = heardOf(live)
      live.source?.seekTo(0)
      live.heard = 0
      listener.onRepeated(key, heard)
      return
    }
    val spare = decks.getValue(other)
    val incoming = spare.source
    // Only a decoder-confirmed end can promote the next song. Never rewind
    // a deck whose entrance has already been heard under the outgoing tail.
    if (next == NextState.BLENDING) {
      bus.cut(spare.id)
      promote(live, spare)
      return
    }
    if (next == NextState.READY && incoming != null && incoming.ready && !incoming.ended && incoming.error == null) {
      if (incoming is StretchSource) incoming.rate = 1.0
      incoming.seekTo(0)
      // Reuse only the slider's requested duration, never the historical overlap scheduling math.
      // Keep short incoming songs audible at full level for most of their own duration.
      val length = seconds(incoming.durationFrames)
      val requested = Crossfade.requestedSeconds(mix.toDouble())
      val span = min(2.0, min(requested, if (length.isFinite()) length * 0.1 else 2.0))
      if (span > 0) {
        bus.transitionTo(spare.id, span, TransitionStyle.BLEND)
        fadeUntil = bus.currentTime + span
        spare.key?.let { listener.onBlendStarted(it, span, TransitionStyle.BLEND) }
      } else {
        bus.cut(spare.id)
        fadeUntil = 0.0
      }
      promote(live, spare)
      return
    }
    if (endedReported == key) return
    endedReported = key
    cancelBlend()
    // Stop reading the decoder. renderChunk still owes the output its last write.
    ending = heardOf(live)
  }

  /** FULL-END-001: report the end once the output has played the last frames (or the wait ran out). True when settled. */
  private fun settleEnd(): Boolean {
    val heard = ending ?: return true
    if (output.pendingFrames() > 0 && clock() < endingDeadline) return false
    ending = null
    playing = false
    output.pause()
    listener.onEnded(heard.key, heard)
    return true
  }

  private fun heardOf(deck: Deck) = Heard(deck.key ?: "", deck.heard, deck.source?.durationFrames ?: PcmSource.UNKNOWN)

  /** preview-mixer.ts `cancel`: forget the spare and put all the level back on the live deck. */
  private fun cancelBlend(resetGain: Boolean = true) {
    val spare = decks.getValue(other)
    val restore = resetGain || next == NextState.BLENDING
    if (next != NextState.NONE || spare.source != null) {
      spare.source?.close()
      spare.source = null
      spare.given = null
      spare.key = null
    }
    spare.cuedAt = -1
    planned = false
    plan = null
    next = NextState.NONE
    if (restore) { fadeUntil = 0.0; bus.cut(active) }
  }

  /** The live song's last read came up short: nothing (or not enough) was decoded to play. */
  private var liveShort = true
  /** STUTTER-FREE-001: the live song ran out of decoded audio; the output waits rather than playing silence. */
  private var rebuffering = false
  private fun publish() {
    val live = decks.getValue(active)
    val src = live.source
    val pending = output.pendingFrames()
    snapshot = Snapshot(
      key = live.key,
      playing = playing,
      // CAR-RESUME-001: buffering is audio that actually ran short, not less than 250 ms decoded ahead (that
      // flipped the car between its spinner and PLAYING many times a minute on a song that was playing).
      buffering = playing && src != null && !src.ended && liveShort,
      positionFrames = max(0L, (src?.positionFrames ?: 0L) - pending),
      durationFrames = src?.durationFrames ?: PcmSource.UNKNOWN,
      blendingInto = if (next == NextState.BLENDING) decks.getValue(other).key else if (bus.currentTime < fadeUntil) live.key else null,
    )
  }

  private fun seconds(frames: Long): Double = if (frames > 0) frames / RATE else Double.NaN

  companion object {
    const val QUANTUM = 128
    /** How often the engine looks to see whether a refilling song can play again. */
    const val BUFFER_POLL_MS = 20L
    /** android.os.Process.THREAD_PRIORITY_URGENT_AUDIO. */
    const val AUDIO_THREAD_PRIORITY = -19
    /** Quanta rendered per output write: 1024 frames, about 21 ms. */
    const val CHUNK_QUANTA = 8
    const val RATE = 48000.0
    /** FULL-END-001: how much longer than the output's own backlog the engine waits for a song's tail, and the most. */
    const val END_MARGIN_SECONDS = 0.5
    const val END_MAX_SECONDS = 3.0
    const val END_POLL_MS = 8L
    /** crossfade.ts MIN_USEFUL_SECONDS. */
    const val MIN_USEFUL_SECONDS = 0.25
    /** A start this late or later is made up for; less is inside one render quantum. */
    const val LATE_SECONDS = 0.005
    /** The most that is skipped to make up a late start: beyond a second the blend is not worth chasing. */
    const val MAX_SKIP_FRAMES = 48000L
    /** preview-mixer.ts settle: 0.004 of tempo every 250 ms, taken in quantum-sized steps. */
    const val SETTLE_PER_QUANTUM = 0.004 * (QUANTUM / RATE) / 0.25
  }
}
