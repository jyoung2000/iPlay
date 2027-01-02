package com.nowplaying.discovery.engine

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.junit.Assert.*
import org.junit.Test

class AudioBlocksTest {
  private val block = AudioBlocks.BLOCK
  private var bytes = ByteArray(block * 9 + 123) { (it % 251).toByte() }
  private val opens = mutableListOf<Long>()
  private var disconnected = 0
  private fun response(start: Long, from: Long = start, truncate: Boolean = false, status: Int = 206) =
    object : HttpURLConnection(URL("https://example.test/audio")) {
      init { opens.add(start) }
      override fun connect() {}
      override fun usingProxy() = false
      override fun disconnect() { disconnected++ }
      override fun getResponseCode() = status
      override fun getHeaderField(name: String?) = "bytes " + from + "-" + bytes.lastIndex + "/" + bytes.size
      override fun getContentLengthLong() = bytes.size.toLong()
      override fun getInputStream() = bytes.inputStream(start.toInt(), if (truncate) 73 else bytes.size - start.toInt())
    }

  @Test fun oggTailProbesShareOneBoundedRangeAndRetainThePrefix() {
    bytes = ByteArray(block * 80 + 123) { (it % 251).toByte() }
    "OggS".toByteArray().copyInto(bytes)
    AudioBlocks { response(it) }.use { reader ->
      assertEquals(listOf(0L), opens)
      val buf = ByteArray(80)
      for (index in listOf(80, 79, 72, 71, 0)) {
        val offset = index * block
        assertEquals(buf.size, reader.readAt(offset.toLong(), buf, 0, buf.size))
        assertArrayEquals(bytes.copyOfRange(offset, offset + buf.size), buf)
      }
      assertEquals(listOf(0L, 71L * block), opens)
    }
  }

  @Test fun anOpusStartWithOnlyOneBlockAllowsDurationProbesButDefersTheMiddle() {
    bytes = ByteArray(block * 160 + 123) { (it % 251).toByte() }
    "OggS".toByteArray().copyInto(bytes)
    AudioBlocks { response(it) }.use { reader ->
      reader.keepPrefix()
      assertFalse(reader.startPrepared)
      assertTrue(reader.deferIndex())
      assertTrue(reader.startProbeAllowed(0))
      assertTrue(reader.startProbeAllowed(AudioBlocks.START_BYTES - 1L))
      assertFalse(reader.startProbeAllowed(AudioBlocks.START_BYTES.toLong()))
      assertFalse(reader.startProbeAllowed(bytes.size / 2L))
      assertTrue(reader.startProbeAllowed(bytes.lastIndex.toLong()))
      assertEquals(listOf(0L),opens)
      val buf = ByteArray(12)
      assertEquals(12,reader.readAt(bytes.size / 2L,buf,0,12))
      assertArrayEquals(bytes.copyOfRange(bytes.size/2,bytes.size/2+12),buf)
    }
  }

  @Test fun preparedOpusCanProbeTheTailAndDecodeItsOpeningWhileTheNetworkIsStalled() {
    bytes = ByteArray(block * 80 + 123) { (it % 251).toByte() }
    "OggS".toByteArray().copyInto(bytes)
    var offline = false
    AudioBlocks { start ->
      check(!offline) { "A prepared start requested another range at $start" }
      response(start)
    }.use { reader ->
      reader.prepareStart()
      assertEquals(listOf(0L, 71L * block), opens)
      assertEquals(2, disconnected)
      offline = true
      val buf = ByteArray(80)
      for (index in listOf(0, 80, 79, 72, 71, 0, 1, 2, 3, 4, 5, 6, 7)) {
        val offset = index * block
        assertEquals(buf.size, reader.readAt(offset.toLong(), buf, 0, buf.size))
        assertArrayEquals(bytes.copyOfRange(offset, offset + buf.size), buf)
      }
      offline = false
      assertEquals(buf.size, reader.readAt(8L * block, buf, 0, buf.size))
      assertEquals(8L * block, opens.last())
    }
  }

  @Test fun offlineValidationAndPlaybackNeverShareMutableCursorsOrEvictEachOthersStarts() {
    bytes = ByteArray(block * 80 + 123) { (it % 251).toByte() }
    "OggS".toByteArray().copyInto(bytes)
    AudioBlocks { response(it) }.use { kept ->
      kept.prepareStart()
      val dst = ByteArray(20)
      val initial = opens.toList()
      kept.reader(offline = true).use { probe ->
        assertEquals(20,probe.readAt(0,dst,0,20))
        assertThrows(IOException::class.java) { probe.readAt(9L*block,dst,0,20) }
        assertEquals(initial,opens)
      }
      kept.reader().use { foreground ->
        for (i in 8..60) assertEquals(20,foreground.readAt(i.toLong()*block,dst,0,20))
      }
      val calls = opens.size
      kept.reader().use { replay ->
        for (i in listOf(0,1,7,79,80)) {
          assertEquals(20,replay.readAt(i.toLong()*block,dst,0,20))
          assertArrayEquals(bytes.copyOfRange(i*block,i*block+20),dst)
        }
      }
      assertEquals(calls,opens.size)
    }
  }

