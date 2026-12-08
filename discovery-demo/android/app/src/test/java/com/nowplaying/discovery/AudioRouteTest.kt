package com.nowplaying.discovery

import android.media.AudioDeviceInfo
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SPEAKER-QUIET-001: which outputs count as "away" from the phone's own speaker, and what a route read
 * that fails must do. Pure decisions, so the rule is testable on the JVM away from a device.
 */
class AudioRouteTest {
  @Test fun everyAwayTypeIsCountedIncludingBleBroadcast() {
    for (type in intArrayOf(
      AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
      AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC, AudioDeviceInfo.TYPE_USB_DEVICE,
      AudioDeviceInfo.TYPE_USB_ACCESSORY, AudioDeviceInfo.TYPE_DOCK, AudioDeviceInfo.TYPE_AUX_LINE,
      AudioDeviceInfo.TYPE_LINE_ANALOG, AudioDeviceInfo.TYPE_LINE_DIGITAL, AudioDeviceInfo.TYPE_USB_HEADSET,
      AudioDeviceInfo.TYPE_HEARING_AID,
      26, // TYPE_BLE_HEADSET
      27, // TYPE_BLE_SPEAKER
      29, // TYPE_HDMI_EARC
      30, // TYPE_BLE_BROADCAST (a BLE speaker/car announcing LE audio)
    )) assertTrue("type $type should be away", AudioRoute.isAway(type))
  }

  @Test fun thePhonesOwnOutputsAreNotAway() {
    assertFalse(AudioRoute.isAway(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER))
    assertFalse(AudioRoute.isAway(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE))
    assertFalse(AudioRoute.isAway(AudioDeviceInfo.TYPE_TELEPHONY))
  }

  @Test fun aRouteReadThatFailsStillReduces() {
    assertTrue(AudioRoute.FAILURE_SPEAKER_ONLY)
    assertTrue(AudioRoute.reduceOnFailure { throw IllegalStateException("no audio service") })
    assertFalse(AudioRoute.reduceOnFailure { false })
    assertTrue(AudioRoute.reduceOnFailure { true })
  }
}
