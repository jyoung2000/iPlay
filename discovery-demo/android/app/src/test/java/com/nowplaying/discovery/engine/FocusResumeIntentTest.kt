package com.nowplaying.discovery.engine

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** FOCUS-USER-001: explicit transport beats a pending auto-resume after a navigation prompt or call. */
class FocusResumeIntentTest {
  @Test fun anExplicitPauseCancelsResumeAfterTransientLoss() {
    val intent = FocusResumeIntent()
    intent.transientLoss(playing = true)
    intent.userTransport()
    assertFalse(intent.gain())
  }

  @Test fun anExplicitStopCancelsResumeAfterTransientLoss() {
    val intent = FocusResumeIntent()
    intent.transientLoss(playing = true)
    intent.userTransport()
    assertFalse(intent.gain())
  }

  @Test fun repeatedTransientLossCannotOverwriteAnEarlierResumeWithAlreadyPausedState() {
    val intent = FocusResumeIntent()
    intent.transientLoss(playing = true)
    intent.transientLoss(playing = false)
    assertTrue(intent.gain())
    assertFalse(intent.gain())
  }

  @Test fun permanentLossAndNoisyUserPauseNeverAutoResume() {
    val intent = FocusResumeIntent()
    intent.transientLoss(playing = true)
    intent.permanentLoss()
    assertFalse(intent.gain())
    intent.transientLoss(playing = false)
    assertFalse(intent.gain())
  }
}
