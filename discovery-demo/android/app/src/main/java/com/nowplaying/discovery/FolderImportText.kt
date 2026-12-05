package com.nowplaying.discovery

/**
 * FOLDER-IMPORT-ANDROID-001 (owner, 2026-12-05: "importing folders does not work on android"; chose the system
 * folder picker). The pure half of [FolderImport]: which files count as songs, the name read from a file name, how a
 * picked folder is named, and the `imported:<document uri>` link the page keeps for each song. Mirrors
 * windows/folder-import.cjs so a folder imported on either app gives the same playlist.
 */
object FolderImportText {
  const val PREFIX = "imported:"
  /** Same formats as Windows' IMPORT_EXTS; the native engine decodes them all. */
  val EXTS = setOf("mp3", "m4a", "opus", "ogg", "flac", "wav", "webm")
  const val MAX_LINK = 2000

  fun audio(name: String): Boolean {
    val dot = name.lastIndexOf('.')
    return dot > 0 && name.substring(dot + 1).lowercase() in EXTS
  }

  /** "03 - Daft Punk - One More Time.mp3" -> ("Daft Punk", "One More Time"); other shapes keep the name as the title. */
  fun titleArtist(fileName: String): Pair<String, String> {
    var base = fileName.replace(Regex("\\.[^.]+$"), "").trim()
    base = base.replace(Regex("^\\d{1,3}[\\s._-]+(?=\\S)"), "").trim()
    val parts = base.split(" - ")
    if (parts.size >= 2 && parts[0].isNotBlank() && parts.drop(1).joinToString(" - ").isNotBlank()) {
      return parts[0].trim() to parts.drop(1).joinToString(" - ").trim()
    }
    return "" to base.ifEmpty { fileName }
  }

  private fun volume(root: String) = if (root == "primary") "Phone storage" else if (Regex("^[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}$").matches(root)) "SD card" else ""

  /** The picked folder's own name, from its tree document id ("primary:Music/Rap" -> "Rap"). */
  fun name(treeDocId: String): String {
    val root = treeDocId.substringBefore(':', "")
    val rel = treeDocId.substringAfter(':', treeDocId).trim('/')
    return rel.substringAfterLast('/').ifEmpty { volume(root).ifEmpty { "Music folder" } }
  }

  /** Where the folder is, for Settings ("Phone storage › Music › Rap"). */
  fun label(treeDocId: String): String {
    val root = treeDocId.substringBefore(':', "")
    val parts = treeDocId.substringAfter(':', treeDocId).trim('/').split('/').filter { it.isNotEmpty() }
    val v = volume(root)
    return if (v.isEmpty()) name(treeDocId) else (listOf(v) + parts).joinToString(" › ")
  }

  fun link(documentUri: String): String = PREFIX + documentUri

  /** Shaped like an imported song's link (whether its folder is still imported is checked when it is opened). */
  fun isLink(raw: String): Boolean = raw.startsWith("${PREFIX}content://") && raw.length <= MAX_LINK && raw.none { it.isWhitespace() || it.code < 32 }

  /**
   * The document an `imported:` link names, but only while it sits under a folder still imported (its tree URI is
   * one the listener picked). Anything else is null, so nothing outside the imports is ever opened.
   */
  fun documentOf(link: String, trees: Collection<String>): String? {
    if (!link.startsWith(PREFIX) || link.length > MAX_LINK) return null
    val doc = link.substring(PREFIX.length)
    if (!doc.startsWith("content://")) return null
    return doc.takeIf { d -> trees.any { d.startsWith("$it/document/") } }
  }
}
