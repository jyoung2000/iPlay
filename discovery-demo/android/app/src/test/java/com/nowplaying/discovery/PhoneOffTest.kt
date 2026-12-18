package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// PHONE-OFF-001 (owner, 2026-12-18): "ensure songs can be discovered, downloaded, and preloaded with the phone off".
class PhoneOffTest {
  @Test fun theBatteryExemptionIsAskedOnceInTheForegroundAfterNotificationsAreSettled() {
    assertTrue(PhoneOff.shouldAskBattery(exempt = false, asked = false, notificationsSettled = true, foreground = true))
    assertFalse("already exempt: nothing to ask", PhoneOff.shouldAskBattery(exempt = true, asked = false, notificationsSettled = true, foreground = true))
    assertFalse("asked before: never nag", PhoneOff.shouldAskBattery(exempt = false, asked = true, notificationsSettled = true, foreground = true))
    assertFalse("the notification dialog comes first", PhoneOff.shouldAskBattery(exempt = false, asked = false, notificationsSettled = false, foreground = true))
    assertFalse("never from the background", PhoneOff.shouldAskBattery(exempt = false, asked = false, notificationsSettled = true, foreground = false))
  }

  @Test fun oneStretchOfHiddenWorkMayLastTwoHours() {
    assertEquals(2 * 60 * 60_000L, PhoneOff.WORK_LIMIT_MS)
    assertTrue("below Android's six-hours-a-day dataSync quota", PhoneOff.WORK_LIMIT_MS < 6 * 60 * 60_000L)
  }
}
