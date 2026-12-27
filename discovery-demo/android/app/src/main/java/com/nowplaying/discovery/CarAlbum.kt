package com.nowplaying.discovery

/** Resolve a collection without starting or reordering any tracks. */
internal object CarAlbum {
  fun choose(song: MediaHub.Song, candidates: List<MediaHub.Folder>): MediaHub.Folder? {
    val title = song.album?.trim().orEmpty()
    val albums = candidates.filter { it.album && it.songs.isNotEmpty() }
    fun sameTitle(f: MediaHub.Folder) = title.isNotEmpty() && f.title.trim().equals(title, true)
    fun contains(f: MediaHub.Folder) = f.songs.any {
      it.id == song.id || (!song.source.isNullOrBlank() && song.source == it.source)
    }
    return albums.firstOrNull { sameTitle(it) && contains(it) }
      ?: albums.firstOrNull { contains(it) }
      ?: albums.firstOrNull { f ->
        sameTitle(f) && song.artist.isNotBlank() && (f.artist?.trim().equals(song.artist.trim(), true) ||
          f.songs.any { it.artist.equals(song.artist, true) && it.title.equals(song.title, true) })
      }
  }
}
