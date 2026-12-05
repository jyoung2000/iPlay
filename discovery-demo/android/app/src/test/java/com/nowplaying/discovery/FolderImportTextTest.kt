package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** FOLDER-IMPORT-ANDROID-001: the pure half of importing music folders on Android (mirrors windows/folder-import.cjs). */
class FolderImportTextTest {
  private val tree = "content://com.android.externalstorage.documents/tree/primary%3AMusic%2FRap"
  private val doc = "$tree/document/primary%3AMusic%2FRap%2FKen%20Carson%20-%20Yale.mp3"

  @Test fun picksTheSameAudioFilesAsWindows() {
    for (n in listOf("a.mp3", "B.M4A", "c.opus", "d.ogg", "e.flac", "f.wav", "g.webm")) assertTrue(n, FolderImportText.audio(n))
    for (n in listOf("cover.jpg", "notes.txt", "mp3", ".mp3x", "song.mp3.part")) assertFalse(n, FolderImportText.audio(n))
  }

  @Test fun readsArtistAndTitleFromTheCommonFileNameShapeOnly() {
    assertEquals("Daft Punk" to "One More Time", FolderImportText.titleArtist("03 - Daft Punk - One More Time.mp3"))
    assertEquals("Ken Carson" to "Yale - Remix", FolderImportText.titleArtist("Ken Carson - Yale - Remix.opus"))
    assertEquals("" to "Untitled jam", FolderImportText.titleArtist("Untitled jam.flac"))
    assertEquals("" to "Intro", FolderImportText.titleArtist("07_Intro.mp3"))
    assertEquals("" to "01", FolderImportText.titleArtist("01.mp3"))
  }

  @Test fun namesAFolderTheWayAFileManagerDoes() {
    assertEquals("Rap", FolderImportText.name("primary:Music/Rap"))
    assertEquals("Phone storage", FolderImportText.name("primary:"))
    assertEquals("SD card", FolderImportText.name("1A2B-3C4D:"))
    assertEquals("Albums", FolderImportText.name("1A2B-3C4D:Albums/"))
    assertEquals("Phone storage › Music › Rap", FolderImportText.label("primary:Music/Rap"))
    assertEquals("SD card › Albums", FolderImportText.label("1A2B-3C4D:Albums"))
    assertEquals("Music", FolderImportText.name("msf:Music"))
  }

  @Test fun anImportedLinkPlaysOnlyFromAFolderStillImported() {
    val link = FolderImportText.link(doc)
    assertEquals("imported:$doc", link)
    assertEquals(doc, FolderImportText.documentOf(link, listOf(tree)))
    assertNull("a removed folder no longer plays", FolderImportText.documentOf(link, emptyList()))
    assertNull("a sibling folder whose name starts the same", FolderImportText.documentOf(link, listOf("${tree}Old")))
    assertNull(FolderImportText.documentOf("imported:${tree}Old/document/x", listOf(tree)))
    assertNull("downloads keep their own path", FolderImportText.documentOf("https://music.youtube.com/watch?v=x", listOf(tree)))
    assertNull(FolderImportText.documentOf("imported:file:///sdcard/a.mp3", listOf(tree)))
    assertNull(FolderImportText.documentOf("imported:$tree/document/" + "x".repeat(2000), listOf(tree)))
  }

  // The native player, the car and the saved queue keep an imported song's link as its source; yt-dlp never gets it.
  @Test fun anImportedLinkIsAPlayableSourceButNeverADownload() {
    val link = FolderImportText.link(doc)
    assertTrue(Downloads.sourceAllowed(link))
    assertFalse(Downloads.urlAllowed(link))
    assertFalse(Streams.streamable(link))
    assertFalse(Downloads.sourceAllowed("imported:file:///sdcard/a.mp3"))
    assertFalse(Downloads.sourceAllowed("imported:content://x/tree/a b"))
    assertTrue(Downloads.sourceAllowed("https://music.youtube.com/watch?v=dQw4w9WgXcQ"))
  }
}
