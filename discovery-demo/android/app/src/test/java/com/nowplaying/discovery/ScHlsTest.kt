package com.nowplaying.discovery

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** SC-STREAM-001: SoundCloud songs stream from their HLS pieces. */
class ScHlsTest {
  private fun track(policy: String, vararg t: Triple<String, String, String>) = JSONObject().put("policy", policy).put(
    "media",
    JSONObject().put("transcodings", org.json.JSONArray().apply {
      for ((protocol, mime, preset) in t) put(
        JSONObject().put("url", "https://api-v2.soundcloud.com/media/x/$preset/$protocol").put("preset", preset)
          .put("format", JSONObject().put("protocol", protocol).put("mime_type", mime)),
      )
    }),
  )

  @Test fun `only SoundCloud song pages are handled`() {
    assertTrue(ScHls.handles("https://soundcloud.com/user-290523936/stayed-together"))
    assertTrue(ScHls.handles("https://m.soundcloud.com/a/b"))
    assertFalse(ScHls.handles("https://music.youtube.com/watch?v=H4RELGc9su8"))
    assertFalse(ScHls.handles("https://soundcloud.com.evil.example/a/b"))
    assertFalse(ScHls.handles(null))
  }

  @Test fun `fetches stay on SoundCloud's own https hosts`() {
    assertTrue(ScHls.allowedFetch("https://api-v2.soundcloud.com/resolve?url=x"))
    assertTrue(ScHls.allowedFetch("https://playback.media-streaming.soundcloud.cloud/abc/aac_160k/1.m4s"))
    assertTrue(ScHls.allowedFetch("https://a-v2.sndcdn.com/assets/0-abc.js"))
    assertFalse(ScHls.allowedFetch("http://api-v2.soundcloud.com/resolve"))
    assertFalse(ScHls.allowedFetch("https://127.0.0.1/x"))
    assertFalse(ScHls.allowedFetch("https://user@api-v2.soundcloud.com/x"))
    assertFalse(ScHls.allowedFetch("https://api-v2.soundcloud.com:8443/x"))
  }

  @Test fun `the 160k AAC stream is chosen, as measured on real tracks`() {
    val t = track(
      "ALLOW",
      Triple("hls", "audio/mpeg", "mp3_1_0"),
      Triple("hls", "audio/mp4; codecs=\"mp4a.40.2\"", "aac_96k"),
      Triple("hls", "audio/mp4; codecs=\"mp4a.40.2\"", "aac_160k"),
      Triple("hls", "audio/ogg; codecs=\"opus\"", "opus_0_0"),
    )
    assertEquals("https://api-v2.soundcloud.com/media/x/aac_160k/hls", ScHls.pickTranscoding(t))
  }

  @Test fun `a preview-only track or a track with no AAC HLS is not streamed`() {
    assertNull(ScHls.pickTranscoding(track("SNIP", Triple("hls", "audio/mp4", "aac_160k"))))
    assertNull(ScHls.pickTranscoding(track("ALLOW", Triple("hls", "audio/ogg; codecs=\"opus\"", "opus_0_0"))))
    assertNull(ScHls.pickTranscoding(track("ALLOW", Triple("progressive", "audio/mpeg", "mp3_0_0"))))
  }

  @Test fun `the playlist lists the header piece first, then the audio pieces in order`() {
    val base = "https://playback.media-streaming.soundcloud.cloud/abc/aac_160k/playlist.m3u8?expires=1"
    val list = ScHls.parsePlaylist(
      """
      #EXTM3U
      #EXT-X-VERSION:7
      #EXT-X-TARGETDURATION:10
      #EXT-X-MAP:URI="https://playback.media-streaming.soundcloud.cloud/abc/init.mp4"
      #EXTINF:10.007800,
      https://playback.media-streaming.soundcloud.cloud/abc/0.m4s
      #EXTINF:9.984580,
      1.m4s
      #EXT-X-ENDLIST
      """.trimIndent(),
      base,
    )
    assertEquals(
      listOf(
        "https://playback.media-streaming.soundcloud.cloud/abc/init.mp4",
        "https://playback.media-streaming.soundcloud.cloud/abc/0.m4s",
        "https://playback.media-streaming.soundcloud.cloud/abc/aac_160k/1.m4s",
      ),
      list.parts,
    )
    assertEquals(19_992_380L, list.durationUs)
    assertTrue(list.hasInit)
    assertEquals(listOf(0L, 10_007_800L), list.startsUs)
  }

