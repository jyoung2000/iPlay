package com.nowplaying.discovery

import java.io.ByteArrayOutputStream
import java.net.URL
import java.security.cert.Certificate
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HubDiscoveryTest {
  private val link = mapOf("library" to "fixture", "url" to "https://server.invalid", "secret" to "test-key", "preload" to true)
  private fun request(action: String) = JSONObject().put("library","fixture")
    .put("request",JSONObject().put("action",action).put("id","job-id"))
  private class Reply(url: URL): HttpsURLConnection(url) {
    val sent = ByteArrayOutputStream()
    var closed = false
    override fun connect() {}
    override fun disconnect() { closed = true }
    override fun usingProxy() = false
    override fun getCipherSuite() = "fixture"
    override fun getLocalCertificates(): Array<Certificate>? = null
    override fun getServerCertificates(): Array<Certificate> = emptyArray()
    override fun getResponseCode() = 200
    override fun getInputStream() = """{"id":"job-id"}""".byteInputStream()
    override fun getOutputStream() = sent
  }

  @Test fun pairedCatalogUsesTheLinkedServerAndBoundsOnlyInteractiveWaits() {
    for (background in listOf(false, true)) {
      val data = JSONObject().put("query", "Sade").put("limit", 10).put("background", background)
      lateinit var connection: Reply
      HubLink.pairedCatalog(data, link["url"] as String, "test-key", { true }) { Reply(it).also { c -> connection = c } }
      assertEquals("https://server.invalid/hub/youtube-public", connection.url.toString())
      assertFalse(connection.instanceFollowRedirects)
      assertEquals("Bearer test-key", connection.getRequestProperty("Authorization"))
      assertEquals(data.toString(), connection.sent.toString())
      assertEquals(if (background) 8000 else 2500, connection.connectTimeout)
      assertEquals(if (background) 25000 else 12000, connection.readTimeout)
      assertTrue(connection.closed)
    }
  }

  @Test fun changingThePairingDropsTheCatalogReplyBeforeFallback() {
    var paired = true
    assertThrows(IllegalStateException::class.java) {
      HubLink.pairedCatalog(JSONObject().put("query", "Sade"), "https://server.invalid", "test-key", { paired }) {
        paired = false
        Reply(it)
      }
    }
  }

  @Test fun usesPinnedHttpsAndOnlyReturnsTheCatalogResult() {
    lateinit var connection: Reply
    val result = HubLink.discover(request("start"),{link}) { Reply(it).also { c -> connection = c } }
    assertEquals("https://server.invalid/hub/discovery",connection.url.toString())
    assertFalse(connection.instanceFollowRedirects)
    assertEquals("Bearer test-key",connection.getRequestProperty("Authorization"))
    assertEquals("1",connection.getRequestProperty("X-jPlay"))
    assertEquals("job-id",result.getJSONObject("response").getString("id"))
    assertTrue(connection.closed)
    assertFalse(result.toString().contains("test-key"))
    assertFalse(connection.sent.toString().contains("test-key"))
  }

  @Test fun optOutDisconnectAndLibraryChangeSuppressDispatchAndStaleResults() {
    for (blocked in listOf(link-"secret",link+("preload" to false),link+("automatic" to false),link+("library" to "other"))) {
      val result = HubLink.discover(request("start"),{blocked}) { error("Unexpected connection") }
      assertTrue(result.getJSONObject("response").getBoolean("missing"))
    }
    for (changed in listOf(link+("preload" to false),link+("automatic" to false),link+("secret" to "new"))) {
      var current = link
      val result = HubLink.discover(request("status"),{current}) { url -> current=changed; Reply(url) }
      assertTrue(result.getJSONObject("response").getBoolean("missing"))
    }
    assertThrows(IllegalArgumentException::class.java) {
      HubLink.discover(request("unknown"),{link}) { error("Unexpected connection") }
    }
  }

  @Test fun cleanupAfterOptOutSendsOnlyJobIdAndAction() {
    val data = request("stop")
    data.getJSONObject("request").put("feedback","omit-me")
    lateinit var connection: Reply
    HubLink.discover(data,{link+("automatic" to false)}) { Reply(it).also { c -> connection = c } }
    val payload=JSONObject(connection.sent.toString())
    assertEquals(2,payload.length())
    assertEquals("stop",payload.getString("action"))
    assertEquals("job-id",payload.getString("id"))
  }
}
