package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

class CarAlbumTest {
  private val first = MediaHub.Song("a", "First", "A", "Record", null, 15000, true, "local:a")
  private val second = first.copy(id = "b", title = "Second", source = "local:b")
  private val record = MediaHub.Folder("id", "Record", listOf(first, second), true, "A")

  @Test fun preservesOrderAndIgnoresPlaylists() {
    val folders = listOf(record.copy(id = "list", album = false), record)
    assertSame(record, CarAlbum.choose(second, folders))
    assertEquals(listOf("a", "b"), record.songs.map { it.id })
    assertNull(CarAlbum.choose(second, folders.take(1)))
  }

  @Test fun resolvesAliasesButRejectsUnrelatedAlbums() {
    val alias = first.copy(id = "other", album = null)
    assertSame(record, CarAlbum.choose(alias, listOf(record)))
    val byName = alias.copy(album = " record ", source = null)
    assertSame(record, CarAlbum.choose(byName, listOf(record)))
    assertNull(CarAlbum.choose(byName.copy(artist = "B"), listOf(record)))
    assertNull(CarAlbum.choose(first, listOf(record.copy(songs = emptyList()))))
  }
}
