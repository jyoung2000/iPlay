package com.nowplaying.discovery

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * PREVIEW-PLAY-001 (owner, 2026-12-03): a preview clip is a plain audio file on Apple's public CDN or on
 * Deezer's, and the engine may only open a URL this gate accepts. With only yt-dlp hosts accepted, a
 * preview handed to the engine could never be opened, so a song with no full recording was silent and then
 * skipped - the owner's "even the preview doesn't play". These are the same hosts NativeHttp already
 * trusts for the page's own preview fetches.
 */
class PreviewHostTest {
  @Test
  fun `an apple public preview clip is openable`() {
    assertTrue(Downloads.urlAllowed("https://audio-ssl.itunes.apple.com/MZContent/audio/p.m4a"))
  }

  @Test
  fun `a deezer preview clip is openable`() {
    assertTrue(Downloads.urlAllowed("https://cdns-preview-9.dzcdn.net/stream/c-abc12345-5.mp3"))
  }

  @Test
  fun `an apple mzstatic clip is openable`() {
    assertTrue(Downloads.urlAllowed("https://is1-ssl.mzstatic.com/audio/abc/p.m4a"))
  }

  /** Negative control: widening this gate must not open the door to arbitrary hosts. */
  @Test
  fun `an unknown host is still refused`() {
    assertFalse(Downloads.urlAllowed("https://not-a-preview-host.example.com/a.mp3"))
  }

  /** Negative control: the scheme rule is unchanged - previews are https only. */
  @Test
  fun `a preview host over plain http is still refused`() {
    assertFalse(Downloads.urlAllowed("http://cdns-preview-9.dzcdn.net/stream/c-abc12345-5.mp3"))
  }

  /** Negative control: a lookalike suffix must not be enough. */
  @Test
  fun `a host that merely mentions a preview cdn is refused`() {
    assertFalse(Downloads.urlAllowed("https://dzcdn.net.evil.example.com/a.mp3"))
  }
}
