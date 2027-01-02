package com.nowplaying.discovery.engine

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import java.nio.ByteOrder
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/**
 * A local song decoded by the platform codec, resampled to 48 kHz stereo float, as a [PcmSource].
 *
 * The app plays a song through an `<audio>` element routed into Web Audio, so Chromium decodes it
 * and resamples it to the AudioContext rate with media::SincResampler before the EQ ever sees it.
 * This does the same with MediaCodec and the ported [StreamResampler], so the engine's input
 * matches the app's.
 *
 * Decoding runs on its own thread into a bounded ring ([SourceBuffering]); [read] never
 * blocks. A seek clears the ring and bumps a generation number, so nothing decoded for the old
 * position can land after it. Seeks are sample-accurate: the extractor jumps to the sync frame at
 * or before the target, and decoded frames before the target are discarded.
 *
 * Only mono and stereo are expected (the downloader writes music files); a file with more channels
 * plays its first two (front left/right in every standard layout) rather than failing.
 */
/**
 * [headers]: sent with a network [uri] (STREAM-DL-001: a song played from its source while it downloads).
 * [data]: SC-STREAM-001, the song's bytes come from this instead of [uri] (a SoundCloud HLS song joined piece by
 * piece); [uri] then only names the song in errors and picks the network buffering plan. Closed with this source.
 */
