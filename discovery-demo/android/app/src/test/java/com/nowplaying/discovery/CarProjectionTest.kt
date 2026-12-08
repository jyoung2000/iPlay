package com.nowplaying.discovery

import androidx.car.app.connection.CarConnection
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SPEAKER-QUIET-001: only a real Android Auto projection skips the phone's reduction. Android
 * Automotive OS (a native car), "not connected" and any unknown type must not.
 */
class CarProjectionTest {
  @Test fun onlyProjectionCounts() {
    assertTrue(CarProjection.isProjected(CarConnection.CONNECTION_TYPE_PROJECTION))
  }

  @Test fun nativeAutoNotConnectedAndUnknownDoNotCount() {
    assertFalse(CarProjection.isProjected(CarConnection.CONNECTION_TYPE_NATIVE))
    assertFalse(CarProjection.isProjected(CarConnection.CONNECTION_TYPE_NOT_CONNECTED))
    assertFalse(CarProjection.isProjected(-1))
    assertFalse(CarProjection.isProjected(99))
  }
}