  @Test fun `a seek view is the header piece plus the pieces from the one holding the target`() {
    val bytes = listOf("H".toByteArray(), "00".toByteArray(), "11".toByteArray(), "22".toByteArray())
    val pieces = HlsPieces(4) { i -> HlsPieces.Part(bytes[i].size.toLong(), ByteArrayInputStream(bytes[i])) }
    val opened = ScHls.Opened(pieces, ScHls.Playlist(listOf("h", "a", "b", "c"), 30_000_000, true, listOf(0, 10_000_000, 20_000_000)))
    fun whole(from: Long): String {
      val out = java.io.ByteArrayOutputStream(); val buf = ByteArray(16); var at = 0L
      while (true) { val n = pieces.readAt(opened.indicesFrom(opened.pieceAt(from)), at, buf, 0, buf.size); if (n < 0) break; out.write(buf, 0, n); at += n }
      return out.toString()
    }
    assertEquals("H001122", whole(0))
    assertEquals("H1122", whole(15_000_000))
    assertEquals("H22", whole(29_000_000))
    assertEquals("H22", whole(99_000_000))
    pieces.close()
  }

  @Test(expected = IllegalArgumentException::class) fun `an encrypted playlist is refused`() {
    ScHls.parsePlaylist("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\n#EXTINF:10,\n0.m4s\n", "https://playback.media-streaming.soundcloud.cloud/a/p.m3u8")
  }

  @Test(expected = IllegalArgumentException::class) fun `a piece on another host is refused`() {
    ScHls.parsePlaylist("#EXTM3U\n#EXTINF:10,\nhttps://evil.example/0.m4s\n", "https://playback.media-streaming.soundcloud.cloud/a/p.m3u8")
  }

  @Test fun `the client id is read from SoundCloud's scripts`() {
    val home = """<script crossorigin src="https://a-v2.sndcdn.com/assets/0-a.js"></script><script crossorigin src="https://a-v2.sndcdn.com/assets/49-b.js"></script>"""
    assertEquals(listOf("https://a-v2.sndcdn.com/assets/0-a.js", "https://a-v2.sndcdn.com/assets/49-b.js"), ScHls.scriptUrls(home))
    assertEquals("AbCdEfGhIjKlMnOpQrStUvWxYz012345", ScHls.clientIdIn("""x={client_id:"AbCdEfGhIjKlMnOpQrStUvWxYz012345",env:"production"}"""))
    assertNull(ScHls.clientIdIn("nothing here"))
  }

  @Test fun `the pieces read as one continuous song, across piece boundaries`() {
    val parts = listOf("HEAD".toByteArray(), "aaaaa".toByteArray(), "bbb".toByteArray())
    val p = HlsPieces(parts.size) { i -> HlsPieces.Part(parts[i].size.toLong(), ByteArrayInputStream(parts[i])) }
    val whole = ByteArray(12)
    var at = 0
    while (at < 12) { val n = p.readAt(at.toLong(), whole, at, 12 - at); assertTrue(n > 0); at += n }
    assertArrayEquals("HEADaaaaabbb".toByteArray(), whole)
    assertEquals(12L, p.size())
    assertEquals(-1, p.readAt(12, ByteArray(4), 0, 4))
    val mid = ByteArray(3)
    assertEquals(3, p.readAt(5, mid, 0, 3))
    assertArrayEquals("aaa".toByteArray(), mid)
    p.close()
  }

  @Test fun `an early read waits for its piece instead of failing`() {
    val gate = CountDownLatch(1)
    val p = HlsPieces(2) { i ->
      if (i == 1) gate.await(5, TimeUnit.SECONDS)
      HlsPieces.Part(4, ByteArrayInputStream(if (i == 0) "init".toByteArray() else "song".toByteArray()))
    }
    val t = Thread { Thread.sleep(150); gate.countDown() }.apply { start() }
    val buf = ByteArray(4)
    val t0 = System.nanoTime()
    assertEquals(4, p.readAt(4, buf, 0, 4))
    assertTrue((System.nanoTime() - t0) / 1_000_000 >= 100)
    assertArrayEquals("song".toByteArray(), buf)
    t.join(); p.close()
  }

  @Test(expected = IOException::class) fun `a failed piece fails the read rather than hanging`() {
    val p = HlsPieces(2) { i -> if (i == 1) throw IOException("HTTP 403") else HlsPieces.Part(4, ByteArrayInputStream("init".toByteArray())) }
    p.readAt(4, ByteArray(4), 0, 4)
  }

  @Test fun `a short piece is a failure, not silent corruption`() {
    val p = HlsPieces(1) { HlsPieces.Part(10, ByteArrayInputStream("abc".toByteArray())) }
    try { p.readAt(0, ByteArray(3), 0, 3); throw AssertionError("expected a failure") } catch (_: IOException) {}
  }
}
