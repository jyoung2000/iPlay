package com.nowplaying.discovery

import com.nowplaying.discovery.engine.SourceFailures
import org.junit.Assert.*
import org.junit.Test

class SourceFailuresTest {
  @Test fun aRefusedSourceIsReportedOnceAndCannotAttachToAnotherSongOrReplacementUrl() {
    val s = SourceFailures()
    assertTrue(s.report("song", "https://music.youtube.com/watch?v=bad", FailReason.AGE_VERIFICATION))
    assertFalse(s.report("song", "https://music.youtube.com/watch?v=bad", FailReason.AGE_VERIFICATION))
    val event = s.forSong("song", "https://music.youtube.com/watch?v=bad")!!
    assertEquals("age_verification", event.getString("reason"))
    assertEquals(1, event.getLong("sequence"))
    assertNull(s.forSong("other", "https://music.youtube.com/watch?v=bad"))
    assertNull(s.forSong("song", "https://soundcloud.com/artist/song"))
    event.put("reason", "changed")
    assertEquals("age_verification", s.forSong("song", "https://music.youtube.com/watch?v=bad")!!.getString("reason"))
    s.clear()
    assertNull(s.forSong("song", "https://music.youtube.com/watch?v=bad"))
    assertTrue(s.report("song", "https://music.youtube.com/watch?v=next", FailReason.OTHER))
    assertEquals(2, s.forSong("song", "https://music.youtube.com/watch?v=next")!!.getLong("sequence"))
  }
}
