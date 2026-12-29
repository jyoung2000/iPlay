package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

class MusicListenTest {
  @Test fun onlyExplicitlyEnabledMediaAppsAreObserved() {
    val allowed = setOf("spotify","youtube")
    assertEquals("spotify", musicSource("com.spotify.music",allowed))
    assertEquals("youtube", musicSource("com.google.android.youtube",allowed))
    assertNull(musicSource("com.google.android.apps.youtube.music",allowed))
    assertEquals("ytmusic", musicSource("com.google.android.apps.youtube.music",setOf("ytmusic")))
    assertNull(musicSource("com.spotify.music",emptySet()))
    assertNull(musicSource("com.spotify.music.other",allowed))
    assertNull(musicSource("com.nowplaying.discovery",allowed))
  }

  @Test fun onlyCountsThirtyPlayingSecondsOnceAndResetsOnAccountOrTrackChange() {
    val tracker = MusicListen()
    fun check(at:Long, song:String="one", playing:Boolean=true, library:String="a") =
      tracker.sample(library, song, playing, at * 1000)
    assertFalse(check(0))
    assertFalse(check(5))
    assertFalse(check(10,playing=false))
    assertFalse(check(80))
    assertFalse(check(99))
    assertTrue(check(100))
    assertFalse(check(150))
    assertFalse(check(151,"two"))
    assertFalse(check(154,"one"))
    assertFalse(check(183,library="b"))
    assertTrue(check(213,library="b"))
  }
}
