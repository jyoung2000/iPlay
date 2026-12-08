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

  /**
   * SPEAKER-SILENT-001 (owner, 2026-12-08): *"give a check box to have the app play music at 0% volume when on
   * speakers and not connected to headphones, USB c audio, bluetooth audio, or Android auto"*. Nothing at all comes
   * out of the phone's own speaker. It is a second switch beside the 95% one, off unless the listener turns it on,
   * and it wins when both are on -- silence is what was asked for, not 5%.
   */
  const val SILENT_GAIN = 0.0

  /** VOLUME-BOOST-001's ceiling, so a reduced level still fits the engine's own clamp. */
  private const val MAX = 2.0

  /** The level the listener asked for, 0..2, with a broken number read as 100%. */
  fun requested(v: Double): Double = if (v.isFinite()) v.coerceIn(0.0, MAX) else 1.0

  /** The Settings switch as the engine saved it: on unless it is a real `false` (missing or broken reads as on). */
  fun enabled(saved: Any?): Boolean = saved != false

  /** The silence switch as the engine saved it: off unless it is a real `true`, so nothing is muted by surprise. */
  fun silent(saved: Any?): Boolean = saved == true

  /** What is left of the asked-for level once the switches have had their say. */
  fun gainFor(enabled: Boolean, silent: Boolean): Double = if (silent) SILENT_GAIN else if (enabled) GAIN else 1.0

  /**
   * True when either switch is on, the phone's own speaker is the way out and no car is listening. Headphones, USB-C
   * audio, Bluetooth and Android Auto are all "not speaker only" ([AudioRoute]), so none of them is ever touched.
   */
  fun applies(speakerOnly: Boolean, carConnected: Boolean, enabled: Boolean = true, silent: Boolean = false): Boolean =
    (enabled || silent) && speakerOnly && !carConnected

  /** What the engine is told to play at. */
  fun effective(v: Double, speakerOnly: Boolean, carConnected: Boolean, enabled: Boolean = true, silent: Boolean = false): Double {
    val want = requested(v)
    return if (applies(speakerOnly, carConnected, enabled, silent)) want * gainFor(enabled, silent) else want
  }
}
