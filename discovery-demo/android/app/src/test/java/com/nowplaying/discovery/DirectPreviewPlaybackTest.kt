package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

/** PREVIEW-FALLBACK-001: a resolved public clip is already audio, not a yt-dlp extraction job. */
class DirectPreviewPlaybackTest {
  @Test fun publicAudioIsResolvedWithoutYtdlpSetupOrDownload() {
    for (url in listOf(
      "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/a/p.m4a",
      "https://cdns-preview-9.dzcdn.net/stream/c-abc.mp3",
      "https://is1-ssl.mzstatic.com/audio/a.m4a",
    )) {
      val result = Streams.resolveResult(url)
      assertTrue("public preview must be direct audio: $url", result is StreamResult.Ok)
      val stream = (result as StreamResult.Ok).stream
      assertEquals(url, stream.url)
      assertTrue(stream.headers.isEmpty())
    }
  }
  @Test fun directAudioDoesNotAdmitCredentialsPortsLookalikesOrNonAudio() {
    for (url in listOf(
      "http://audio-ssl.itunes.apple.com/a.m4a",
      "https://user@audio-ssl.itunes.apple.com/a.m4a",
      "https://audio-ssl.itunes.apple.com:444/a.m4a",
      "https://audio-ssl.itunes.apple.com.evil.example/a.m4a",
      "https://cdns-preview-9.dzcdn.net/a.exe",
      "https://example.com/a.mp3",
    )) assertFalse(url, Streams.streamable(url))
  }
}
