package com.nowplaying.discovery

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RadioAutoSkipTest {
  @Test fun anImmediate404CanAdvanceToAnotherStation() {
    assertTrue(RadioAutoSkip.shouldAdvance(IllegalStateException("Station answered HTTP 404"), 0, 0))
  }

  @Test fun itDoesNotSkipAfterAnyAudioWasDecoded() {
    assertFalse(RadioAutoSkip.shouldAdvance(IllegalStateException("Station answered HTTP 404"), 1, 0))
  }

  @Test fun aStationThatNeverDecodedAudioMayYieldToAnotherOnNetworkOrDecoderFailure() {
    // The owner's 100-station car sweep hit a terminal HTTP 401 after its 78th Next.
    assertTrue(RadioAutoSkip.shouldAdvance(IllegalStateException("Station answered HTTP 401"), 0, 0))
    assertTrue(RadioAutoSkip.shouldAdvance(IllegalStateException("Station answered HTTP 503"), 0, 0))
    assertTrue(RadioAutoSkip.shouldAdvance(IllegalStateException("Unknown host"), 0, 0))
    assertTrue(RadioAutoSkip.shouldAdvance(IllegalStateException("Unsupported audio format"), 0, 0))
    assertFalse(RadioAutoSkip.shouldAdvance(IllegalStateException("Unknown host"), 1, 0))
  }

  @Test fun itStopsAfterThreeAutomaticAdvances() {
    assertTrue(RadioAutoSkip.shouldAdvance(IllegalStateException("Station answered HTTP 404"), 0, 2))
    assertFalse(RadioAutoSkip.shouldAdvance(IllegalStateException("Station answered HTTP 404"), 0, 3))
  }
}
