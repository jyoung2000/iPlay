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

  /**
   * SPEAKER-SILENT-001 (owner, 2026-12-08): "give a check box to have the app play music at 0% volume when on
   * speakers and not connected to headphones, USB c audio, bluetooth audio, or Android auto".
   */
  @Test fun theSilenceSwitchPlaysNothingOnThePhonesOwnSpeaker() {
    assertEquals(0.0, SpeakerQuiet.effective(1.0, speakerOnly = true, carConnected = false, silent = true), 1e-9)
    assertEquals(0.0, SpeakerQuiet.effective(2.0, speakerOnly = true, carConnected = false, silent = true), 1e-9)
  }

  /** Off unless the page saved a real `true`: nothing is ever muted by a missing or broken read. */
  @Test fun aMissingOrBrokenSilenceSwitchReadsAsOff() {
    assertFalse(SpeakerQuiet.silent(null))
    assertFalse(SpeakerQuiet.silent("yes"))
    assertFalse(SpeakerQuiet.silent(false))
    assertTrue(SpeakerQuiet.silent(true))
  }

  /** Silence wins over the 95% reduction: the owner asked for nothing, not for 5%. */
  @Test fun silenceWinsWhenBothSwitchesAreOn() {
    assertEquals(0.0, SpeakerQuiet.effective(1.0, true, false, enabled = true, silent = true), 1e-9)
    assertEquals(0.0, SpeakerQuiet.gainFor(enabled = true, silent = true), 1e-9)
    assertEquals(0.05, SpeakerQuiet.gainFor(enabled = true, silent = false), 1e-9)
    assertEquals(1.0, SpeakerQuiet.gainFor(enabled = false, silent = false), 1e-9)
  }

  /** Silence works on its own, with the 95% switch turned off. */
  @Test fun silenceAppliesEvenWithTheQuietSwitchOff() {
    assertTrue(SpeakerQuiet.applies(true, carConnected = false, enabled = false, silent = true))
    assertEquals(0.0, SpeakerQuiet.effective(1.0, true, false, enabled = false, silent = true), 1e-9)
  }

  /**
   * Every other way out keeps the level asked for -- headphones, USB-C audio and Bluetooth are all "not speaker
   * only" (AudioRoute), and the car is its own signal. The owner named all four.
   */
  @Test fun silenceNeverTouchesHeadphonesUsbBluetoothOrTheCar() {
    assertEquals(1.0, SpeakerQuiet.effective(1.0, speakerOnly = false, carConnected = false, silent = true), 1e-9)
    assertEquals(1.0, SpeakerQuiet.effective(1.0, speakerOnly = true, carConnected = true, silent = true), 1e-9)
    assertFalse(SpeakerQuiet.applies(false, carConnected = false, silent = true))
    assertFalse(SpeakerQuiet.applies(true, carConnected = true, silent = true))
  }

  /** With both switches off the phone's own speaker plays exactly what was asked for. */
  @Test fun bothSwitchesOffLeavesTheLevelAlone() {
    assertEquals(1.0, SpeakerQuiet.effective(1.0, true, false, enabled = false, silent = false), 1e-9)
    assertEquals(1.7, SpeakerQuiet.effective(1.7, true, false, enabled = false, silent = false), 1e-9)
  }
}