  @Test fun preparedMp4DefersTheExtractorProbeButStillSupportsLaterReads() {
    bytes = ByteArray(block * 80 + 123) { (it % 251).toByte() }
    "ftyp".toByteArray().copyInto(bytes, 4)
    AudioBlocks { response(it) }.use { reader ->
      assertFalse(reader.deferIndex())
      reader.prepareStart()
      assertTrue(reader.deferIndex())
      assertTrue(reader.startProbeAllowed(AudioBlocks.START_BYTES - 1L))
      assertFalse(reader.startProbeAllowed(AudioBlocks.START_BYTES.toLong()))
      assertTrue(reader.startProbeAllowed(bytes.lastIndex.toLong()))
      assertEquals(listOf(0L, 71L * block), opens)
      val offset = AudioBlocks.START_BYTES.toLong()
      assertEquals(1, reader.readAt(offset, ByteArray(1), 0, 1))
      assertEquals(offset, opens.last())
    }
  }

  @Test fun preparedShortOggRetainsItsTailWithoutDuplicateOverlappingRanges() {
    bytes = ByteArray(block * 12 + 123) { (it % 251).toByte() }
    "OggS".toByteArray().copyInto(bytes)
    AudioBlocks { response(it) }.use { reader ->
      reader.prepareStart()
      assertEquals(listOf(0L, AudioBlocks.START_BYTES.toLong()),opens)
      assertFalse(reader.deferIndex())
      val buf = ByteArray(100)
      assertEquals(100,reader.readAt(bytes.size - 100L,buf,0,100))
      assertArrayEquals(bytes.takeLast(100).toByteArray(),buf)
      assertEquals(2,opens.size)
    }
  }

  @Test fun firstReadUsesOnlyAvailableStartupBytes() {
    val initial = response(0)
    // Simulate an in-flight download which has delivered just 16 KiB.
    val slow = object : HttpURLConnection(URL("https://example.test/audio")) {
      override fun connect() {}
      override fun disconnect() {}
      override fun usingProxy() = false
      override fun getResponseCode() = 206
      override fun getHeaderField(name: String?) = initial.getHeaderField(name)
      override fun getInputStream() = bytes.inputStream(0, 16 * 1024)
    }
    AudioBlocks { slow }.use {
      val first = ByteArray(512)
      assertEquals(first.size, it.readAt(0, first, 0, first.size))
      assertArrayEquals(bytes.copyOfRange(0, first.size), first)
    }
  }

  @Test fun readsSequentiallyAndSeeksWithoutFetchingTheWholeFile() {
    AudioBlocks { response(it) }.use { reader ->
      assertEquals(bytes.size.toLong(), reader.size)
      val buf = ByteArray(512)
      fun checkRead(at: Int, n: Int) {
        assertEquals(n, reader.readAt(at.toLong(), buf, 2, 500))
        assertArrayEquals(bytes.copyOfRange(at, at + n), buf.copyOfRange(2, n + 2))
      }
      checkRead(0, 500)
      checkRead(block - 4, 4)
      checkRead(block, 500)
      checkRead(50, 500)
      assertEquals(listOf(0L), opens)
      checkRead(9 * block, 123)
      assertEquals(-1, reader.readAt(bytes.size.toLong(), buf, 0, 10))
      checkRead(0, 500)
      assertEquals(listOf(0L, block * 9L), opens)
    }
    assertEquals(2, disconnected)
  }

  @Test fun recoversFromTruncatedResponseAndClosesBothStreams() {
    AudioBlocks { response(it, truncate = opens.isEmpty()) }.use {
      assertEquals(32, it.readAt(0, ByteArray(32), 0, 32))
    }
    assertEquals(listOf(0L, 0L), opens)
    assertEquals(2, disconnected)
  }

  @Test fun refusesWrongOffsetsAndNeverMistakesAWholeFileForASeek() {
    assertThrows(IOException::class.java) { AudioBlocks { response(it, from = 12) } }
    AudioBlocks { response(it, status = 200) }.use {
      assertThrows(IOException::class.java) { it.readAt(4L * block, ByteArray(30), 0, 30) }
    }
    assertEquals(opens.size, disconnected)
  }
  @Test fun readsFromCompletedFileEvenAfterTheNetworkGoesAway() {
    val f = java.io.File.createTempFile("audio", ".test")
    try {
      AudioBlocks({ f }) { check(it == 0L); response(it) }.use { reader ->
        f.writeBytes(bytes)
        val buffer = ByteArray(500)
        assertEquals(500, reader.readAt(4L * block, buffer, 0, 500))
        assertArrayEquals(bytes.copyOfRange(4 * block, 4 * block + 500), buffer)
        assertEquals(1, disconnected)
        assertEquals(listOf(0L), opens)
      }
    } finally { f.delete() }
  }

  @Test fun keepsStreamingWhenTheDownloadIsADifferentEncodingOfTheSameSize() {
    val f = java.io.File.createTempFile("audio", ".test")
    try {
      f.writeBytes(ByteArray(bytes.size))
      AudioBlocks({ f }) { response(it) }.use { reader ->
        val buffer = ByteArray(500)
        assertEquals(500, reader.readAt(4L * block, buffer, 0, 500))
        assertArrayEquals(bytes.copyOfRange(4 * block, 4 * block + 500), buffer)
        assertEquals(listOf(0L, 4L * block), opens)
      }
    } finally { f.delete() }
  }
}
