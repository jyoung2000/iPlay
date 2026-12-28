package com.nowplaying.discovery.engine

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build

/**
 * The engine's single output: a 48 kHz stereo float [AudioTrack] in streaming mode.
 *
 * One track for the whole mix is the point: the post-mix limiter in [com.nowplaying.discovery.dsp.MixBus]
 * only works if it sees the true sum of both decks, exactly as the app's AudioContext destination does.
 * The buffer is a few engine chunks deep, enough to ride out a garbage-collection pause, small enough
 * that pause, seek and EQ changes are heard within ~100 ms.
 */
class TrackOutput(override val sampleRate: Int = 48000) : AudioOutput {
  private val bytesPerFrame = 2 * 4
  private val track: AudioTrack
  @Volatile private var written = 0L

  init {
    val min = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
    val size = bufferBytes(min)
    val builder = AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
          .build(),
      )
      .setAudioFormat(
        AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
          .setSampleRate(sampleRate)
          .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
          .build(),
      )
      .setBufferSizeInBytes(size)
      .setTransferMode(AudioTrack.MODE_STREAM)
    if (Build.VERSION.SDK_INT >= 26) builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_NONE)
    track = builder.build()
    // Start promptly after a flush, but retain the full quarter-second capacity
    // for GC and page-drawing stalls during playback.
    if (Build.VERSION.SDK_INT >= 31) runCatching {
      track.setStartThresholdInFrames(startThreshold(track.bufferSizeInFrames))
    }
  }

  companion object {
    fun startThreshold(capacity: Int): Int = minOf(capacity, 2 * AudioEngine.CHUNK_QUANTA * AudioEngine.QUANTUM)

    /** RADIO-SMOOTH-001: 12 engine chunks (12 x 1024 frames, 256 ms). 85 ms ran dry for 2.0-2.4 s of every 30 s on the
     *  emulator while the app was drawing (songs and radio alike); pause is still immediate and a seek still flushes. */
    fun bufferBytes(minBytes: Int): Int = maxOf(minBytes, 12 * AudioEngine.CHUNK_QUANTA * AudioEngine.QUANTUM * 2 * 4)
  }

  /** The platform session id, for the visualiser/equaliser effects Android attaches by session. */
  val audioSessionId: Int get() = track.audioSessionId
  internal val underruns: Int get() = track.underrunCount

  override fun write(interleaved: FloatArray, frames: Int): Int {
    // Some routes wake a blocked writer only when half the 256 ms buffer
    // drains. Wait one chunk for space instead, keeping transport responsive.
    // Fall back to a blocking write on a stalled route: never drop a chunk.
    var n = track.write(interleaved, 0, frames * 2, AudioTrack.WRITE_NON_BLOCKING)
    var checks = 0
    while (n == 0 && checks++ < 6 && track.playState == AudioTrack.PLAYSTATE_PLAYING) {
      android.os.SystemClock.sleep((frames * 1000L / sampleRate).coerceIn(1L, 6L))
      n = track.write(interleaved, 0, frames * 2, AudioTrack.WRITE_NON_BLOCKING)
    }
    if (n == 0) n = track.write(interleaved, 0, frames * 2, AudioTrack.WRITE_BLOCKING)
    if (n <= 0) return 0
    val f = n / 2
    written += f
    return f
  }

  override fun play() {
    if (track.playState != AudioTrack.PLAYSTATE_PLAYING) track.play()
  }

  override fun pause() {
    if (track.playState == AudioTrack.PLAYSTATE_PLAYING) track.pause()
  }

  override fun flush() {
    val wasPlaying = track.playState == AudioTrack.PLAYSTATE_PLAYING
    // flush() only discards data on a paused or stopped streaming track.
    if (wasPlaying) track.pause()
    track.flush()
    written = track.playbackHeadPosition.toLong() and 0xffffffffL
    if (wasPlaying) track.play()
  }

  override fun pendingFrames(): Long {
    val head = track.playbackHeadPosition.toLong() and 0xffffffffL
    return (written - head).coerceAtLeast(0)
  }

  override fun close() {
    runCatching { track.pause() }
    runCatching { track.flush() }
    track.release()
  }
}
