package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The native car index preserves the queue/library order without rescanning playlists per hit. */
class CarLocalSearchTest {
  private fun song(id: String, title: String = "Track $id") =
    MediaHub.Song(id, title, "Artist", null, null, 0, false)

  private class CountedSongs(private val items: List<MediaHub.Song>) : AbstractList<MediaHub.Song>() {
    var reads = 0
    override val size get() = items.size
    override fun get(index: Int): MediaHub.Song { reads++; return items[index] }
  }

  @Test fun thousandSongsInOverlappingListsAreIndexedOnceAcrossQueriesAndQueueChanges() {
    val tracks = (0 until 1000).map { song("s$it") }
    val first = CountedSongs(tracks)
    val second = CountedSongs(tracks.asReversed())
    val folders = listOf(MediaHub.Folder("one", "Favorites", first), MediaHub.Folder("two", "Road Trip", second))
    val index = CarLocalSearch()
    assertEquals(1000, index.search(tracks, emptyList(), folders, "favorites road trip").size)
    val indexedReads = first.reads + second.reads
    assertTrue("one index pass, not a scan per song: $indexedReads", indexedReads <= 4000)
    repeat(4) { assertEquals(listOf("s999"), index.search(tracks, emptyList(), folders, "track s999").map { it.id }) }
    assertEquals(listOf("new"), index.search(tracks, listOf(song("new", "Queue New")), folders, "queue new").map { it.id })
    assertEquals(emptyList<String>(), index.search(tracks, emptyList(), folders, "queue new").map { it.id })
    assertEquals("queue-only changes do not reindex playlists", indexedReads, first.reads + second.reads)
  }

  @Test fun playlistRenameAndRemovalInvalidateMembershipAndSearchText() {
    val track = song("shared", "Unrelated")
    val index = CarLocalSearch()
    val original = listOf(MediaHub.Folder("a", "Café Night", listOf(track)), MediaHub.Folder("b", "Other", listOf(track)))
    assertEquals(listOf("shared"), index.search(emptyList(), emptyList(), original, "cafe other").map { it.id })
    val renamed = listOf(original[0].copy(title = "Morning"), original[1])
    assertEquals(emptyList<String>(), index.search(emptyList(), emptyList(), renamed, "café").map { it.id })
    assertEquals(listOf("shared"), index.search(emptyList(), emptyList(), renamed, "morning other").map { it.id })
    assertEquals(emptyList<String>(), index.search(emptyList(), emptyList(), emptyList(), "morning").map { it.id })
  }

  @Test fun accentsAndWordOrderFoldWhileDuplicateIdsKeepTheFirstLibrarySong() {
    val library = song("same", "Beyoncé")
    val queue = song("same", "Wrong Title")
    val playlistOnly = song("extra", "Été")
    val index = CarLocalSearch()
    val folders = listOf(MediaHub.Folder("summer", "Música", listOf(playlistOnly, library)))
    assertEquals(listOf(library), index.search(listOf(library), listOf(queue), folders, "musica beyonce"))
    assertEquals(listOf("extra"), index.search(listOf(library), listOf(queue), folders, "ete musica").map { it.id })
    assertEquals(emptyList<String>(), index.search(listOf(library), emptyList(), folders, "wrong title").map { it.id })
  }
}
