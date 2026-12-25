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
  private val linked = link + mapOf("automatic" to true, "preload" to true)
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

  @Test fun queueOffersOnlyPublicCachedSongsAndSendsOnlyAnExactRequestedPair() {
    val calls = mutableListOf<Reply>()
    val manifest = copy(pair("ready",a),pair("fix +&?",b),pair("missing","https://soundcloud.com/a/missing"),
      pair("imported:secret",b),pair("/local/file",a),pair("file","file:///private"),pair("grant",a+"&code=private"))
    var streams = 0
    val work = HubLink.queueCopy(manifest,{linked},{url ->
      assertTrue(url in setOf(a,b,"https://soundcloud.com/a/missing"))
      when (url) {
        a -> HubMusicCopy.Audio(40,"audio/mp4","m4a") { error("Already on the server") }
        b -> HubMusicCopy.Audio(data.size.toLong(),"audio/mpeg","mp3") { streams++; data.inputStream() }
        else -> null
      }
    },{true}) { url ->
      assertEquals("/hub/queue-audio",url.path)
      val result = if (calls.isEmpty())
        """{"missing":[["absent","$b"],["ready","$b"],["fix +&?","$b"],["fix +&?","$b"]]}"""
      else """{"ok":true,"cached":true}"""
      Reply(url,result).also(calls::add)
    }
    assertEquals(1,work!!())
    assertEquals(2,streams) // one digest pass, one upload
    assertEquals(listOf("POST","PUT"),calls.map { it.requestMethod })
    val offered = JSONObject(calls.first().sent.toString())
    assertEquals("one",offered.getString("library"))
    assertEquals(JSONArray().put(pair("ready",a)).put(pair("fix +&?",b)).toString(),offered.getJSONArray("pairs").toString())
    val upload = calls.last()
    assertEquals("library=one&key=fix +&?&u=$b&ext=mp3",URLDecoder.decode(upload.url.query,"UTF-8"))
    assertEquals("audio/mpeg",upload.getRequestProperty("Content-Type"))
    val digest = java.security.MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
    assertEquals(digest,upload.getRequestProperty("X-jPlay-SHA256"))
    assertArrayEquals(data,upload.sent.toByteArray())
    for (call in calls) {
      assertEquals("Bearer local-test-token",call.getRequestProperty("Authorization"))
      assertEquals("1",call.getRequestProperty("X-jPlay"))
      assertEquals("hub.invalid",call.url.host)
      assertFalse(call.instanceFollowRedirects)
      assertTrue(call.closed)
    }
  }

  @Test fun automaticQueueCopyRequiresConsentPinnedAccountAndUnmeteredConnection() {
    val manifest = copy(pair("one",a))
    val changes = listOf(linked - "secret", linked - "automatic", linked + ("automatic" to false),
      linked + ("preload" to false), linked + ("library" to "other"), linked + ("url" to "https://new.invalid"),
      linked + ("secret" to "replacement"))
    for (state in changes.take(5)) {
      assertNull(HubLink.queueCopy(manifest,{state},{error("local")},{true}) { error("network") })
    }
    assertNull(HubLink.queueCopy(manifest,{linked},{error("local")},{false}) { error("network") })
    assertNull(HubLink.queueCopy(copy(*Array(101) { pair("song$it",a) }),{linked},{null},{true}) { error("network") })
    for (change in changes + listOf(linked)) {
      var state = linked
      var unmetered = true
      val work = HubLink.queueCopy(manifest,{state},{audio},{unmetered}) {
        assertNull(it.query)
        state = change
        if (change == linked) unmetered = false
        Reply(it,"""{"missing":[["one","$a"]]}""")
      }
      assertThrows(IllegalStateException::class.java) { work!!() }
    }
  }

  @Test fun alreadyHeldEvictedOrOversizedQueueFilesAreNeverUploaded() {
    for (reason in listOf("held","evicted","large","oversized reply")) {
      var offered = false
      val work = HubLink.queueCopy(copy(pair("one",a)),{linked},{
        when {
          reason == "large" -> HubMusicCopy.Audio(96L*1024*1024+1,"audio/mpeg","mp3") { error("too large") }
          offered && reason == "evicted" -> null
          else -> audio
        }
      },{true}) {
        assertNull(it.query)
        offered = true
        val rows = JSONArray()
        repeat(when(reason) { "held" -> 0; "oversized reply" -> 11; else -> 1 }) { rows.put(pair("one",a)) }
        Reply(it,JSONObject().put("missing",rows).toString())
      }
      assertEquals(0,work!!())
      assertEquals(reason != "large",offered)
    }
  }

  @Test fun existingServerJobDoesNotBlockTheNextApprovedQueueSong() {
    val calls = mutableListOf<Reply>()
    val work = HubLink.queueCopy(copy(pair("one",a),pair("two",b)),{linked},{audio},{true}) {
      when (calls.size) {
        0 -> Reply(it,"""{"missing":[["two","$b"],["one","$a"]]}""")
        1 -> Reply(it,"{}",409)
        else -> Reply(it,"""{"ok":true,"cached":true}""")
      }.also(calls::add)
    }
    assertEquals(1,work!!())
    assertTrue(calls[1].url.query.contains("key=two"))
    assertTrue(calls[2].url.query.contains("key=one"))
    assertTrue(calls.all { it.closed })
  }

  @Test fun readsOnlyTheIndexedPrivateCacheFileAndRechecksBeforeTheNextPass() {
    val directory = java.nio.file.Files.createTempDirectory("jplay-cache-test").toFile()
    val hash = java.security.MessageDigest.getInstance("SHA-256").digest(a.toByteArray()).joinToString("") { "%02x".format(it) }
    val file = java.io.File(directory, "$hash.opus")
    try {
      file.writeBytes(data)
      var available = true
      val cached = Downloads.queueCopy(a,directory) { if (available) file else null }!!
      assertEquals("audio/ogg",cached.mime)
      assertArrayEquals(data,cached.input()!!.use { it.readBytes() })
      available = false
      assertNull(cached.input())
      assertNull(Downloads.queueCopy(a,directory.parentFile!!) { file })
      assertNull(Downloads.queueCopy(b,directory) { file })
      assertNull(Downloads.queueCopy("imported:fixture",directory) { error("Never read an import") })
    } finally {
      file.delete()
      directory.delete()
    }
  }

  @Test fun aBadRecordingCannotBlockLaterFilesOrRepeatOnEachPoll() {
    val calls = mutableListOf<Reply>()
    fun upload() = HubLink.queueCopy(copy(pair("bad_recording",a),pair("good_recording",b)),{linked},{audio},{true}) {
      when (calls.size) {
        0 -> Reply(it,"""{"missing":[["bad_recording","$a"],["good_recording","$b"]]}""")
        1 -> Reply(it,"{}",415)
        2 -> Reply(it,"""{"ok":true,"cached":true}""")
        else -> Reply(it,"""{"missing":[]}""")
      }.also(calls::add)
    }!!.invoke()
    assertEquals(1,upload())
    assertEquals(0,upload())
    assertEquals(4,calls.size)
    assertEquals(JSONArray().put(pair("good_recording",b)).toString(),JSONObject(calls.last().sent.toString()).getJSONArray("pairs").toString())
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
