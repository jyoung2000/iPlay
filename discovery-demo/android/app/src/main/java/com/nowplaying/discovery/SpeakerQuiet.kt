package com.nowplaying.discovery

/**
 * SPEAKER-QUIET-001 (owner, 2026-12-08): *"ensure the app on Android plays volume at 95% less volume when no Bluetooth
 * or headphones are plugged in and not on android auto"*.
 *
 * The phone speaking for itself is 95% quieter, so a phone left playing on a desk or in a pocket does not fill the
 * room. Anything else stays at the level the listener asked for: wired headphones, Bluetooth (which is how a car
 * usually receives the sound), and Android Auto itself — the car is the louder surface and must not inherit the
 * phone's bedroom level.
 *
 * The level the listener chose is never changed, only what reaches the mixer, so the page's slider and the car's
 * Volume button keep reading 100%..200% while [effective] hands the engine [GAIN] of it. Pure decisions, so the rule
 * is testable on the JVM, away from a device.
 *
 * SPEAKER-QUIET-002 (owner, 2026-12-08): *"Add a toggle button for the 95% volume reduction when playing from
 * speakers"*. The listener can turn the rule off in Settings (the Volume card); [enabled] is that switch, on unless
 * the page saved a real `false`.
 */
object SpeakerQuiet {
  /** The owner asked for "95% less volume". */
  const val REDUCTION = 0.95

  /** What is left of the level asked for when only the phone's own speaker is listening. */
  const val GAIN = 1.0 - REDUCTION

  /** VOLUME-BOOST-001's ceiling, so a reduced level still fits the engine's own clamp. */
  private const val MAX = 2.0

  /** The level the listener asked for, 0..2, with a broken number read as 100%. */
  fun requested(v: Double): Double = if (v.isFinite()) v.coerceIn(0.0, MAX) else 1.0

  /** The Settings switch as the engine saved it: on unless it is a real `false` (missing or broken reads as on). */
  fun enabled(saved: Any?): Boolean = saved != false

  /** True when the switch is on, the phone's own speaker is the way out and no car is listening. */
  fun applies(speakerOnly: Boolean, carConnected: Boolean, enabled: Boolean = true): Boolean =
    enabled && speakerOnly && !carConnected

  /** What the engine is told to play at. */
  fun effective(v: Double, speakerOnly: Boolean, carConnected: Boolean, enabled: Boolean = true): Double {
    val want = requested(v)
    return if (applies(speakerOnly, carConnected, enabled)) want * GAIN else want
  }
}
