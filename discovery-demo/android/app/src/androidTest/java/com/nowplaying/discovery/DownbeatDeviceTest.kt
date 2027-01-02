package com.nowplaying.discovery

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.SystemClock
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.DecodedSource
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/** Opt-in live check on an isolated QA install. The source is a short spoken
 * clip. The pending MediaStore row stays private and is deleted after decoding. */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class DownbeatDeviceTest {
  @Test fun heldAudioExportsWithoutContactingYouTube() {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val link = "https://www.youtube.com/watch?v=" + java.util.UUID.randomUUID().toString().take(11)
    val prefs = context.getSharedPreferences("airwave-library", Context.MODE_PRIVATE)
    check(!prefs.contains(link))
    val file = File.createTempFile("downbeat-test-", ".wav", context.cacheDir)
    try {
      val rate = 24000
      val bytes = rate * 2 * 3
      val wave = ByteBuffer.allocate(44 + bytes).order(ByteOrder.LITTLE_ENDIAN)
      wave.put("RIFF".toByteArray()).putInt(36 + bytes).put("WAVEfmt ".toByteArray()).putInt(16)
        .putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
        .put("data".toByteArray()).putInt(bytes)
      repeat(bytes / 2) { wave.putShort(if (it % 48 < 24) 2000 else -2000) }
      file.writeBytes(wave.array())
      prefs.edit().putString(link, Uri.fromFile(file).toString()).apply()
      val held = Downloads.handle(context, JSONObject().put("op", "local").put("source", "downbeat").put("url", link))
      assertEquals(file.length(), held.getJSONObject("file").getLong("bytes"))
      exportAndDecode(context, link)
    } finally {
      check(prefs.edit().remove(link).commit())
      file.delete()
    }
  }

  @Test fun anonymousSpeechToMp3() {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    assumeTrue(context.packageName.endsWith(".coldqa"))
    assumeTrue(InstrumentationRegistry.getArguments().getString("downbeatLive") == "1")
    val link = "https://music.youtube.com/watch?v=jNQXAC9IVRw"
    YtCookies.init(context)
    assertFalse(YtCookies.status().saved)
    assertNull(Downloads.localFile(context, link))
    val start = JSONObject().put("op", "start").put("tool", "yt-dlp").put("source", "downbeat")
      .put("url", link).put("cache", true).put("offline", true).put("format", "original")
    val job = Downloads.handle(context, start).getJSONObject("job")
    assertEquals("downbeat", job.getString("source"))
    val lookup = JSONObject().put("op", "local").put("source", "downbeat").put("url", link)
    val end = SystemClock.elapsedRealtime() + 150_000
    var status = Downloads.handle(context, lookup)
    while (status.optBoolean("running") && SystemClock.elapsedRealtime() < end) {
      Thread.sleep(500)
      status = Downloads.handle(context, lookup)
    }
    val reason = status.optString("error").replace(Regex("""https?://\S+|[\w=-]{32,}"""), "[redacted]")
    assertTrue("No file. " + reason.take(180), (status.optJSONObject("file")?.optLong("bytes") ?: 0L) > 0)
    try {
      exportAndDecode(context, link)
    } finally {
      Downloads.handle(context, JSONObject().put("op", "evict").put("url", link))
    }
  }

  private fun exportAndDecode(context: Context, link: String) {
    val song = JSONObject().put("url", link).put("n", 1).put("title", "Downbeat test")
    val export = AudioExport.parse(JSONObject().put("zip", false).put("total", 1)
      .put("source", "downbeat").put("songs", JSONArray().put(song)))
    val destination = requireNotNull(context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
      ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, "jplay-downbeat-test.mp3")
        put(MediaStore.MediaColumns.MIME_TYPE, "audio/mpeg")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }))
    try {
      assertEquals(1, export.save(context, destination).getInt("saved"))
      DecodedSource(context, destination).use { audio ->
        assertTrue(audio.awaitStart(5000))
        val pcm = Array(2) { FloatArray(1024) }
        assertTrue((1..100).any {
          val frames = audio.read(pcm, 0, 1024)
          (0 until frames).any { abs(pcm[0][it]) > 0.001f }
        })
      }
    } finally {
      context.contentResolver.delete(destination, null, null)
    }
  }
}