class DecodedSource(
  context: Context, uri: Uri, headers: Map<String, String>? = null, private val data: MediaDataSource? = null,
  /** SC-STREAM-001: the length when the container cannot say it (fragmented HLS reports one piece). */
  knownDurationFrames: Long = PcmSource.UNKNOWN,
) : PcmSource {
  private var extractor = MediaExtractor()
  private var needsSeekIndex = false
  private val track: Int
  private val codec: MediaCodec
  private val trackFormat: MediaFormat

  private val lock = Object()
  /** STUTTER-FREE-001: a network song banks far more audio than a file on the device. */
  private val plan = SourceBuffering.plan(uri.scheme)
  private val rangeSource = data as? ProgressiveAudio
  private val retainedStart = rangeSource?.preparedStart == true
  // Validation runs one decoder at a time. It only needs the startup ring.
  private val capacity = if (rangeSource?.probe == true) PcmSource.SAMPLE_RATE else plan.capacityFrames
  /** How much must be banked before this song plays; it rises while the link keeps starving. */
  private val refill = RefillPolicy(plan)
  private val ringL = FloatArray(capacity)
  private val ringR = FloatArray(capacity)
  private var head = 0
  private var count = 0
  private var generation = 0
  private var pendingSeek: Long = 0
  private var decodedToEnd = false
  /**
   * STUTTER-FREE-001 (the rule RadioRing has always used for radio): the song is filling up and must
   * not sound yet. It clears once [SourceBuffering.Plan.startFrames] are decoded, and is set again
   * whenever the ring runs completely dry, so playback resumes in one piece instead of in scraps.
   */
  private var priming = true
  private var firstFrameNs = 0L

  @Volatile private var failure: Throwable? = null
  @Volatile private var running = true
  private var position = 0L

  override val durationFrames: Long
  /** SC-STREAM-001: the first sample's time stamp (a later HLS piece may start at its own time, or at 0). */
  val firstSampleUs: Long

  init {
    try {
      val view = (data as? ProgressiveAudio)?.startView()
      if (data != null) extractor.setDataSource(view ?: data) else extractor.setDataSource(context, uri, headers)
      view?.probing = false
      needsSeekIndex = view?.deferred == true
      track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw IllegalArgumentException("No audio track in $uri")
      extractor.selectTrack(track)
      firstSampleUs = extractor.sampleTime.coerceAtLeast(0)
      trackFormat = extractor.getTrackFormat(track)
      val us = if (trackFormat.containsKey(MediaFormat.KEY_DURATION)) trackFormat.getLong(MediaFormat.KEY_DURATION) else -1L
      durationFrames = if (knownDurationFrames > 0) knownDurationFrames else if (us > 0) (us * PcmSource.SAMPLE_RATE / 1_000_000.0).roundToLong() else PcmSource.UNKNOWN
      val mime = trackFormat.getString(MediaFormat.KEY_MIME)!!
      // For a compressed codec this asks for float output (no 16-bit rounding before the EQ, as in
      // Chromium). For audio/raw the same key describes the INPUT, so it must keep the file's own
      // encoding: setting float there makes the raw decoder pass 16-bit bytes off as floats.
      if (Build.VERSION.SDK_INT >= 24 && mime != MediaFormat.MIMETYPE_AUDIO_RAW) {
        trackFormat.setInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_FLOAT)
      }
      codec = MediaCodec.createDecoderByType(mime)
      codec.configure(trackFormat, null, null, 0)
      codec.start()
    } catch (e: Throwable) {
      extractor.release()
      runCatching { data?.close() }
      throw e
    }
    Thread({ decodeLoop() }, "AirwaveDecode").apply { isDaemon = true; start() }
  }

  override val positionFrames: Long get() = synchronized(lock) { position }
  override val ready: Boolean get() = synchronized(lock) { error == null && (decodedToEnd || !priming) }
  // An extractor reports a failed read as EOF. Never promote the next song on that signal.
  override val ended: Boolean get() = synchronized(lock) { decodedToEnd && count == 0 && error == null }
  override val error: Throwable?
    get() {
      val rangeError = rangeSource?.failure ?: return failure
      // The decoder runs up to twelve seconds ahead. A failed *future* range
      // must not discard the current PCM (possibly still a silent intro).
      // Probes and unprimed streams must still fail immediately. Once the
      // ring drains, surface the error at the actual playback position.
      return synchronized(lock) {
        if (!rangeSource.probe && !priming && count > 0) null else failure ?: rangeError
      }
    }

  /** Background-only proof that the retained ranges alone produce a playable
   * buffer with this device's own extractor, codec and resampler. */
  internal fun awaitStart(timeoutMs: Long): Boolean = synchronized(lock) {
    val until = android.os.SystemClock.elapsedRealtime() + timeoutMs
    while (running && priming && !decodedToEnd && error == null) {
      val left = until - android.os.SystemClock.elapsedRealtime()
      if (left <= 0) break
      lock.wait(left)
    }
    running && error == null && count > 0 && (!priming || decodedToEnd)
  }

  override fun read(dst: Array<FloatArray>, offset: Int, frames: Int): Int = synchronized(lock) {
    // STUTTER-FREE-001: don't play the opening scraps while the ring is still priming. The same
    // rule holds after a seek or a dry run; short songs decoded to their end are playable as-is.
    if (priming && !decodedToEnd) return 0
    // STUTTER-FREE-001: while there is more song coming, hand over a whole request or nothing. Giving
    // out the last scraps in the ring made the engine pad the rest of the quantum with silence, which
    // is the dropout the listener hears; refilling first and playing on is what they want instead.
    if (count < frames && !decodedToEnd && rangeSource?.failure == null) {
      ranShort()
      return 0
    }
    val n = min(frames, count)
    var tail = head
    for (i in 0 until n) {
      dst[0][offset + i] = ringL[tail]
      dst[1][offset + i] = ringR[tail]
      tail = (tail + 1) % capacity
    }
    head = tail
    count -= n
    if (count == 0 && !decodedToEnd) ranShort()
    position += n
    if (n > 0) lock.notifyAll()
    n
  }

  /**
   * STUTTER-FREE-001: playback wanted audio and the ring could not supply it. One escalation per dry
   * stretch (the flag is only cleared once the song has banked what [RefillPolicy] asks for), so a
   * link that keeps starving is asked for more each time rather than on every poll.
   */
  private fun ranShort() {
    if (priming) return
    priming = true
    refill.ranDry()
  }

  override fun seekTo(frame: Long) = synchronized(lock) {
    val target = if (durationFrames > 0) frame.coerceIn(0, durationFrames) else max(0, frame)
    // A newly opened or prebuffered deck is already at its first frame.
    // Discarding it here used to flush the codec and prime the whole song twice.
    if (target == 0L && pendingSeek == 0L && position == 0L && !ended) return@synchronized
    generation++
    pendingSeek = target
    head = 0
    count = 0
    priming = true
    refill.reset()
    position = target
    decodedToEnd = false
    lock.notifyAll()
  }

  override fun close() {
    running = false
    synchronized(lock) { lock.notifyAll() }
  }

  /* ------------------------------------------------------------------ decode thread */

  private var inRate = 0
  private var inChannels = 0
  private var encoding = AudioFormat.ENCODING_PCM_16BIT
  private var resampler: StreamResampler? = null
  private val pullL = FloatArray(PULL_FRAMES)
  private val pullR = FloatArray(PULL_FRAMES)
  private val pullPlanar = arrayOf(pullL, pullR)
  private var pushL = FloatArray(4096)
  private var pushR = FloatArray(4096)

  private fun decodeLoop() {
    val info = MediaCodec.BufferInfo()
    var myGeneration = -1
    var inputDone = false
    var outputDone = false
    var skipUntilInputFrame = 0L
    try {
      while (running) {
        // Pick up a seek (and the initial position) before decoding anything more.
        val seek: Long?
        synchronized(lock) {
          seek = if (myGeneration != generation) { myGeneration = generation; pendingSeek } else null
        }
        if (seek != null) {
          if (seek > 0 && needsSeekIndex) {
            // Rebuild the full index on the decode thread only on demand.
            extractor.release()
            extractor = MediaExtractor()
            extractor.setDataSource(requireNotNull(data))
            extractor.selectTrack(track)
            needsSeekIndex = false
          }
          val us = (seek * 1_000_000.0 / PcmSource.SAMPLE_RATE).roundToLong()
          extractor.seekTo(us, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
          codec.flush()
          resampler?.reset()
          inputDone = false
          outputDone = false
          skipUntilInputFrame = -1 - seek // resolved to an input frame once the rate is known
        }

        if (!drainResampler(myGeneration)) { waitForSpace(myGeneration); continue }
        // The last codec buffer can fill the ring. Publish EOF only after its
        // resampled tail drains, even if that takes several turns of this loop.
        if (outputDone) {
          synchronized(lock) {
            if (myGeneration == generation && !decodedToEnd) { decodedToEnd = true; lock.notifyAll() }
          }
          waitForSpace(myGeneration, idle = true)
          continue
        }

        if (!inputDone) {
          val idx = codec.dequeueInputBuffer(TIMEOUT_US)
          if (idx >= 0) {
            val buf = codec.getInputBuffer(idx)!!
            val size = extractor.readSampleData(buf, 0)
            if (size < 0) {
              codec.queueInputBuffer(idx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              codec.queueInputBuffer(idx, 0, size, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }

        val out = codec.dequeueOutputBuffer(info, TIMEOUT_US)
        when {
          out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> configureFrom(codec.outputFormat)
          out >= 0 -> {
            if (inRate == 0) configureFrom(codec.outputFormat)
            if (skipUntilInputFrame < 0) {
              val target = -1 - skipUntilInputFrame
              skipUntilInputFrame = floor(target * inRate.toDouble() / PcmSource.SAMPLE_RATE).toLong()
            }
            val firstFrame = (info.presentationTimeUs * inRate / 1_000_000.0).roundToLong()
            val frames = convert(codec.getOutputBuffer(out)!!, info)
            codec.releaseOutputBuffer(out, false)
            // Sample-accurate seek: drop what precedes the target.
            val drop = (skipUntilInputFrame - firstFrame).coerceIn(0, frames.toLong()).toInt()
            if (frames - drop > 0) resampler!!.push(arrayOf(pushL, pushR), drop, frames - drop)
            if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
              resampler?.endOfInput()
              outputDone = true
            }
          }
        }
      }
    } catch (e: Throwable) {
      synchronized(lock) {
        if (running) failure = e
        lock.notifyAll()
      }
    } finally {
      // Only the decoder uses these resources. Let it finish its last read,
      // without making the main or audio thread join a blocking codec.
      runCatching { codec.stop() }
      runCatching { codec.release() }
      runCatching { extractor.release() }
      runCatching { data?.close() }
    }
  }

  private fun configureFrom(format: MediaFormat) {
    inRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    inChannels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    encoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) format.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
    resampler = StreamResampler(inRate, PcmSource.SAMPLE_RATE, 2)
  }

  private fun bytesPerSample(): Int = when (encoding) {
    AudioFormat.ENCODING_PCM_8BIT -> 1
    AudioFormat.ENCODING_PCM_FLOAT, ENCODING_PCM_32BIT -> 4
    ENCODING_PCM_24BIT_PACKED -> 3
    else -> 2
  }

  /** One sample at byte [at] of [b] (little-endian, as every Android PCM encoding is), as float. */
  private fun sample(b: java.nio.ByteBuffer, at: Int): Float = when (encoding) {
    AudioFormat.ENCODING_PCM_FLOAT -> b.getFloat(at)
    AudioFormat.ENCODING_PCM_8BIT -> ((b.get(at).toInt() and 0xff) - 128) / 128f
    ENCODING_PCM_24BIT_PACKED ->
      (((b.get(at).toInt() and 0xff) or ((b.get(at + 1).toInt() and 0xff) shl 8) or (b.get(at + 2).toInt() shl 16)) / 8388608f)
    ENCODING_PCM_32BIT -> (b.getInt(at) / 2147483648.0).toFloat()
    else -> b.getShort(at) / 32768f
  }

  /** Decoded buffer -> planar stereo float in [pushL]/[pushR]. Returns the frame count. */
  private fun convert(buf: java.nio.ByteBuffer, info: MediaCodec.BufferInfo): Int {
    val ch = max(1, inChannels)
    val bps = bytesPerSample()
    val frames = info.size / (bps * ch)
    if (pushL.size < frames) { pushL = FloatArray(frames); pushR = FloatArray(frames) }
    val b = buf.duplicate().order(ByteOrder.LITTLE_ENDIAN)
    for (i in 0 until frames) {
      val at = info.offset + i * ch * bps
      val l = sample(b, at)
      pushL[i] = l
      pushR[i] = if (ch > 1) sample(b, at + bps) else l
    }
    return frames
  }

  /**
   * Move whatever the resampler can produce into the ring. Returns true when the resampler has
   * nothing left to give (so more input may be decoded), false when the ring is full first.
   */
  private fun drainResampler(gen: Int): Boolean {
    val rs = resampler ?: return true
    while (running) {
      val room = synchronized(lock) { if (gen != generation) return true; capacity - count }
      if (room < PULL_FRAMES) return false
      val n = rs.pull(pullPlanar, PULL_FRAMES)
      if (n <= 0) return true
      synchronized(lock) {
        if (gen != generation) return true
        var tail = (head + count) % capacity
        for (i in 0 until n) {
          ringL[tail] = pullL[i]
          ringR[tail] = pullR[i]
          tail = (tail + 1) % capacity
        }
        count += n
        refill.filled(count)
        // Only the initial fill may take the fast path, never a refill after starvation.
        if (priming && plan.network && generation == 0 && firstFrameNs >= 0) {
          val now = System.nanoTime()
          if (firstFrameNs == 0L) firstFrameNs = now
          if ((retainedStart && count >= PcmSource.SAMPLE_RATE / 2) ||
              SourceBuffering.fastStart(count, (now - firstFrameNs) / 1_000_000L)) priming = false
        }
        if (refill.satisfied(count)) priming = false
        if (!priming) firstFrameNs = -1L
        lock.notifyAll()
        // A prepared spare may sit paused for minutes. Reading beyond its
        // prefix now can turn a good start into a timeout before the tap.
        // Resume read-ahead on the first PCM pull, a seek, or close.
        while (retainedStart && running && gen == 0 && generation == 0 && position == 0L && !priming) lock.wait()
      }
    }
    return true
  }

  private fun waitForSpace(gen: Int, idle: Boolean = false) = synchronized(lock) {
    if (running && gen == generation) lock.wait(if (idle) 200 else 20)
  }

  companion object {
    private const val PULL_FRAMES = 4096
    private const val TIMEOUT_US = 5_000L
    // AudioFormat.ENCODING_PCM_24BIT_PACKED / ENCODING_PCM_32BIT (API 31), by value so minSdk 26 compiles.
    private const val ENCODING_PCM_24BIT_PACKED = 21
    private const val ENCODING_PCM_32BIT = 22
  }
}
