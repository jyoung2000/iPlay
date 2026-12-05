package com.nowplaying.discovery

/** A newly tuned station that delivered no audio can yield to another, regardless of which network/decoder error it hit. */
internal object RadioAutoSkip {
  const val MAX_ATTEMPTS = 3

  fun shouldAdvance(error: Throwable, decodedFrames: Long, attempts: Int): Boolean =
    decodedFrames == 0L && attempts in 0 until MAX_ATTEMPTS && error !is InterruptedException
}
