package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SPEAKER-QUIET-001 (owner, 2026-12-08): "ensure the app on Android plays volume at 95% less volume when no Bluetooth
 * or headphones are plugged in and not on android auto". The phone speaking for itself is 95% quieter; anything wired
 * or wireless, and the car, play at the level the listener asked for.
 */
class SpeakerQuietTest {
  @Test fun thePhonesOwnSpeakerPlays95PercentQuieter() {
    assertEquals(0.05, SpeakerQuiet.effective(1.0, speakerOnly = true, carConnected = false), 1e-9)
    assertEquals(0.10, SpeakerQuiet.effective(2.0, true, false), 1e-9)
    assertEquals(0.035, SpeakerQuiet.effective(0.7, true, false), 1e-9)
  }

  @Test fun headphonesAndBluetoothPlayAtTheLevelAsked() {
    assertEquals(1.0, SpeakerQuiet.effective(1.0, speakerOnly = false, carConnected = false), 1e-9)
    assertEquals(1.75, SpeakerQuiet.effective(1.75, false, false), 1e-9)
  }

  @Test fun androidAutoPlaysAtTheLevelAskedEvenIfTheSpeakerIsTheWayOut() {
    assertEquals(1.5, SpeakerQuiet.effective(1.5, true, carConnected = true), 1e-9)
    assertTrue(SpeakerQuiet.applies(true, carConnected = false))
    assertFalse(SpeakerQuiet.applies(true, carConnected = true))
    assertFalse(SpeakerQuiet.applies(false, carConnected = false))
  }

  @Test fun silenceStaysSilentAndTheLevelIsStillClamped() {
    assertEquals(0.0, SpeakerQuiet.effective(0.0, true, false), 1e-9)
    assertEquals(0.1, SpeakerQuiet.effective(3.0, true, false), 1e-9)
    assertEquals(2.0, SpeakerQuiet.effective(3.0, false, false), 1e-9)
  }

  @Test fun aBrokenNumberReadsAsOneHundredPercent() {
    assertEquals(0.05, SpeakerQuiet.effective(Double.NaN, true, false), 1e-9)
    assertEquals(0.05, SpeakerQuiet.effective(Double.NEGATIVE_INFINITY, true, false), 1e-9)
    assertEquals(1.0, SpeakerQuiet.effective(Double.NaN, false, false), 1e-9)
  }

  @Test fun theReductionIsTheOwners95Percent() {
    assertEquals(0.95, SpeakerQuiet.REDUCTION, 1e-9)
    assertEquals(0.05, SpeakerQuiet.GAIN, 1e-9)
  }

  /** SPEAKER-QUIET-002: the Settings switch. Off, the phone's own speaker plays at the level asked for too. */
  @Test fun theSwitchTurnedOffLeavesThePhonesSpeakerAtTheLevelAsked() {
    assertEquals(1.0, SpeakerQuiet.effective(1.0, speakerOnly = true, carConnected = false, enabled = false), 1e-9)
    assertEquals(1.6, SpeakerQuiet.effective(1.6, true, false, enabled = false), 1e-9)
    assertFalse(SpeakerQuiet.applies(true, carConnected = false, enabled = false))
    // On (the default) is the rule as before.
    assertEquals(0.05, SpeakerQuiet.effective(1.0, true, false, enabled = true), 1e-9)
    assertTrue(SpeakerQuiet.applies(true, carConnected = false))
  }

  /** SPEAKER-QUIET-002: the saved switch reads as on unless it is a real `false`. */
  @Test fun aMissingOrBrokenSwitchReadsAsOn() {
    assertTrue(SpeakerQuiet.enabled(null))
    assertTrue(SpeakerQuiet.enabled("yes"))
    assertTrue(SpeakerQuiet.enabled(true))
    assertFalse(SpeakerQuiet.enabled(false))
  }
}
