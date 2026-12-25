package com.nowplaying.discovery.engine

import com.nowplaying.discovery.dsp.TransitionStyle
import kotlin.math.abs

/** Same music-driven window as web/src/engine/crossfade.ts djPlan.
 * Intensity changes the filters, never the song's tempo budget or fade length. */
internal fun djPlan(intensity: Int, out: Double, incoming: Double, a: TrackCues?, b: TrackCues?): BlendPlan? {
  if (intensity <= 0 || !out.isFinite() || !incoming.isFinite() || minOf(out, incoming) < 12) return null
  val from = a?.takeIf { abs(it.duration - out) < 1 }
  val to = b?.takeIf { abs(it.duration - incoming) < 1 && it.start <= 2 }
  val grid = from?.tail?.takeIf(Cues::gridUsable)
  val head = to?.head?.takeIf(Cues::gridUsable)
  val window = when {
    grid == null || head == null -> 3.6
    abs(Crossfade.foldedRatio(grid.bpm, head.bpm) - 1) <= 0.025 -> minOf(8.0, 16 * 60 / grid.bpm)
    else -> 2.4
  }
  val budget = minOf(window, out * 0.05, incoming * 0.12)
  val p = Crossfade.mixPlan(65.0, out, incoming, MixInputs(
    minPlayedFraction = 1 - budget / out, outCues = from, inCues = to, maxNudge = 0.025,
  ))
  if (p.seconds < Crossfade.MIN_USEFUL_SECONDS) return null
  val style = when {
    intensity <= 20 -> TransitionStyle.BLEND
    intensity <= 65 -> TransitionStyle.BASS_SWAP
    else -> TransitionStyle.FILTER
  }
  val swap = p.swapSeconds.takeIf { it > 0 } ?: minOf(0.4, p.seconds / 4)
  return BlendPlan(p.seconds, p.startAt, style, p.endAt, p.inStart, p.rate,
    p.swapAt ?: (p.seconds - swap) / 2, swap, p.beat)
}
