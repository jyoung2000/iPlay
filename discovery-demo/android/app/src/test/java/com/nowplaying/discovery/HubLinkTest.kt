package com.nowplaying.discovery

import com.nowplaying.discovery.engine.AudioBlocks
import java.io.IOException
import java.net.URL
import java.net.URLDecoder
import java.security.cert.Certificate
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HubLinkTest {
  @Test fun oldForegroundAndServiceResponsesCannotRollBackOrReviveAnEvictedSource() {
    val links = HubSources()
    val stale = links.begin()
    val fresh = links.begin()
    val page = "https://music.youtube.com/watch?v=fixture0001"
    // Each HTTP reply owns its JSON. Rejected replies must also be
    // stripped before they reach the WebView.
    fun held() = JSONObject("""{"cachedSources":[["track","$page"]]}""")
    fun empty() = JSONObject("""{"cachedSources":[]}""")
    assertTrue(links.receive(held(),fresh))
    val obsolete = empty()
    assertFalse(links.receive(obsolete,stale))
    assertFalse(obsolete.has("cachedSources"))
    assertEquals(page,links.get("track"))
    val late = links.begin()
    assertTrue(links.receive(empty(),links.begin()))
    assertFalse(links.receive(held(),late))
    assertFalse(links.holds(page))
    val fromOldAccount = links.begin()
    links.clear()
    assertFalse(links.receive(held(),fromOldAccount))
    assertNull(links.get("track"))
  }

  @Test fun onlyDecoderValidatedStartsCanBeAdvertisedAndReusedAcrossReaders() {
    val cache = HubPrefixes()
    val link = HubLink.Session("lib","client","session",true)
    val calls = mutableListOf<Reply>()
    fun start() = HubLink.streamBlocks(source,{ null },{ paired },prefixOnly=true,prepareStart=true) {
      Reply(it).also(calls::add)
    }!!.apply { prepareStart() }
    cache.put("invalid",link,10,start())
    assertTrue(cache.prepared(link,11).isEmpty())
    assertFalse(cache.hasStart("invalid"))
    assertNull(cache.retryProbe("invalid",link.copy(library="other"),11))
    assertNull(cache.retryProbe("invalid",link,600010))
    cache.retryProbe("invalid",link,11)!!.use { again ->
      val buf = ByteArray(16)
      assertEquals(16,again.readAt(100,buf,0,16))
      assertTrue(buf.contentEquals(bytes.copyOfRange(100,116)))
    }
    assertEquals(1,calls.size)
    cache.put("valid",link,12,start(),playable=true)
    assertTrue(cache.hasStart("valid"))
    assertNull(cache.retryProbe("valid",link,13))
    assertEquals(setOf("valid"),cache.prepared(link,13))
    assertTrue(cache.prepared(link.copy(client="other"),13).isEmpty())
    assertTrue(cache.prepared(link.copy(library="other"),13).isEmpty())
    assertTrue(cache.prepared(link.copy(preload=false),13).isEmpty())
    assertTrue(cache.prepared(link,600012).isEmpty())
    cache.take("valid",link,14)!!.close()
    val foreground = cache.take("valid",link,15)!!
    cache.retain { false }
    assertNull(cache.take("valid",link,16))
    foreground.use {
      val buf = ByteArray(16)
      assertEquals(16,it.readAt(100,buf,0,16))
      assertTrue(buf.contentEquals(bytes.copyOfRange(100,116)))
    }
    assertEquals(2,calls.size)
  }

  @Test fun fullQueueMappingsSurviveRestoreAndClearWithoutAcceptingExtraRows() {
    val links = HubSources()
    val rows = org.json.JSONArray()
    val url = "https://music.youtube.com/watch?v=fixture0011"
    val key = "catalog-" + "x".repeat(100)
    repeat(10_001) { rows.put(org.json.JSONArray().put(key+it).put(url)) }
    links.receive(JSONObject().put("cachedSources",rows))
    val restored = HubSources().also { it.restore(links.encode()) }
    assertEquals(url,restored.get(key+9999))
    assertNull(restored.get(key+10000))
    restored.receive(JSONObject())
    assertTrue(restored.holds(url))
    restored.receive(JSONObject().put("cachedSources",org.json.JSONArray()))
    assertFalse(restored.holds(url))
  }

  @Test fun queueResetAcknowledgementsCannotMoveBackwardsOrCrossPairings() {
    val session=HubLink.Session("l1","test-phone","s1",false)
    HubLink.acknowledgeReset(session.library,session.client,42)
    HubLink.acknowledgeReset(session.library,session.client,41)
    assertEquals(42L,HubLink.knownReset(session))
    assertEquals(42L,HubLink.knownReset(session.copy(id="s2",preload=true)))
    assertEquals(0L,HubLink.knownReset(session.copy(client="other")))
    assertEquals(0L,HubLink.knownReset(session.copy(library="other")))
  }
  @Test fun onlyPlaybackMaySkipTheLocalTransferEvenAfterPromotionToForeground() {
    assertTrue(Downloads.mayStreamInstead(true, "original", false, false))
    assertFalse(Downloads.mayStreamInstead(false, "original", false, false))
    assertFalse(Downloads.mayStreamInstead(true, "original", true, false))
    assertFalse(Downloads.mayStreamInstead(true, "original", false, true))
    assertFalse(Downloads.mayStreamInstead(true, "mp3", false, false))
  }

  @Test fun countersSeparateDockerStreamsFromCopiesAndSkippedTransfers() {
    val stats = HubTransfers()
    assertNull(stats.snapshot())
    stats.streamed()
    stats.streamed()
    stats.avoided()
    stats.failed()
    assertEquals("[2,1,0,1]", stats.snapshot().toString())
    stats.copied()
    assertEquals("[2,1,1,1]", stats.snapshot().toString())
  }

  @Test fun disabledSyncDoesNotOpenAStreamEvenWithAnOldMatch() {
    assertNull(HubLink.streamBlocks(source, { null }, { paired + ("automatic" to false) }) {
      error("must not contact Docker")
    })
  }

  @Test fun keyOnlyCarSelectionUsesOneAuthenticatedRangeAndForgetsTheLinkOnEviction() {
    val hints = HubSources()
    val page = "https://music.youtube.com/watch?v=fixture0001"
    hints.receive(JSONObject("""{"cachedSources":[["key","$page"],["private","$page&token=x"],["other","file:///private"]]}"""))
    assertNull(hints.get("private"))
    assertNull(hints.get("other"))
    hints.receive(JSONObject("{}"))
    val calls = mutableListOf<Reply>()
    HubLink.streamBlocks(checkNotNull(hints.get("key")), { null }, { paired }) { Reply(it).also(calls::add) }!!.use {
      assertEquals(0, calls.single().start)
      assertEquals("Bearer private-token", calls.single().headers["Authorization"])
      assertEquals(page, URLDecoder.decode(calls.single().url.query.removePrefix("u="), "UTF-8"))
    }
    hints.receive(JSONObject("""{"cachedSources":[]}"""))
    assertNull(hints.get("key"))
    hints.receive(JSONObject("""{"cachedSources":[["key","https://soundcloud.com/artist/track"]]}"""))
    assertEquals("https://soundcloud.com/artist/track", hints.get("key"))
    hints.clear()
    assertNull(hints.get("key"))
  }

  @Test fun acceptsAnHttpsOrigin() {
    assertEquals("https://jplay.jymedia.cc",HubLink.origin("https://jplay.jymedia.cc/"))
    assertEquals("https://server.example:8443",HubLink.origin("https://server.example:8443"))
  }
  @Test fun youtubeConsentOnlyOpensThePairedServerWithOneTicket() {
    val host = "https://hub.example:8443"
    val ticket = "a".repeat(43)
    val path = "/hub/youtube/launch?ticket=$ticket"
    assertEquals(host + path, HubLink.youtubeLaunch("$host/", host + path))
    for (url in listOf("https://other.example$path", "https://hub.example$path", "$host/other$path",
        "$host$path&next=elsewhere", "$host$path#fragment", "$host${path.dropLast(1)}")) {
      assertThrows(IllegalArgumentException::class.java) { HubLink.youtubeLaunch(host, url) }
    }
  }
  @Test fun rejectsUntrustedAddressForms() {
    for (address in listOf("http://test.example","//host","https://user@host",
        "https://test.example/data","https://test.example?token=1","https://test.example#fragment")) {
      assertTrue(address,runCatching { HubLink.origin(address) }.isFailure)
    }
  }

  private val source = "https://music.youtube.com/watch?v=fixture&list=A+B"
  private val paired = mapOf("url" to "https://hub.example", "preload" to true, "secret" to "private-token")
  private val bytes = ByteArray(AudioBlocks.BLOCK * 5) { (it % 127).toByte() }

  private inner class Reply(url: URL, val status: Int = 206, val mime: String = "audio/mpeg",
                            val format: String = "mp3", val range: String? = null) : HttpsURLConnection(url) {
    val headers = mutableMapOf<String, String>()
    val start get() = headers.getValue("Range").removePrefix("bytes=").substringBefore("-").toInt()
    val body by lazy { bytes.inputStream(start, bytes.size - start) }
    var disconnected = false
    override fun connect() {}
    override fun disconnect() { disconnected = true }
    override fun usingProxy() = false
    override fun getCipherSuite() = "fixture"
    override fun getLocalCertificates(): Array<Certificate>? = null
    override fun getServerCertificates(): Array<Certificate> = emptyArray()
    override fun setRequestProperty(key: String, value: String) { headers[key] = value }
    override fun getResponseCode() = status
    override fun getContentType() = mime
    override fun getContentLengthLong() = (bytes.size - start).toLong()
    override fun getHeaderField(name: String?) = when (name) {
      "X-Jplay-Format" -> format
      "Content-Range" -> range ?: "bytes $start-${bytes.lastIndex}/${bytes.size}"
      else -> null
    }
    override fun getInputStream() = body
  }

  @Test fun warmedBlocksAreBoundedConsumedOnceAndNeverCrossPairings() {
    val cache = HubPrefixes()
    val link = HubLink.Session("library","phone","session",true)
    val calls = mutableListOf<Reply>()
    for (i in 0..51) {
      val blocks = HubLink.streamBlocks(source, { null }, { paired }, true) { Reply(it).also(calls::add) }!!
      blocks.keepPrefix()
      cache.put("url$i",link,1,blocks)
    }
    assertTrue(calls.all { it.disconnected })
    assertNull(cache.take("url0",link,2))
    assertNull(cache.take("url1",link.copy(client="other"),2))
    assertNull(cache.take("url2",link.copy(library="other"),2))
    assertNull(cache.take("url3",link.copy(preload=false),2))
    cache.take("url6",link,2)!!.use { blocks ->
      assertEquals(16,blocks.readAt(0,ByteArray(16),0,16))
      assertEquals(52,calls.size)
    }
    assertNull(cache.take("url6",link,2))
    assertNull(cache.take("url7",link,600001))
    cache.clear()
    assertNull(cache.take("url8",link,2))
  }

  @Test fun timeoutDoesNotSuppressTheNextConfirmedSongOrRetryAnUnknownFile() {
    var requests = 0
    fun open(confirmed: Boolean, backoff: Boolean, succeedsAt: Int) =
      HubLink.streamBlocks(source, { null }, { paired }, confirmed = confirmed, backingOff = backoff) {
        if (++requests != succeedsAt) throw java.net.SocketTimeoutException()
        Reply(it)
      }
    assertThrows(java.net.SocketTimeoutException::class.java) { open(false, false, 99) }
    assertEquals(1, requests)
    assertNull(open(false, true, 99))
    assertEquals(1, requests)
    open(true, true, 2)!!.close()
    assertThrows(java.net.SocketTimeoutException::class.java) { open(true, true, 99) }
    assertEquals(3, requests)
    open(true, false, 5)!!.close()
    assertThrows(java.net.SocketTimeoutException::class.java) { open(true, false, 99) }
    assertEquals(7, requests)
  }

  @Test fun pairedStreamStartsAfterOneBlockAndAuthenticatesEachSeekWithoutRedirects() {
    val calls = mutableListOf<Reply>()
    HubLink.streamBlocks(source, { null }, { paired }) { Reply(it).also(calls::add) }!!.use { reader ->
      val first = calls.single()
      assertEquals(0, first.start)
      assertEquals(bytes.size - AudioBlocks.BLOCK, first.body.available())
      val pos = 3 * AudioBlocks.BLOCK
      val buffer = ByteArray(20)
      assertEquals(buffer.size, reader.readAt(pos.toLong(), buffer, 0, buffer.size))
      assertTrue(buffer.contentEquals(bytes.copyOfRange(pos, pos + buffer.size)))
      assertEquals(listOf(0, pos), calls.map { it.start })
    }
    for (c in calls) {
      assertEquals("https://hub.example/local-audio", c.url.toString().substringBefore('?'))
      assertEquals(source, URLDecoder.decode(c.url.query.removePrefix("u="), "UTF-8"))
      assertEquals("Bearer private-token", c.headers["Authorization"])
      assertEquals("identity", c.headers["Accept-Encoding"])
      assertFalse(c.instanceFollowRedirects)
      assertFalse(c.useCaches)
      assertTrue(c.connectTimeout in 1..1500 && c.readTimeout in 1..2000)
      assertTrue(c.disconnected)
    }
  }

  @Test fun restoredSourcesRequireRecentConfirmation() {
    assertTrue(recentSourceSnapshot(1000L,1200L))
    assertFalse(recentSourceSnapshot(0L,1200L))
    assertFalse(recentSourceSnapshot(1201L,1200L))
    assertFalse(recentSourceSnapshot(1000L,301000L))
  }

  @Test fun persistedCarHintsCanOnlyRestorePublicPages() {
    val hints=HubSources()
    hints.restore("""[["fixture","https://music.youtube.com/watch?v=fixture0011"],["private","file:///folder"]]""")
    val revived=HubSources().also { it.restore(hints.encode()) }
    assertTrue(revived.holds("https://music.youtube.com/watch?v=fixture0011"))
    assertNull(revived.get("private"))
    assertNull(HubSources().also { it.restore("broken") }.get("fixture"))
  }

  @Test fun warmRequestReadsOnlyOneBlockThenReusesItAndContinuesAtExactOffset() {
    val calls=mutableListOf<Reply>()
    HubLink.streamBlocks(source,{null},{paired},prefixOnly=true) { Reply(it).also(calls::add) }!!.use { reader ->
      assertEquals("bytes=0-16383",calls.single().headers["Range"])
      reader.keepPrefix()
      assertTrue(calls.single().disconnected)
      val block=ByteArray(AudioBlocks.BLOCK)
      assertEquals(block.size,reader.readAt(0,block,0,block.size))
      assertEquals(1,calls.size)
      assertEquals(block.size,reader.readAt(block.size.toLong(),block,0,block.size))
      assertEquals("bytes=16384-",calls.last().headers["Range"])
      assertEquals(2,calls.size)
      assertTrue(block.contentEquals(bytes.copyOfRange(block.size,2*block.size)))
    }
  }

  @Test fun noRequestsForOptOutUnpairedOrNonProviderSongs() {
    for (state in listOf(paired - "preload", paired - "secret", paired - "url",
                         paired + mapOf("preload" to false, "folders" to true))) {
      assertNull(HubLink.streamBlocks(source, { null }, { state }) { error("unexpected request") })
    }
    assertNull(HubLink.streamBlocks("file:///song", { null }, { paired }) { error("unexpected request") })
  }

  @Test fun missesRedirectsAndInvalidAudioCloseImmediatelyForProviderFallback() {
    val invalid = listOf<(URL) -> Reply>(
      { Reply(it, 404) }, { Reply(it, 401) }, { Reply(it, 302) }, { Reply(it, 200) },
      { Reply(it, mime = "text/html") }, { Reply(it, format = "json") },
      { Reply(it, range = "bytes 1-199/200") }, { Reply(it, range = "bytes 0-1/999999999") },
    )
    for (reply in invalid) {
      val calls = mutableListOf<Reply>()
      assertThrows(IOException::class.java) {
        HubLink.streamBlocks(source, { null }, { paired }) { reply(it).also(calls::add) }
      }
      assertTrue(calls.single().disconnected)
    }
  }

  @Test fun seeksAfterUnlinkOrServerChangeCannotReuseCredentials() {
    for (next in listOf(paired - "secret", paired + ("url" to "https://another.example"), paired + ("preload" to false))) {
      var state = paired
      var calls = 0
      HubLink.streamBlocks(source, { null }, { state }) { calls++; Reply(it) }!!.use { reader ->
        state = next
        assertThrows(IOException::class.java) { reader.readAt(3L * AudioBlocks.BLOCK, ByteArray(1), 0, 1) }
        assertEquals(1, calls)
      }
    }
  }
}
