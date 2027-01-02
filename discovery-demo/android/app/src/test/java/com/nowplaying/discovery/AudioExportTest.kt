package com.nowplaying.discovery

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.zip.ZipInputStream
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AudioExportTest {
  @get:Rule val temp = TemporaryFolder()

  private fun row(n: Int) = JSONObject().put("n", n).put("artist", "Artist").put("title", "Song")
    .put("url", "https://music.youtube.com/watch?v=fixture0001")

  private fun plan(zip: Boolean, total: Int, vararg songs: JSONObject): AudioExport =
    AudioExport.parse(JSONObject().put("zip", zip).put("total", total).put("songs", JSONArray(songs.toList())))

  @Test fun zipKeepsQueuePositionsRepeatsAndGapsWithoutBlankEntries() {
    val export = plan(true, 10000, row(10000), row(3), row(2), row(1))
    val staged = temp.newFile()
    val output = ByteArrayOutputStream()
    val visited = mutableListOf<Int>()
    val count = export.write(output) { song ->
      visited += song.position
      if (song.position == 2) null else staged.apply { writeText("fixture-" + song.position) }
    }
    assertEquals(listOf(1,2,3,10000), visited)
    assertEquals(3, count)
    assertEquals("application/zip", export.type)
    assertEquals(10000, export.result(count).getInt("total"))
    val entries = linkedMapOf<String, String>()
    ZipInputStream(output.toByteArray().inputStream()).use { archive ->
      while (true) {
        val entry = archive.nextEntry ?: break
        entries[entry.name] = String(archive.readBytes())
      }
    }
    assertEquals(listOf("00001 - Artist - Song.mp3", "00003 - Artist - Song.mp3", "10000 - Artist - Song.mp3"), entries.keys.toList())
    assertEquals(listOf("fixture-1", "fixture-3", "fixture-10000"), entries.values.toList())
  }

  @Test fun discoverExportsBothWatchHostsBeyondThePreloadWindow() {
    val rows = (1..65).map { n ->
      val host = if (n % 2 == 0) "www" else "music"
      row(n).put("url", "https://$host.youtube.com/watch?v=ziptest" + n.toString().padStart(4, '0'))
    }
    val export = plan(true, rows.size, *rows.toTypedArray())
    val staged = temp.newFile()
    val output = ByteArrayOutputStream()
    assertEquals(65, export.write(output) { song -> staged.apply { writeText(song.key) } })
    ZipInputStream(output.toByteArray().inputStream()).use { archive ->
      for ((i, source) in rows.withIndex()) {
        assertTrue(archive.nextEntry.name.startsWith((i+1).toString().padStart(3,'0')+" - "))
        assertEquals(source.getString("url"), String(archive.readBytes()))
      }
      assertEquals(null, archive.nextEntry)
    }
  }

  @Test fun singleSongUsesAFlatSafeFilenameAndReturnsOnlyPreparedBytes() {
    val export = plan(false, 1, row(1).put("artist", "../../A").put("title", "B\\C\u0000\u202e"))
    assertEquals("audio/mpeg", export.type)
    assertTrue(export.name.endsWith(".mp3"))
    assertFalse(export.name.any { it == '/' || it == '\\' || it.isISOControl() || it == '\u202e' })
    val out = ByteArrayOutputStream()
    assertEquals(0, export.write(out) { null })
    assertEquals(0, out.size())
    assertTrue(export.result(0, cancelled = true).getBoolean("cancelled"))
    assertEquals(1, export.write(out) { temp.newFile().apply { writeText("fixture bytes") } })
    assertEquals("fixture bytes", out.toString())
  }

  @Test fun refusesOutOfRangeDuplicateAndDirectPathRequests() {
    for (request in listOf<() -> AudioExport>(
      { plan(true, 10001, row(1)) }, { plan(true, 0) }, { plan(true, 10) },
      { plan(false, 2, row(1), row(2)) }, { plan(true, 3, row(2), row(2)) },
      { plan(true, 2, row(3)) }, { plan(true, 2, row(0)) },
      { plan(false, 1, row(1).put("url","file:///private")) },
      { plan(false, 1, row(1).put("url","content://untrusted/key")) },
    )) assertThrows(IllegalArgumentException::class.java) { request() }
  }

  @Test fun aDestinationFailureIsNotReportedAsAPartialSuccess() {
    val broken = object : OutputStream() { override fun write(b: Int) { throw IOException("Out of space") } }
    val staged = temp.newFile().apply { writeText("fixture") }
    val export = plan(true, 2, row(1), row(2))
    assertThrows(IOException::class.java) { export.write(broken) { staged } }
  }
}
