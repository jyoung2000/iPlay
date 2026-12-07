package com.nowplaying.discovery

import java.text.Normalizer
import java.util.Locale

/** The same accent/whitespace folding used for native catalogue and local car search. */
internal fun normalizeCarSearchText(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFD)
  .replace(Regex("\\p{M}+"), "").lowercase(Locale.ROOT).trim().replace(Regex("\\s+"), " ")

/** An immutable library index, rebuilt only when a pushed song/playlist snapshot changes. */
internal class CarLocalSearch {
  private data class Entry(val song: MediaHub.Song, val text: String)
  private var librarySongs: List<MediaHub.Song>? = null
  private var libraryLists: List<MediaHub.Folder>? = null
  private var queuedSongs: List<MediaHub.Song>? = null
  private var namesById: Map<String, String> = emptyMap()
  private var library: List<Entry> = emptyList()
  private var playlistOnly: List<Entry> = emptyList()
  private var queue: List<Entry> = emptyList()

  private fun entry(song: MediaHub.Song) = Entry(song,
    normalizeCarSearchText("${song.title} ${song.artist} ${song.album ?: ""} ${namesById[song.id].orEmpty()}"))

  @Synchronized fun search(
    songs: List<MediaHub.Song>, currentQueue: List<MediaHub.Song>,
    playlists: List<MediaHub.Folder>, query: String,
  ): List<MediaHub.Song> {
    val terms = normalizeCarSearchText(query).split(' ').filter { it.isNotEmpty() }
    if (terms.isEmpty()) return emptyList()
    if (librarySongs !== songs || libraryLists !== playlists) {
      val names = HashMap<String, StringBuilder>()
      val extras = LinkedHashMap<String, MediaHub.Song>()
      for (folder in playlists) for (song in folder.songs) {
        names.getOrPut(song.id) { StringBuilder() }.append(' ').append(folder.title)
        extras.putIfAbsent(song.id, song)
      }
      namesById = names.mapValues { it.value.toString() }
      library = songs.distinctBy { it.id }.map(::entry)
      val known = songs.mapTo(HashSet()) { it.id }
      playlistOnly = extras.values.filter { it.id !in known }.map(::entry)
      librarySongs = songs
      libraryLists = playlists
      queuedSongs = null // playlist names may have changed for queue songs
    }
    if (queuedSongs !== currentQueue) {
      queue = currentQueue.distinctBy { it.id }.map(::entry)
      queuedSongs = currentQueue
    }
    val seen = HashSet<String>()
    return (library + queue + playlistOnly).filter { seen.add(it.song.id) && terms.all(it.text::contains) }.map { it.song }
  }
}
