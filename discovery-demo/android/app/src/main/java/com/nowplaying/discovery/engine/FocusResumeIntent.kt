package com.nowplaying.discovery.engine

/** FOCUS-USER-001: only a focus interruption that paused active playback may resume it automatically. */
internal class FocusResumeIntent {
  private var pending = false

  /** Repeated transient-loss callbacks must not erase the first callback's playing intent. */
  fun transientLoss(playing: Boolean) { if (playing) pending = true }
  /** A real user pause, stop or play press supersedes the interrupted transport. */
  fun userTransport() { pending = false }
  fun permanentLoss() { pending = false }
  fun gain(): Boolean = pending.also { pending = false }
}
