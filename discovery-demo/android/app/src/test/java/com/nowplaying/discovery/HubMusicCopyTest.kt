package com.nowplaying.discovery

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import java.net.URLDecoder
import java.security.cert.Certificate
import javax.net.ssl.HttpsURLConnection
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class HubMusicCopyTest {
  private val link = mapOf("url" to "https://hub.invalid", "library" to "one", "secret" to "local-test-token",
    "folders" to true, "automatic" to false, "preload" to false)
  private val a = "https://music.youtube.com/watch?v=fixture0001"
  private val b = "https://soundcloud.com/example/held"
  private val policy = """{"personal":true,"allowSaved":true,"savedCopy":true}"""
  private val empty = """{"saved":[],"full":false}"""
  private val data = "ID3-test-file".toByteArray()
  private val audio = HubMusicCopy.Audio(data.size.toLong(),"audio/mpeg",null) { data.inputStream() }
  private fun pair(key: String, url: String) = JSONArray().put(key).put(url)
  private fun JSONArray.strings() = List(length()) { getString(it) }
  private fun copy(vararg pairs: JSONArray) = JSONObject().put("library","one").put("pairs",JSONArray(pairs.toList()))
  private fun list() = JSONObject().put("library","one").put("op","save-list").put("total",5)
    .put("songs",JSONArray().put(JSONObject().put("key","one").put("url",a)))

  private class Reply(url: URL, val body: String, val status: Int = 200) : HttpsURLConnection(url) {
    val sent = ByteArrayOutputStream()
    var closed = false
    override fun connect() {}
    override fun disconnect() { closed = true }
    override fun usingProxy() = false
    override fun getCipherSuite() = "fixture"
    override fun getLocalCertificates(): Array<Certificate>? = null
    override fun getServerCertificates(): Array<Certificate> = emptyArray()
    override fun getResponseCode() = status
    override fun getInputStream() = body.byteInputStream()
    override fun getOutputStream() = sent
  }

  @Test fun retainsDockerHitsUploadsOnlyDeviceFilesAndReportsUnavailableSongs() {
    val calls = mutableListOf<Reply>()
    val local = mutableListOf<String>()
    val key = "test:+ &?"
    val response = HubLink.copySaved(copy(pair("remote",a),pair(key,b),pair("missing","https://soundcloud.com/example/absent")),
      {link}, {url -> local.add(url); if (url == b) audio else null}) { url ->
      val body = when (url.path) {
        "/hub/work" -> policy
        "/hub/saved-cache" -> """{"saved":["remote"],"full":false}"""
        "/hub/audio" -> """{"ok":true,"saved":["test:+ &?"]}"""
        else -> error("Unexpected request")
      }
      Reply(url,body).also(calls::add)
    }
    assertEquals(listOf("/hub/work","/hub/saved-cache","/hub/audio"),calls.map { it.url.path })
    assertEquals(listOf(b,"https://soundcloud.com/example/absent"),local)
    val put = calls.last()
    assertEquals("PUT",put.requestMethod)
    assertEquals("audio/mpeg",put.getRequestProperty("Content-Type"))
    assertEquals("u=$b&ext=mp3&key=$key",URLDecoder.decode(put.url.query,"UTF-8"))
    assertArrayEquals(data,put.sent.toByteArray())
    assertEquals("retain",JSONObject(calls[1].sent.toString()).getString("action"))
    assertEquals(listOf("remote",key),response.getJSONArray("saved").strings())
    assertEquals(listOf("missing"),response.getJSONArray("missing").strings())
    assertFalse(response.getBoolean("full"))
    for (call in calls) {
      assertEquals("hub.invalid",call.url.host)
      assertEquals("Bearer local-test-token",call.getRequestProperty("Authorization"))
      assertFalse(call.instanceFollowRedirects)
      assertTrue(call.closed)
    }
  }

  @Test fun cancelledLinksAreRejectedBeforeFileAccessAndStaleRepliesAreIgnored() {
    for (change in listOf(link - "secret",link + ("url" to "https://other.invalid"),link + ("library" to "two"),
        link + ("secret" to "new-token"),link + ("folders" to false))) {
      var state = link
      var calls = 0
      val error = assertThrows(IllegalStateException::class.java) {
        HubLink.copySaved(list(),{state},{error("No local file lookup expected")},folder=true) {
          calls++
          state = change
          Reply(it,policy)
        }
      }
      assertTrue(error.message!!.contains("link changed"))
      assertEquals(1,calls)
    }
    var calls = 0
    assertThrows(IllegalStateException::class.java) {
      HubLink.copySaved(copy(pair("one",a)).put("library","other"),{link},{null}) { calls++; Reply(it,policy) }
    }
    assertEquals(0,calls)
  }

  @Test fun boundedInputAndPermissionsFailClosedWithoutSendingAudio() {
    val invalid = listOf(copy(),copy(*Array(9) { pair("key$it",a) }), copy(pair("","https://soundcloud.com/a/b")),
      copy(pair("x".repeat(201),a)),copy(pair("x","file:///local.mp3")),copy(pair("x",a+"#token")),
      copy(pair("x",a),pair("x",b)))
    for (input in invalid) {
      assertThrows(IllegalStateException::class.java) {
        HubLink.copySaved(input,{link},{error("unexpected lookup")}) {
          assertEquals("/hub/work",it.path)
          Reply(it,policy)
        }
      }
    }
    for ((body,message) in listOf("""{"personal":true}""" to "Update", """{"allowSaved":false}""" to "admin")) {
      val error = assertThrows(IllegalStateException::class.java) {
        HubLink.copySaved(copy(pair("one",a)),{link},{error("no lookup")}) {
          assertEquals("/hub/work",it.path)
          Reply(it,body)
        }
      }
      assertTrue(error.message!!.contains(message))
    }
  }

  @Test fun folderUsesPrivateRetentionAndLegacyPhonesStillUseTheSharedManifest() {
    val privateResult = HubLink.copySaved(list(),{link},{error("already retained")},folder=true) {
      when (it.path) {
        "/hub/work" -> Reply(it,policy)
        "/hub/saved-cache" -> Reply(it,"""{"saved":["one"],"full":false}""")
        else -> error("private library must never touch shared folders")
      }
    }
    assertEquals(1,privateResult.getInt("held"))
    assertEquals(5,privateResult.getInt("total"))
    var manifests = 0
    val legacy = HubLink.copySaved(list(),{link},{error("already retained")},folder=true) {
      when (it.path) {
        "/hub/work" -> Reply(it,"""{"personal":false}""")
        "/hub/downloads" -> Reply(it,if (manifests++ == 0) """{"items":{"$a":{"kept":true}}}""" else """{"held":1}""")
        else -> error("unexpected path")
      }
    }
    assertEquals(2,manifests)
    assertEquals(1,legacy.getInt("held"))
  }

  @Test fun uploadPolicyErrorsAreActionableAndDoNotExposeTheSourceOrToken() {
    for ((status,reason) in listOf(401 to "Pair",403 to "admin",503 to "temporarily",200 to "confirm")) {
      val error = assertThrows(IllegalStateException::class.java) {
        HubLink.copySaved(copy(pair("one",a)),{link},{audio}) {
          when (it.path) {
            "/hub/work" -> Reply(it,policy)
            "/hub/saved-cache" -> Reply(it,empty)
            else -> Reply(it,"""{"ok":true,"saved":["wrong-key"]}""",status)
          }
        }
      }
      assertTrue(error.message!!,error.message!!.contains(reason))
      assertFalse(error.message!!.contains(a))
    }
    val network = assertThrows(IllegalStateException::class.java) {
      HubLink.copySaved(copy(pair("one",a)),{link},{audio}) { throw IOException("local-test-token: $a") }
    }
    assertFalse(network.message!!.contains("local-test-token"))
    assertFalse(network.message!!.contains(a))
  }

  @Test fun quotaReturnsPartialResultsAndRetryCanResumeWithoutUploadingAgain() {
    var count = 0
    var held = """{"saved":["one"],"full":false}"""
    fun attempt() = HubLink.copySaved(copy(pair("one",a),pair("two",b)),{link},{audio}) {
      when (it.path) {
        "/hub/work" -> Reply(it,policy)
        "/hub/saved-cache" -> Reply(it,held)
        else -> { count++; Reply(it,"{}",507) }
      }
    }
    val first = attempt()
    assertTrue(first.getBoolean("full"))
    assertEquals(listOf("one"),first.getJSONArray("saved").strings())
    assertEquals(listOf("two"),first.getJSONArray("missing").strings())
    held = """{"saved":["one","two"],"full":false}"""
    assertEquals(2,attempt().getJSONArray("saved").length())
    assertEquals(1,count)
  }

  @Test fun readOnlyMatchesReturnOnlyPublicPagesEvenWithAutomaticSyncDisabled() {
    lateinit var request: Reply
    val result = HubLink.copySaved(JSONObject().put("library","one"),{link},{error("unexpected lookup")},matchesOnly=true) {
      assertEquals("/hub/saved-cache",it.path)
      Reply(it,"""{"sources":[["one","$a"],["two","file:///tmp/local"],["three","$a&token=hidden"]]}""").also { r -> request=r }
    }
    assertEquals("match",JSONObject(request.sent.toString()).getString("action"))
    val sources = result.getJSONArray("sources")
    assertEquals(1,sources.length())
    assertEquals(listOf("one",a),sources.getJSONArray(0).strings())
  }
}
