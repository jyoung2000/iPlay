package com.nowplaying.discovery

import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.SystemClock
import android.provider.DocumentsContract
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * FOLDER-IMPORT-ANDROID-001: the listener's own music folders, imported as saved playlists, as on Windows
 * (FOLDER-IMPORT-001): one playlist per folder, named after it, every song a full local file played from where it is.
 *
 * A folder is picked with the system folder picker (any folder, SD card included, no storage permission) and jPlay
 * keeps read access to it across restarts and updates. The page knows each song only by an `imported:<document uri>`
 * link; [localFile] turns it back into the file only while its folder is still imported, so the native player, the
 * car and the page's own player all play it through [Downloads.localFile] like a downloaded song.
 * Answers the same `folders` bridge requests as windows/main.cjs (`pick` is handled by the activity).
 */
object FolderImport {
  private const val TAG = "AirwaveFolders"
  private const val PREFS = "imported_folders"
  private const val KEY = "folders"
  private const val MAX_SONGS = 1000
  private const val MAX_DEPTH = 4
  /** Reading tags is the slow part; past this, the remaining songs keep the names read from their file names. */
  private const val TAG_BUDGET_MS = 90_000L

  private data class Folder(val tree: String, val name: String, val label: String)

  private fun load(context: Context): List<Folder> = runCatching {
    val a = JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]"))
    (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let { Folder(it.getString("tree"), it.optString("name"), it.optString("label")) } }
  }.getOrDefault(emptyList())

  private fun save(context: Context, folders: List<Folder>) {
    val a = JSONArray()
    for (f in folders) a.put(JSONObject().put("tree", f.tree).put("name", f.name).put("label", f.label))
    check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, a.toString()).commit()) { "Could not save the imported folder list." }
  }

  private fun trees(context: Context) = load(context).map { it.tree }

  /** The picker's answer: keep read access to the folder for good. */
  fun picked(context: Context, uri: Uri) {
    require(DocumentsContract.isTreeUri(uri)) { "That is not a folder." }
    context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }

  private fun present(context: Context, tree: String): Boolean = runCatching {
    val uri = Uri.parse(tree)
    val held = context.contentResolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }
    held && context.contentResolver.query(
      DocumentsContract.buildDocumentUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri)),
      arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID), null, null, null,
    )?.use { it.moveToFirst() } == true
  }.getOrDefault(false)

  private fun listJson(context: Context): JSONObject {
    val a = JSONArray()
    for (f in load(context)) a.put(JSONObject().put("folder", f.tree).put("name", f.name).put("label", f.label).put("present", present(context, f.tree)))
    // Imported songs answer from their own link (FOLDER-IMPORT-PLAY-001); the page need not re-register them.
    return JSONObject().put("folders", a).put("register", false)
  }

  fun handle(context: Context, req: JSONObject): JSONObject = when (req.optString("op")) {
    "list" -> listJson(context)
    "import" -> importFolder(context, req.optString("folder"), adding = true)
    "rescan" -> importFolder(context, req.optString("folder"), adding = false)
    "remove" -> remove(context, req.optString("folder"))
    else -> throw IllegalArgumentException("Unknown folders request.")
  }

  private fun importFolder(context: Context, folder: String, adding: Boolean): JSONObject {
    val tree = Uri.parse(folder)
    require(folder.startsWith("content://") && DocumentsContract.isTreeUri(tree)) { "That is not a folder." }
    val known = load(context)
    if (!adding) require(known.any { it.tree == folder }) { "That folder is not imported." }
    require(context.contentResolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission }) {
      "jPlay can no longer read that folder. Import it again."
    }
    val rootId = DocumentsContract.getTreeDocumentId(tree)
    val name = FolderImportText.name(rootId)
    if (known.none { it.tree == folder }) save(context, known + Folder(folder, name, FolderImportText.label(rootId)))
    val songs = scan(context, tree, rootId)
    Log.i(TAG, "scanned a folder: ${songs.length()} songs")
    return JSONObject().put("folder", folder).put("name", name).put("songs", songs).put("register", false)
  }

  private data class Found(val doc: Uri, val name: String, val bytes: Long)

  /** Only exact, read-only grants from the system audio picker qualify. Never grant a parent. */
  fun selectedFiles(context: Context, picked: Set<Uri>): JSONObject {
    val resolver = context.contentResolver
    val found = picked.take(500).mapNotNull { uri ->
      runCatching {
        require(FolderImportText.isLink(FolderImportText.link(uri.toString())))
        require(DocumentsContract.isDocumentUri(context, uri) && !DocumentsContract.isTreeUri(uri))
        val file = resolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME,
          DocumentsContract.Document.COLUMN_SIZE), null, null, null)?.use { cursor ->
          if (!cursor.moveToFirst()) return@use null
          val name = cursor.getString(0) ?: return@use null
          if (!FolderImportText.audio(name)) return@use null
          Found(uri, name, if (cursor.isNull(1)) -1 else cursor.getLong(1))
        } ?: return@mapNotNull null
        require(file.bytes != 0L)
        resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        file
      }.getOrNull()
    }
    return JSONObject().put("songs", describe(context, found)).put("skipped", picked.size - found.size)
  }

  private fun scan(context: Context, tree: Uri, rootId: String): JSONArray {
    val found = ArrayList<Found>()
    val cols = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE,
    )
    fun walk(id: String, depth: Int) {
      if (found.size >= MAX_SONGS) return
      val dirs = ArrayList<String>()
      val rows = ArrayList<Found>()
      context.contentResolver.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), cols, null, null, null)?.use { c ->
        while (c.moveToNext()) {
          val docId = c.getString(0) ?: continue
          val display = c.getString(1) ?: continue
          if (display.startsWith(".")) continue
          if (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) { dirs += docId; continue }
          if (FolderImportText.audio(display)) rows += Found(DocumentsContract.buildDocumentUriUsingTree(tree, docId), display, if (c.isNull(3)) 0L else c.getLong(3))
        }
      }
      // A file manager's order: names, numbers in them counted as numbers ("2 x" before "10 x").
      for (r in rows.sortedWith { a, b -> NaturalOrder.compare(a.name, b.name) }) { if (found.size >= MAX_SONGS) return; found += r }
      if (depth < MAX_DEPTH) for (d in dirs.sortedWith(NaturalOrder)) walk(d, depth + 1)
    }
    walk(rootId, 0)
    return describe(context, found)
  }

  private fun describe(context: Context, found: List<Found>): JSONArray {
    val out = JSONArray()
    val began = SystemClock.elapsedRealtime()
    val mmr = MediaMetadataRetriever()
    try {
      for (f in found) {
        var (artist, title) = FolderImportText.titleArtist(f.name)
        var genre = ""
        if (SystemClock.elapsedRealtime() - began < TAG_BUDGET_MS) runCatching {
          mmr.setDataSource(context, f.doc)
          mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.trim()?.takeIf { it.isNotEmpty() }?.let { title = it.take(200) }
          (mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST) ?: mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST))
            ?.trim()?.takeIf { it.isNotEmpty() }?.let { artist = it.take(200) }
          genre = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_GENRE)?.trim()?.take(200) ?: ""
        }
        val s = JSONObject().put("url", FolderImportText.link(f.doc.toString())).put("path", f.doc.toString())
          .put("name", f.name).put("title", title).put("artist", artist).put("bytes", f.bytes)
        if (genre.isNotEmpty()) s.put("genre", genre)
        out.put(s)
      }
    } finally {
      runCatching { mmr.release() }
    }
    return out
  }

  private fun remove(context: Context, folder: String): JSONObject {
    val known = load(context)
    val kept = known.filter { it.tree != folder }
    if (kept.size != known.size) {
      save(context, kept)
      // Keep the access when the same folder is also where Downloads saves songs.
      if (Downloads.savesTo(context)?.toString() != folder) runCatching {
        context.contentResolver.releasePersistableUriPermission(Uri.parse(folder), Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
    }
    return JSONObject().put("ok", kept.size != known.size).put("folders", JSONArray(kept.map { it.tree }))
  }

  /** The file an `imported:` link names (URI, size, MIME type), or null when its folder is no longer imported. */
  fun localFile(context: Context, link: String): Triple<Uri, Long, String>? {
    if (!FolderImportText.isLink(link)) return null
    val doc = FolderImportText.documentOf(link, trees(context)) ?: run {
      val selected = Uri.parse(link.removePrefix(FolderImportText.PREFIX))
      if (DocumentsContract.isTreeUri(selected) || !DocumentsContract.isDocumentUri(context, selected) ||
          context.contentResolver.persistedUriPermissions.none { it.isReadPermission && it.uri == selected }) return null
      selected.toString()
    }
    return runCatching {
      val uri = Uri.parse(doc)
      var name = ""
      var size = -1L
      context.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) { name = c.getString(0) ?: ""; if (!c.isNull(1)) size = c.getLong(1) }
      }
      if (!FolderImportText.audio(name)) return null
      if (size < 0) size = context.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: return null
      val type = context.contentResolver.getType(uri)?.takeIf { it.startsWith("audio/") || it == "video/webm" || it == "application/ogg" }
        ?: Downloads.mimeFor(name.substringAfterLast('.').lowercase())
      Triple(uri, size, type)
    }.getOrNull()
  }

  /** The downloads-bridge answer for an `imported:` link (shapes mirror Windows' folder-import dlAnswer), else null. */
  fun dlAnswer(context: Context, req: JSONObject): JSONObject? {
    val url = req.optString("url")
    if (!url.startsWith(FolderImportText.PREFIX)) return null
    return when (req.optString("op")) {
      "local" -> {
        val held = localFile(context, url)
        if (held == null) JSONObject().put("file", JSONObject.NULL).put("kept", false).put("cached", false).put("running", false)
          .put("error", "This imported song’s file is no longer in its folder. Put it back, or import the folder again.")
        else JSONObject().put("file", JSONObject().put("name", held.first.lastPathSegment?.substringAfterLast('/') ?: "song").put("bytes", held.second))
          .put("kept", true).put("cached", false).put("running", false).put("error", JSONObject.NULL)
      }
      "start" -> JSONObject().put("error", "This imported song plays from its own folder; it cannot be downloaded. Put the file back, or import the folder again.")
      else -> null
    }
  }
}

/** Natural order for file names: digit runs compare as numbers, the rest ignoring case. */
object NaturalOrder : Comparator<String> {
  private val chunk = Regex("\\d+|\\D+")
  override fun compare(a: String, b: String): Int {
    val x = chunk.findAll(a.lowercase()).map { it.value }.toList()
    val y = chunk.findAll(b.lowercase()).map { it.value }.toList()
    for (i in 0 until minOf(x.size, y.size)) {
      val p = x[i]; val q = y[i]
      val c = if (p[0].isDigit() && q[0].isDigit()) compareValuesBy(p, q, { it.trimStart('0').length }, { it.trimStart('0') }) else p.compareTo(q)
      if (c != 0) return c
    }
    return x.size - y.size
  }
}
