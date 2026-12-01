package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.file.Files

class JsonExportStoreTest {
  @Test fun aNewActivityCanRestoreAndWriteTheCompleteStagedExport() {
    val dir = Files.createTempDirectory("jplay-export-test").toFile()
    try {
      val original = JsonExportStore(dir)
      val text = "{\"artist\":\"Beyoncé\",\"settings\":{\"adventurous\":0.37}}"
      val name = original.stage(text).name
      val recreated = JsonExportStore(dir)
      assertNotNull(recreated.restore(name))
      val output = ByteArrayOutputStream()
      recreated.writeTo(name, output)
      assertEquals(text, output.toString("UTF-8"))
      recreated.discard(name)
      assertNull(original.restore(name))
    } finally { dir.deleteRecursively() }
  }

  @Test fun restoringOrCancellingCannotReadOrRemoveUnrelatedFiles() {
    val dir = Files.createTempDirectory("jplay-export-test").toFile()
    try {
      val store = JsonExportStore(dir)
      val unrelated = dir.resolve("other.json").apply { writeText("keep") }
      for (name in listOf("other.json", "../other.json", "../jplay-export-123.json", "/jplay-export-123.json")) {
        assertNull(store.restore(name))
        store.discard(name)
      }
      assertEquals("keep", unrelated.readText())
      val staged = store.stage("{}"); store.discard(staged.name)
      assertFalse(staged.exists())
    } finally { dir.deleteRecursively() }
  }

  @Test fun anAbandonedPickerOnlyExpiresItsOwnOldStagedFiles() {
    val dir = Files.createTempDirectory("jplay-export-test").toFile()
    try {
      val store = JsonExportStore(dir)
      val old = store.stage("{}").apply { setLastModified(1) }
      val other = dir.resolve("audio-cache.m4a").apply { writeText("keep");setLastModified(1) }
      store.stage("{\"new\":true}")
      assertFalse(old.exists())
      assertTrue(other.exists())
    } finally { dir.deleteRecursively() }
  }
}
