package com.nowplaying.discovery

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Test
import java.io.File
import java.nio.file.Files

class CacheStageTest {
  @Test fun concurrentJobsUseUniqueStagingFilesWithTheSameOriginalBytes() {
    val root = Files.createTempDirectory("jplay-stage-test").toFile()
    try {
      val source = File(root, "song.opus").apply { writeBytes(ByteArray(10_001) { (it % 251).toByte() }) }
      val dir = File(root, "cache").apply { mkdirs() }
      val first = stageCacheCopy(source, dir, "source-id", "one")
      val second = stageCacheCopy(source, dir, "source-id", "two")
      assertNotEquals(first.absolutePath, second.absolutePath)
      assertArrayEquals(source.readBytes(), first.readBytes())
      assertArrayEquals(source.readBytes(), second.readBytes())
      assertFalse(first.name == second.name)
    } finally { root.deleteRecursively() }
  }
}
