package com.nowplaying.discovery

import android.content.Context
import android.net.Uri
import android.util.Log
import com.nowplaying.discovery.engine.DecodedSource
import com.nowplaying.discovery.engine.PcmSource
import java.util.concurrent.Executors

/**
 * SC-STREAM-001: a SoundCloud song played from its HLS pieces, as a seekable [PcmSource].
 *
 * The platform extractor reads fragmented MP4 front to back but cannot seek in it (measured on the emulator: a seek
 * to 1:30 landed at 0:11) and reports only the first piece's length as the song's (10 s of 139 s). So a seek starts
 * a new decoder on the header piece plus the pieces from the one holding the target, and the length comes from the
 * playlist. A device may number that decoder's samples from the piece's own time or from 0; the first sample's
 * time says which, and [Leg.offsetFrames] maps it back to the song's time either way.
 *
 * The new decoder is built on its own thread, never on the audio or player thread; until it is ready this source
 * reports "not ready" at the target, the way a song that is still filling up does.
 */
class ScHlsSource(
  private val opened: ScHls.Opened,
  private val build: (data: HlsDataSource, durationFrames: Long) -> DecodedSource,
) : PcmSource {
  constructor(context: Context, page: String, opened: ScHls.Opened) : this(
    opened,
    { data, frames -> DecodedSource(context, Uri.parse(page), null, data, frames) },
  )

  /** One decoder and how far its own time is behind the song's. */
  private class Leg(val src: DecodedSource, val offsetFrames: Long)

  private val lock = Object()
  private val builder = Executors.newSingleThreadExecutor { r -> Thread(r, "AirwaveScHlsSeek").apply { isDaemon = true } }
  override val durationFrames: Long = if (opened.durationUs > 0) opened.durationUs * PcmSource.SAMPLE_RATE / 1_000_000 else PcmSource.UNKNOWN
  @Volatile private var leg: Leg? = legAt(0)
  @Volatile private var target = 0L
  @Volatile private var failure: Throwable? = null
  private var generation = 0
  @Volatile private var closed = false

  private fun legAt(frame: Long): Leg {
    val k = opened.pieceAt(frame * 1_000_000 / PcmSource.SAMPLE_RATE)
    val src = build(opened.viewFrom(k), durationFrames)
    val pieceFrames = opened.playlist.startsUs.getOrElse(k) { 0L } * PcmSource.SAMPLE_RATE / 1_000_000
    val offset = pieceFrames - src.firstSampleUs * PcmSource.SAMPLE_RATE / 1_000_000
    if (frame - offset > 0) src.seekTo(frame - offset)
    return Leg(src, offset)
  }

  override val positionFrames: Long get() = leg?.let { it.src.positionFrames + it.offsetFrames } ?: target
  override val ready: Boolean get() = leg?.src?.ready ?: false
  override val ended: Boolean get() = leg?.src?.ended ?: false
  override val error: Throwable? get() = failure ?: leg?.src?.error

  override fun read(dst: Array<FloatArray>, offset: Int, frames: Int): Int = leg?.src?.read(dst, offset, frames) ?: 0

  override fun seekTo(frame: Long) {
    val to = if (durationFrames > 0) frame.coerceIn(0, durationFrames) else maxOf(0, frame)
    val gen: Int
    val old: Leg?
    synchronized(lock) {
      if (closed) return
      gen = ++generation
      target = to
      old = leg
      leg = null
    }
    builder.execute {
      runCatching { old?.src?.close() }
      if (gen != generation || closed) return@execute
      val made = runCatching { legAt(to) }.onFailure { Log.w(TAG, "could not seek the SoundCloud stream", it) }.getOrNull()
      synchronized(lock) {
        if (gen == generation && !closed) {
          if (made != null) leg = made else failure = IllegalStateException("SoundCloud seek failed.")
        } else made?.src?.close()
      }
    }
  }

  override fun close() {
    val last = synchronized(lock) { closed = true; generation++; leg.also { leg = null } }
    builder.execute { runCatching { last?.src?.close() }; opened.close() }
    builder.shutdown()
  }

  private companion object { const val TAG = "AirwaveScHls" }
}
