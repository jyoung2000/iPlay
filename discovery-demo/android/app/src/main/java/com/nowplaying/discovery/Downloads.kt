package com.nowplaying.discovery

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Log
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URI
import java.security.MessageDigest
import java.util.Timer
import java.util.TimerTask
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * yt-dlp on Android, the same engine the Windows app ships, via the youtubedl-android library
 * (a Python runtime, yt-dlp and ffmpeg that unpack from the APK on first run; nothing to install).
 *
 * The page names a URL, a tool and a format; every flag is written here, `--ignore-config` first so a
 * config file can never add `--exec`. The URL goes last, after `--`, so it cannot be read as an option.
 * Manual downloads go to Music/jPlay (BrandFolders); cache downloads stay in app-private storage.
 *
 * spotDL is not run here: it is a Python app that depends on packages with no Android build
 * (rapidfuzz, pydantic-core, uvloop). The page does what spotDL does instead (Spotify track ->
 * YouTube Music match -> yt-dlp) and `health` says so in `method`.
 */
object Downloads {
  /** Mirrored by web/src/engine/downloads.ts and windows/downloads.cjs; download-hosts.test.ts checks all three. */
  val YTDLP_HOSTS = setOf(
    "youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
    "soundcloud.com", "www.soundcloud.com", "m.soundcloud.com", "on.soundcloud.com", "audius.co",
  )
  val YTDLP_SUFFIXES = listOf(".bandcamp.com")
  val FORMATS = setOf("mp3", "m4a", "opus", "flac", "wav", "original")

  /**
   * PREVIEW-PLAY-001 (owner, 2026-12-03): the account-free preview clips the zero-setup rule falls back to
   * are DIRECT audio URLs from Apple's public CDN and from Deezer's. Only yt-dlp hosts were accepted here
   * before, so a preview was handed to the engine and could not be opened — on a phone with no full
   * recording that left the song silent and then skipped, which is the owner's "even the preview doesn't
   * play". These are the same hosts NativeHttp already trusts for the page's own preview fetches.
   */
  val PREVIEW_HOSTS = setOf("audio-ssl.itunes.apple.com")
  val PREVIEW_SUFFIXES = listOf(".dzcdn.net", ".mzstatic.com")

  private val audioExtensions = setOf("mp3", "m4a", "aac", "flac", "opus", "ogg", "oga", "wav", "webm", "mka")
  private val mime = mapOf("mp3" to "audio/mpeg", "m4a" to "audio/mp4", "aac" to "audio/aac", "flac" to "audio/flac", "opus" to "audio/ogg", "ogg" to "audio/ogg", "oga" to "audio/ogg", "wav" to "audio/wav", "webm" to "audio/webm", "mka" to "audio/x-matroska")

  class Job(val id: String, val url: String, val format: String, val label: String, val dir: File, val cache: Boolean = false) {
    internal var queueTask: DownloadQueue.Task? = null
    @Volatile var state = "queued"
    @Volatile var stage = "queued"
    @Volatile var percent: Double? = null
    @Volatile var message: String? = null
    @Volatile var error: String? = null
    @Volatile var savedTo: String? = null
    @Volatile var cancelled = false
    /** Explicit Download while a cache fetch is active: keep the same original-format source permanently. */
    @Volatile var keepRequested = false
    @Volatile var offline = false
    var publicOnly = false
    @Volatile var downbeat = false
    internal var linkedInstead = false
    val created = android.os.SystemClock.elapsedRealtime()
    val files = CopyOnWriteArrayList<Triple<String, Long, Uri?>>() // name, bytes, uri
  }

  internal fun mayStreamInstead(cache: Boolean, format: String, keepRequested: Boolean, offline: Boolean) =
    cache && format == "original" && !keepRequested && !offline

  private const val TAG = "AirwaveDl"
  private val jobs = ConcurrentHashMap<String, Job>()
  /**
   * Finished downloads indexed by the link they were fetched from, so the player can ask "do you
   * hold this song?" and play it on a deck through the equaliser and mixer (LOCAL-AUDIO-001). The
   * value is the saved file's URI (MediaStore on Android 10+, a file on older phones), kept in
   * SharedPreferences; an entry whose file has gone is dropped when read.
   */
  private const val LIBRARY = "airwave-library"
  private const val CACHE = "airwave-private-audio"
  private const val CACHE_NAMES = "airwave-private-audio-names"
  private const val CACHE_LIMIT = "limitGb"
  private const val CACHE_PROTECTED = "protectedUrls"
  private const val DEFAULT_LIMIT_GB = 2.0
  private const val DESTINATION = "airwave-download-destination"
  private const val TREE = "treeUri"
  private val libraryLock = Any()
  /** URLs being exported to a slow document provider cannot be evicted mid-copy. Guarded by libraryLock. */
  private val keepPins = mutableSetOf<String>()
  private var selection = DownloadSelection(emptyList())

  private fun cacheDir(context: Context) = File(context.filesDir, "audio-cache").also { it.mkdirs() }
  private fun cachePrefs(context: Context) = context.getSharedPreferences(CACHE, Context.MODE_PRIVATE)
  /**
   * Cache files are named by URL hash, which is useless to a listener. The song's own filename is
   * remembered separately so an explicit Download lands in Music as "Carefree.opus", not as a hash.
   */
  private fun cacheNames(context: Context) = context.getSharedPreferences(CACHE_NAMES, Context.MODE_PRIVATE)
  private fun cacheDisplayName(context: Context, url: String, fallback: String): String =
    cacheNames(context).getString(url, null)?.takeIf { it.isNotBlank() }?.let(::safeName) ?: fallback
  private fun cacheFile(context: Context, url: String): File? {
    val name = cachePrefs(context).getString(url, null) ?: return null
    if (!Regex("[a-f0-9]{64}\\.(mp3|m4a|aac|flac|opus|ogg|oga|wav|webm|mka)").matches(name)) return null
    return File(cacheDir(context), name)
  }

  private fun cachedGet(context: Context, url: String, touch: Boolean = true): File? = synchronized(libraryLock) {
    val file = cacheFile(context, url) ?: return null
    if (!file.isFile || file.length() == 0L) {
      if (touch) cachePrefs(context).edit().remove(url).apply()
      return null
    }
    if (touch) file.setLastModified(System.currentTimeMillis()) // Only playback/Keep updates LRU, never badges.
    file
  }

  private fun cacheLimit(context: Context): Long = (cachePrefs(context).getFloat(CACHE_LIMIT, DEFAULT_LIMIT_GB.toFloat()) * 1_073_741_824.0).toLong()
  private fun protectedUrls(context: Context): Set<String> = cachePrefs(context).getStringSet(CACHE_PROTECTED, emptySet())?.toSet() ?: emptySet()

  /** All cache mutation runs under libraryLock. Plan evictions first, so a rejected quota never deletes anything. */
  private fun evictions(
    context: Context, incoming: Long, keep: String? = null, limit: Long = cacheLimit(context),
    protected: Set<String> = protectedUrls(context), wantedRank: Map<String, Int> = selection.wantedRank,
    background: Boolean = false,
  ): List<Pair<String, File>> {
    val entries = cachePrefs(context).all.keys.filter { it != CACHE_LIMIT && it != CACHE_PROTECTED }.mapNotNull { url ->
      cacheFile(context, url)?.takeIf { it.isFile }?.let { url to it }
    }
    val names = planCacheEvictions(
      entries.map { CacheEntry(it.first, it.second.length(), it.second.lastModified()) },
      incoming, keep, limit, protected + keepPins, wantedRank, background,
    ).toSet()
    return entries.filter { it.first in names }
  }

  private fun removeEntries(context: Context, entries: List<Pair<String, File>>) {
    val editor = cachePrefs(context).edit()
    val names = cacheNames(context).edit()
    for ((url, file) in entries) {
      if (!file.delete()) throw IOException("Could not evict cached audio.")
      editor.remove(url)
      names.remove(url)
    }
    if (!editor.commit()) throw IOException("Could not update cache index.")
    names.commit()
  }

  /**
   * RESET-APP-001: empty the private audio cache as part of "reset everything back to default".
   *
   * Only this app's own evictable cache is cleared. A song the owner chose to Keep was copied into
   * their Music folder through MediaStore and belongs to them, so it is deliberately left alone —
   * which is what the Settings confirmation promises. Returns how many files went.
   */
  fun clearCache(context: Context): JSONObject = synchronized(libraryLock) {
    val prefs = cachePrefs(context)
    val entries = prefs.all.keys.filter { it != CACHE_LIMIT && it != CACHE_PROTECTED }
    var removed = 0
    val editor = prefs.edit()
    val names = cacheNames(context).edit()
    for (url in entries) {
      cacheFile(context, url)?.let { if (it.isFile && it.delete()) removed++ }
      editor.remove(url)
      names.remove(url)
    }
    if (!editor.commit()) throw IOException("Could not update cache index.")
    names.commit()
    // Sweep stragglers the index had lost track of, so "cleared" really means empty.
    cacheDir(context).listFiles()?.forEach { if (it.isFile && it.delete()) removed++ }
    JSONObject().put("removed", removed).put("bytes", cacheBytes(context))
  }

  /**
   * REMOVE-FOREVER-001: a song removed from the queue loses the app's own cached copy. A copy kept in the Music
   * folder belongs to the owner and is not touched (it is not in this cache).
   */
  fun evict(context: Context, url: String): JSONObject = synchronized(libraryLock) {
    val file = cacheFile(context, url)
    if (file == null) {
      JSONObject().put("removed", false)
    } else {
      if (file.exists() && !file.delete()) throw IOException("Could not remove cached audio.")
      if (!cachePrefs(context).edit().remove(url).commit()) throw IOException("Could not update cache index.")
      cacheNames(context).edit().remove(url).commit()
      JSONObject().put("removed", true)
    }
  }

  private fun configureCache(context: Context, req: JSONObject): JSONObject = synchronized(libraryLock) {
    val gb = req.optDouble("limitGb", Double.NaN)
    require(gb.isFinite() && gb in 0.25..20.0) { "limitGb must be between 0.25 and 20." }
    fun urls(name: String, max: Int, optional: Boolean = false): List<String> {
      if (optional && !req.has(name)) return emptyList()
      val arr = req.optJSONArray(name) ?: throw IllegalArgumentException("$name must be an array of URLs.")
      require(arr.length() <= max) { "Too many $name URLs." }
      return (0 until arr.length()).map {
        val value = arr.get(it)
        require(value is String) { "$name must contain only URL strings." }
        value
      }.filterNot { it.startsWith(FolderImportText.PREFIX) } // imported songs live in their own folder, not the cache
    }
    val next = DownloadSelection(urls("protected", 3), urls("wanted", 10000, optional = true))
    // Validate before anything is written: a bad parallel must not half-apply the new selection.
    val parallel = parsedParallel(if (req.has("parallel")) req.get("parallel") else null, queue.parallel())
    val protected = next.protected
    val limit = (gb * 1_073_741_824.0).toLong()
    // The new list ranks the plan: songs the listener just left behind go before any song still on
    // it. Reconciling a limit is not a background insert, so a shrink can still reach wanted tails.
    val discard = evictions(context, 0, limit = limit, protected = protected, wantedRank = next.wantedRank, background = false)
    removeEntries(context, discard)
    if (!cachePrefs(context).edit().putFloat(CACHE_LIMIT, gb.toFloat()).putStringSet(CACHE_PROTECTED, protected).commit()) throw IOException("Could not save cache limit.")
    selection = next
    queue.setParallel(parallel)
    // Keep the entire active playlist, not just the currently cued decks. Only obsolete BACKGROUND
    // list work is cancelled: a song the listener asked for by hand runs in the foreground lane and
    // a change of list never throws it away.
    // DL-KEEP-RUNNING-001 (owner, 2026-12-17): "ensure the queue can't cancel when downloading music". A job whose
    // bytes are already arriving is never cancelled by a change of list; only QUEUED obsolete work is dropped. The
    // finished file is simply the first to go when the cache next needs room (evictions rank unwanted files first).
    val stop = req.optBoolean("manualOnly")
    jobs.values.filter {
      next.dropsOnListChange(it.url, it.state, background = it.queueTask?.background != false, cache = it.cache) ||
        (stop && it.cache && it.state == "running" && it.queueTask?.background == true && !next.retains(it.url))
    }
      .forEach { cancel(it.id) }
    JSONObject().put("ok", true).put("limitGb", gb).put("limitBytes", limit).put("bytes", cacheBytes(context)).put("parallel", parallel)
  }

  private fun cacheBytes(context: Context): Long = synchronized(libraryLock) {
    cachePrefs(context).all.keys.filter { it != CACHE_LIMIT && it != CACHE_PROTECTED }
      .sumOf { cacheFile(context, it)?.takeIf(File::isFile)?.length() ?: 0L }
  }

  private fun cacheHash(url: String) = MessageDigest.getInstance("SHA-256")
    .digest(url.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

  private fun cacheSong(context: Context, job: Job, source: File): File {
    // Stage the complete bytes OUTSIDE libraryLock: two downloads should not queue their full file
    // copies behind one another (nor block local-status checks), even when both fetched in parallel.
    val extension = source.extension.lowercase()
    val hash = cacheHash(job.url)
    val target = File(cacheDir(context), "$hash.$extension")
    val temp = stageCacheCopy(source, cacheDir(context), hash, job.id)
    try {
      val waiting = android.os.SystemClock.elapsedRealtime()
      return synchronized(libraryLock) {
        val acquired = android.os.SystemClock.elapsedRealtime()
        check(!job.cancelled) { "Download cancelled." }
        val background = job.queueTask?.background == true
        val discard = evictions(context, temp.length(), keep = job.url, protected = protectedUrls(context), wantedRank = selection.wantedRank, background = background)
        removeEntries(context, discard)
        if (target.exists() && !target.delete()) throw IOException("Could not replace cached audio.")
        // Both paths are in the same app-private directory; a rename is atomic. A provider that
        // cannot rename falls back to copying, with the partial kept until all bytes are present.
        if (!temp.renameTo(target)) {
          temp.copyTo(target, overwrite = true)
          if (target.length() != temp.length()) { target.delete(); throw IOException("Incomplete cache copy.") }
        }
        val previous = cacheFile(context, job.url)
        if (!cachePrefs(context).edit().putString(job.url, target.name).commit()) {
          target.delete()
          throw IOException("Could not index cached audio.")
        }
        if (previous != null && previous != target) previous.delete()
        cacheNames(context).edit().putString(job.url, safeName(source.name)).apply()
        target.setLastModified(System.currentTimeMillis())
        Log.i(TAG, "${job.id.take(8)} finalize lock waited ${acquired - waiting} ms, held ${android.os.SystemClock.elapsedRealtime() - acquired} ms")
        target
      }
    } finally { temp.delete() }
  }

  private fun keep(context: Context, url: String): JSONObject {
    require(urlAllowed(url)) { "Not a link this app downloads from." }
    val (cached, name) = synchronized(libraryLock) {
      if (libraryGet(context, url) != null) return JSONObject().put("ok", true).put("job", JSONObject.NULL).put("alreadyKept", true)
      val file = cachedGet(context, url) ?: throw IllegalArgumentException("Song is not in the private cache.")
      keepPins.add(url)
      file to cacheDisplayName(context, url, file.name)
    }
    try {
      // A selected SAF tree may block for seconds: never hold libraryLock while writing the file.
      val (savedName, uri, where) = saveToMusic(context, cached, name)
      check(uri != null) { "Could not save song." }
      librarySet(context, url, uri)
      // Keep the cache copy for any open WebView stream; it remains subject to the configured LRU.
      return JSONObject().put("ok", true).put("job", JSONObject.NULL).put("file", JSONObject().put("name", savedName).put("bytes", cached.length())).put("saved_to", where)
    } finally { synchronized(libraryLock) { keepPins.remove(url) } }
  }

  /** CAR-DOWNLOAD-001: true when this link's song is already kept in the owner's Downloads folder. */
  fun isKept(context: Context, url: String): Boolean = urlAllowed(url) && libraryGet(context, url) != null

  /** CAR-DOWNLOAD-001: true when the complete recording of this link is in the private cache. */
  fun isCached(context: Context, url: String): Boolean = urlAllowed(url) && cachedGet(context, url) != null

  /** Automatic sync can only read completed files owned by the private queue
   * cache. Never fall through to Downloads, MediaStore or a folder import. */
  internal fun queueCopy(context: Context, url: String) =
    queueCopy(url, cacheDir(context)) { cachedGet(context, url, touch = false) }

  internal fun queueCopy(url: String, directory: File, lookup: () -> File?): HubMusicCopy.Audio? {
    if (!hubPublicPage.matches(url)) return null
    val file = lookup() ?: return null
    val expected = File(directory.canonicalFile, file.name)
    if (file.nameWithoutExtension != cacheHash(url) || file.canonicalFile != expected) return null
    val size = file.length()
    return HubMusicCopy.Audio(size, mime[file.extension] ?: return null, file.extension) {
      if (file.length() == size && lookup() == file && file.canonicalFile == expected) file.inputStream() else null
    }
  }

  /**
   * CAR-DOWNLOAD-001: the car's Download button. Keeps the song's held copy exactly as the phone's
   * Download does (`keep`): already kept = nothing is downloaded again. Runs file work; call off main.
   */
  fun keepForCar(context: Context, url: String): JSONObject = keep(context, url)

  fun setFolder(context: Context, uri: Uri) {
    require(DocumentsContract.isTreeUri(uri)) { "Selected destination is not a folder." }
    if (!context.getSharedPreferences(DESTINATION, Context.MODE_PRIVATE).edit().putString(TREE, uri.toString()).commit()) {
      throw IOException("Could not save selected folder.")
    }
  }

  private fun chosenFolder(context: Context): Uri? = context.getSharedPreferences(DESTINATION, Context.MODE_PRIVATE)
    .getString(TREE, null)?.let(Uri::parse)

  /** FOLDER-IMPORT-ANDROID-001: the folder Downloads saves to, when the listener picked one. */
  fun savesTo(context: Context): Uri? = chosenFolder(context)

  /** The MIME type for an audio file extension. */
  fun mimeFor(ext: String): String = mime[ext] ?: "application/octet-stream"

  private fun destinationName(context: Context): String {
    val tree = chosenFolder(context) ?: return BrandFolders.MUSIC_PATH
    val label = runCatching { DocumentsContract.getTreeDocumentId(tree).substringAfterLast(':') }.getOrDefault("folder")
    return "Selected folder: ${safeName(label).take(80)}"
  }

  /**
   * LIST-SAVE-FOLDER-001: a song copied into a saved list's folder becomes its kept copy when it had
   * none, so it plays offline and the cache limit never removes it.
   */
  fun keepAt(context: Context, url: String, uri: Uri) = synchronized(libraryLock) {
    if (urlAllowed(url) && libraryGet(context, url) == null) librarySet(context, url, uri)
  }

  /** The folder the owner chose for downloads, as (tree, its top document), or null for the Music folder. */
  fun chosenTreeDir(context: Context): Pair<Uri, Uri>? = chosenFolder(context)?.let { tree ->
    runCatching { tree to DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)) }.getOrNull()
  }

  private fun libraryGet(context: Context, url: String, pruneMissingFile: Boolean = true): Uri? = synchronized(libraryLock) {
    val prefs = context.getSharedPreferences(LIBRARY, Context.MODE_PRIVATE)
    val raw = prefs.getString(url, null) ?: return null
    val uri = Uri.parse(raw)
    val present = runCatching { context.contentResolver.openFileDescriptor(uri, "r")?.use { true } ?: false }.getOrDefault(false)
    // A temporarily unplugged/unavailable document provider is not proof the listener's permanent
    // download was deleted. Only a missing local file is definitive; preserve SAF/MediaStore mappings.
    if (!present) {
      if (pruneMissingFile && uri.scheme == "file" && uri.path?.let { !File(it).exists() } == true) prefs.edit().remove(url).apply()
      return null
    }
    uri
  }

  /** JPLAY-BRAND-002: rewrites every stored location (after the Android 8-9 folder rename). */
  fun rewriteStoredLocations(context: Context, fix: (String) -> String) = synchronized(libraryLock) {
    val prefs = context.getSharedPreferences(LIBRARY, Context.MODE_PRIVATE)
    val edit = prefs.edit()
    for ((url, v) in prefs.all) if (v is String) fix(v).takeIf { it != v }?.let { edit.putString(url, it) }
    edit.commit()
  }

  private fun librarySet(context: Context, url: String, uri: Uri) = synchronized(libraryLock) {
    context.getSharedPreferences(LIBRARY, Context.MODE_PRIVATE).edit().putString(url, uri.toString()).apply()
  }

  /** The player only needs a URI. Published cache names point at finalized files.
   * Never queue playback behind a whole-library eviction scan or descriptor probe.
   * The extractor still opens the file itself and handles a concurrent eviction. */
  internal fun playbackUri(context: Context, url: String): Uri? {
    if (url.startsWith(FolderImportText.PREFIX)) return FolderImport.localFile(context, url)?.first
    if (!urlAllowed(url)) return null
    val file = cacheFile(context, url)
    if (file != null && file.isFile && file.length() > 0) {
      file.setLastModified(System.currentTimeMillis())
      return Uri.fromFile(file)
    }
    return context.getSharedPreferences(LIBRARY, Context.MODE_PRIVATE)
      .getString(url, null)?.let(Uri::parse)
  }

  /** The held file for a link (its URI, size and MIME type), for the activity to serve at the app origin. */
  fun localFile(context: Context, url: String): Triple<Uri, Long, String>? {
    // FOLDER-IMPORT-ANDROID-001: a song from an imported folder is its own file, while the folder stays imported.
    if (url.startsWith(FolderImportText.PREFIX)) return FolderImport.localFile(context, url)
    if (!urlAllowed(url)) return null
    val uri = libraryGet(context, url) ?: cachedGet(context, url)?.let(Uri::fromFile) ?: return null
    val size = runCatching { context.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } }.getOrNull() ?: return null
    val type = context.contentResolver.getType(uri) ?: mime[uri.lastPathSegment?.substringAfterLast('.', "")?.lowercase() ?: ""] ?: "application/octet-stream"
    return Triple(uri, size, type)
  }
  private val order = CopyOnWriteArrayList<String>()
  private val history = JobHistory()
  private val events = java.util.concurrent.CopyOnWriteArraySet<(String) -> Unit>()
  fun onJobEvent(listener: (String) -> Unit): () -> Unit { events.add(listener); return { events.remove(listener) } }

  private fun finished(job: Job) {
    MusicWork.transfer(null, job.id, false)
    synchronized(libraryLock) {
      if (jobs[job.id] !== job) return
      history.finish(job.id, android.os.SystemClock.elapsedRealtime()).forEach { id ->
        jobs.remove(id)
        order.remove(id)
      }
    }
    if (job.linkedInstead) return // A remote hit is neither a local file nor a failed source.
    val out = JSONObject().put("url", job.url).put("state", if (job.state == "done") "ready" else "failed")
      .put("error", job.error).toString()
    events.forEach { runCatching { it(out) } }
  }
  private val workers = Executors.newFixedThreadPool(DOWNLOAD_THREADS)
  private val queue = DownloadQueue { task -> workers.execute(task) }
  private val setup = Executors.newSingleThreadExecutor()
  private val starting = AtomicBoolean(false)

  @Volatile private var ready = false
  @Volatile private var failure: String? = null
  @Volatile private var version: String? = null

  /** YT-COOKIES-TEST-001: starts setup if needed and waits for it (up to [waitMs]); false when not ready in time. */
  fun awaitReady(context: Context, waitMs: Long): Boolean {
    warmUp(context)
    val until = android.os.SystemClock.elapsedRealtime() + waitMs
    while (!ready && failure == null && android.os.SystemClock.elapsedRealtime() < until) Thread.sleep(250)
    return ready
  }

  /** First-run setup: unpacks Python, yt-dlp and ffmpeg on a background thread. Safe to call repeatedly. */
  fun warmUp(context: Context) {
    if (ready || !starting.compareAndSet(false, true)) return
    val app = context.applicationContext
    val cooldown = app.getSharedPreferences("youtube_playback_pause", Context.MODE_PRIVATE)
    youtubeBackoff.restore(cooldown.getLong("end", 0) - System.currentTimeMillis()) { duration ->
      cooldown.edit().putLong("end", System.currentTimeMillis() + duration).apply()
    }
    setup.execute {
      val began = android.os.SystemClock.elapsedRealtime()
      try {
        YoutubeDL.getInstance().init(app)
        FFmpeg.getInstance().init(app)
        version = YoutubeDL.getInstance().version(app)
        failure = null
        runCatching { PublicStreams.prepare(app) }
        ready = true
        Log.i(TAG, "setup ready in ${android.os.SystemClock.elapsedRealtime() - began} ms (update not awaited)")
        // YouTube changes often and old yt-dlp builds stop working, so fetch the newest release in the
        // background. If the phone is offline or the update fails, the bundled build keeps working.
        try {
          ExtractorAccess.update { beforeInstall ->
            // youtubedl-android 0.18.1 downloads in cacheDir first and
            // obtains noBackupFilesDir immediately before replacing yt-dlp.
            // Never hold up playback for the network part of the update.
            val destination = object : android.content.ContextWrapper(app) {
              override fun getNoBackupFilesDir(): File {
                beforeInstall()
                PublicStreams.invalidate()
                return super.getNoBackupFilesDir()
              }
            }
            YoutubeDL.getInstance().updateYoutubeDL(destination, YoutubeDL.UpdateChannel.STABLE)
          }
          version = YoutubeDL.getInstance().version(app)
        } catch (_: Throwable) {
        }
      } catch (e: Throwable) {
        failure = e.message ?: e.javaClass.simpleName
        starting.set(false)
      }
    }
  }

  /** Direct public audio only; mirrored by web/src/engine/public-preview.ts. */
  fun previewAllowed(raw: String?): Boolean {
    if (raw == null || raw.length > 2048 || raw.any { it.isWhitespace() || it.code < 32 }) return false
    val u = runCatching { URI(raw) }.getOrNull() ?: return false
    val host = u.host?.lowercase() ?: return false
    return u.scheme == "https" && u.userInfo == null && u.port in listOf(-1, 443) &&
      (host in PREVIEW_HOSTS || PREVIEW_SUFFIXES.any(host::endsWith)) &&
      (u.path ?: "").lowercase().let { it.endsWith(".m4a") || it.endsWith(".mp3") || it.endsWith(".aac") }
  }

  /**
   * FOLDER-IMPORT-ANDROID-001: a link a song may play from: a download link, or an imported folder's song (opened only
   * through [localFile], which checks its folder is still imported). Never handed to yt-dlp.
   */
  fun sourceAllowed(raw: String): Boolean = urlAllowed(raw) || FolderImportText.isLink(raw)

  fun urlAllowed(raw: String): Boolean {
    if (raw.length > 500 || raw.any { it.isWhitespace() || it.code < 32 }) return false
    val u = runCatching { URI(raw) }.getOrNull() ?: return false
    if (u.scheme != "https" || u.userInfo != null) return false
    val host = (u.host ?: return false).lowercase()
    val archiveAudio = host == "archive.org" && u.port in listOf(-1, 443) && u.query == null && u.fragment == null &&
      !(u.path ?: "").contains("..") && Regex("^/download/[A-Za-z0-9][A-Za-z0-9._-]{1,100}/[A-Za-z0-9][A-Za-z0-9._ ()&+-]{0,180}\\.(mp3|m4a|flac)$", RegexOption.IGNORE_CASE).matches(u.path ?: "")
    // The canonical track page only, compared against the RAW link exactly as web/Windows do:
    // the host must already be lowercase, the port must be absent, and getRawPath() is used so
    // percent-escapes are NOT decoded (getPath() would turn /a/b%2E%2E/ into /a/b../ and let a
    // dot segment through, which would make Android laxer than the other two shells).
    val hearThisTrack = host == "hearthis.at" && u.port == -1 && u.query == null && u.fragment == null &&
      raw == "https://hearthis.at" + (u.rawPath ?: "") &&
      Regex("^/[A-Za-z0-9][A-Za-z0-9._-]{0,100}/[A-Za-z0-9][A-Za-z0-9._-]{0,180}/$").matches(u.rawPath ?: "")
    return archiveAudio || hearThisTrack || host in YTDLP_HOSTS || previewAllowed(raw) ||
      (YTDLP_SUFFIXES.any(host::endsWith) && host != "www.bandcamp.com" && Regex("^/track/[^/]+/?$").matches(u.path ?: ""))
  }

  fun health(context: Context): JSONObject {
    val tools = JSONArray()
    val state = when {
      ready -> null
      failure != null -> "This app could not set up yt-dlp: $failure"
      else -> "Setting up on first run; it unpacks itself the first time the app opens, which takes a few seconds."
    }
    tools.put(JSONObject().put("id", "yt-dlp").put("present", ready).put("version", version ?: JSONObject.NULL).put("method", "the real yt-dlp, run inside this app").put("detail", state ?: JSONObject.NULL))
    tools.put(
      JSONObject().put("id", "spotdl").put("present", ready).put("version", JSONObject.NULL)
        .put("method", "spotDL's own method: Spotify track, matched on YouTube Music, downloaded with yt-dlp. The spotdl program itself needs packages with no Android build.")
        .put("detail", state ?: JSONObject.NULL),
    )
    tools.put(JSONObject().put("id", "ffmpeg").put("present", ready).put("version", if (ready) "bundled with this app" else JSONObject.NULL).put("method", "the real ffmpeg, run inside this app").put("detail", state ?: JSONObject.NULL))
    // The private audio cache is the app's real audio footprint, so the page can show it against
    // the owner's limit instead of the WebView's own storage estimate, which never sees these files.
    return JSONObject().put("ready", ready).put("runs_spotdl", false).put("tools", tools).put("saves_to", destinationName(context))
      .put("cache_bytes", cacheBytes(context)).put("cache_limit_bytes", cacheLimit(context))
  }

  /**
   * YT-COOKIES-001: what Settings may know about the saved YouTube sign-in: whether one is saved, how many cookies,
   * when, and when its sign-in cookie expires. Never a cookie name's value.
   */
  private fun cookieView(s: YtCookieStore.Status): JSONObject = JSONObject().put("saved", s.saved).put("count", s.count)
    .put("saved_at", s.savedAt ?: JSONObject.NULL).put("expires_at", s.expiresAt ?: JSONObject.NULL).put("problem", s.problem ?: JSONObject.NULL)

  fun handle(context: Context, req: JSONObject): JSONObject = FolderImport.dlAnswer(context, req) ?: when (val op = req.optString("op")) {
    "yt-cookies" -> { YtCookies.init(context); cookieView(YtCookies.status(req.optString("accountId").ifEmpty { null })) }
    "yt-cookies-save" -> {
      YtCookies.init(context)
      val (status, error) = YtCookies.save(req.optString("text"), req.optString("accountId").ifEmpty { null })
      if (status != null) Streams.forgetAgeFailures()
      if (error != null) JSONObject().put("error", error) else cookieView(status!!)
    }
    "yt-cookies-test" -> YtCookies.test(context, req.optString("accountId").ifEmpty { null }).json(System.currentTimeMillis())
    "yt-cookies-clear" -> {
      val accountId = req.optString("accountId").ifEmpty { null }
      YtCookies.init(context); YtCookies.clear(accountId); Streams.forgetAgeFailures(); cookieView(YtCookies.status(accountId))
    }
    "yt-accounts" -> {
      YtCookies.init(context)
      val accounts = JSONObject()
      YtCookies.statusAll().forEach { (id, status) -> accounts.put(id, cookieView(status)) }
      JSONObject().put("active", YtCookies.active() ?: JSONObject.NULL).put("accounts", accounts)
    }
    "yt-accounts-active" -> {
      YtCookies.init(context)
      JSONObject().put("active", YtCookies.select(req.optString("accountId").ifEmpty { null }) ?: JSONObject.NULL)
    }
    "listening-history" -> ListeningHistory.list(context, req.optBoolean("clear"))
    "health" -> health(context)
    "start" -> JSONObject().put("job", view(start(context, req.optString("url"), req.optString("tool"),
      req.optString("format"), req.optString("label"), req.optBoolean("cache"), req.optBoolean("background"),
      req.optBoolean("offline"), req.optString("source") == "downbeat")))
    "cache-config" -> configureCache(context, req)
    "cache-clear" -> clearCache(context)
    "evict" -> evict(context, req.optString("url"))
    "keep" -> keep(context, req.optString("url"))
    "jobs" -> JSONObject().put("jobs", JSONArray().also { a -> val now = android.os.SystemClock.elapsedRealtime()
      val active = req.optBoolean("active")
      order.forEach { id -> if (!active || history.recent(id, now)) jobs[id]?.let { a.put(view(it)) } }
     })
    "cancel" -> JSONObject().put("ok", cancel(req.optString("id")))
    "forget" -> { val id = req.optString("id"); cancel(id); history.forget(id); order.remove(id); JSONObject().put("ok", jobs.remove(id) != null) }
    "reveal" -> JSONObject().put("ok", reveal(context, req.optString("id")))
    "open-list" -> ListFolder.open(context, req)
    "hub" -> HubLink.handle(context, req)
    "save-list" -> if (HubLink.folders(context) || req.optString("library").isNotEmpty()) HubLink.saveList(context, req) else ListSave.save(context, req)
    "open-saved" -> if (HubLink.folders(context)) JSONObject().put("ok",false).put("folder","jPlay Music") else ListSave.open(context, req)
    "local-batch" -> {
      // READ-ONLY-BADGE-001: one bounded bridge round trip for visible badges; no cache-recency touch
      // and no index pruning on transient storage-provider errors.
      val urls = req.optJSONArray("urls") ?: throw IllegalArgumentException("urls must be an array.")
      require(urls.length() <= 100) { "At most 100 badge links per request." }
      val items = JSONObject()
      for (i in 0 until urls.length()) {
        val url = urls.getString(i)
        if (!urlAllowed(url)) continue
        items.put(url, JSONObject().put("kept", libraryGet(context, url, pruneMissingFile = false) != null)
          .put("cached", cachedGet(context, url, touch = false) != null))
      }
      JSONObject().put("items", items)
    }
    "local" -> {
      val url = req.optString("url")
      require(urlAllowed(url)) { "Not a link this app downloads from." }
      val held = localFile(context, url)
      val running = jobs.values.any { it.url == url && (it.state == "queued" || it.state == "running") }
      // The selected-song controller polls this endpoint too, not just the background job list.
      val latest = order.asReversed().firstNotNullOfOrNull { jobs[it]?.takeIf { job -> job.url == url } }
      JSONObject()
        .put("file", held?.let { (uri, size, _) ->
          val name = uri.lastPathSegment ?: "song"
          JSONObject().put("name", if (req.optString("source") == "downbeat") cacheDisplayName(context, url, name) else name)
            .put("bytes", size)
        } ?: JSONObject.NULL)
        .put("cached", cachedGet(context, url) != null)
        .put("kept", libraryGet(context, url) != null)
        .put("running", running)
        .put("error", if (held == null && !running && latest?.state == "failed") latest.error ?: "The source could not be downloaded." else JSONObject.NULL)
    }
    else -> throw IllegalArgumentException("Unknown request: $op")
  }

  private fun start(context: Context, url: String, tool: String, format: String, label: String, cache: Boolean,
                    background: Boolean = false, offline: Boolean = false, downbeat: Boolean = false): Job = synchronized(libraryLock) {
    // The page maps a Spotify link to a YouTube Music link first, so only yt-dlp is ever run here.
    require(tool == "yt-dlp") { "Only yt-dlp runs on this device." }
    require(!downbeat || Downbeat.accepts(url)) { "Downbeat requires a single YouTube or YouTube Music recording." }
    require(format in FORMATS) { "Unsupported format." }
    require(urlAllowed(url)) { "yt-dlp downloads from YouTube, YouTube Music and SoundCloud links." }
    val active = jobs.values.filter { it.url == url && (it.state == "queued" || it.state == "running") }
    val chosen = active.firstOrNull { it.format == format && it.cache == cache }
      ?: active.firstOrNull { !cache && format == "original" && it.format == format && it.cache }
    chosen?.let {
      if (offline) it.offline = true
      if (decideDownload(listOf(DownloadRequest(it.url, it.format, it.cache)), url, format, cache) == DownloadDecision.REUSE_AND_KEEP) it.keepRequested = true
      if (!background) queue.submit(it.id, false) {}
      return it
    }
    require(jobs.values.count { it.state == "queued" || it.state == "running" } < 20) { "Too many downloads are waiting. Let some finish first." }
    val id = UUID.randomUUID().toString()
    val dir = File(File(context.cacheDir, "dl-jobs"), id).also { it.mkdirs() }
    val job = Job(id, url, format, label.take(200), dir, cache).also {
      it.offline = offline
      it.publicOnly = downbeat
      it.downbeat = downbeat
    }
    jobs[id] = job
    MusicWork.transfer(context, job.id, true)
    order.add(id)
    val app = context.applicationContext
    job.queueTask = queue.submit(job.id, background) {
      try {
        run(app, job)
      } catch (e: Throwable) {
        if (!job.cancelled) fail(job, e.message ?: e.javaClass.simpleName)
      } finally {
        if (job.cancelled && job.state != "failed") job.state = "cancelled"
        finished(job)
        runCatching { job.dir.deleteRecursively() }
      }
    }
    return job
  }

  private fun run(context: Context, job: Job) {
    MusicPause.shared.awaitDownload { job.cancelled }
    if (job.cancelled) { job.state = "cancelled"; job.stage = "done"; return }
    val dequeued = android.os.SystemClock.elapsedRealtime()
    val tag = job.id.take(8)
    // A tap may promote a queued playback request to foreground while Docker
    // confirms its match. Only explicit offline requests need a second copy.
    synchronized(libraryLock) {
      if (mayStreamInstead(job.cache, job.format, job.keepRequested, job.offline) && HubLink.canStreamInstead(job.url)) {
        job.linkedInstead=true; job.state="cancelled"; job.stage="done"
        HubLink.transfers.avoided()
        return
      }
    }
    if (HubLink.pull(context, job)) return finishFiles(context, job, dequeued, tag)
    if (job.cancelled) { job.state = "cancelled"; job.stage = "done"; return }
    // DL-COLD-READY-001: the car can start a download with the phone app never opened, before (or
    // while) yt-dlp unpacks. Start setup if nobody has, and wait for it, bounded, rather than fail.
    if (!ready) {
      warmUp(context)
      SetupWait.await({ if (ready) SetupWait.State.READY else if (starting.get()) SetupWait.State.STARTING else SetupWait.State.FAILED })
    }
    if (!ready) return fail(job, failure?.let { "yt-dlp could not be set up: $it" } ?: "yt-dlp is still unpacking itself. Try again in a moment.")
    synchronized(libraryLock) {
      if (job.cancelled) return
      job.state = "running"
      job.stage = "fetching"
    }
    val began = android.os.SystemClock.elapsedRealtime()
    Log.i(TAG, "$tag start ${if (job.queueTask?.background == true) "background" else "foreground"} waited ${began - job.created} ms")
    Log.i(TAG, "$tag wait breakdown: queue ${dequeued - job.created} ms, setup ${began - dequeued} ms")
    var problem: String? = null
    // YT-COOKIES-001: the listener's YouTube sign-in for this job's runs (null when none or not a YouTube link).
    if (youtubeBackoff.active(job.url)) return fail(job, "YouTube requests temporarily paused. Try again in a few minutes.")
    val explicitDownbeat = job.publicOnly
    val signIn = if (explicitDownbeat) null else YtCookies.openFor(job.url)
    job.downbeat = Downbeat.use(job.url, signedIn = signIn != null)
    // YT-SIGNIN-FAST-001: a video known to be age-gated goes straight to the signed-in attempt.
    val offer = if (signIn == null) Streams.downloading(job.url) else null
    val attempts = if (explicitDownbeat) listOf(null) else
      YtdlpClients.attempts(job.url, gatedAndSignedIn = signIn != null && AgeGated.has(job.url))
    try { clientsLoop@ for ((i, clients) in attempts.withIndex()) {
      if (i > 0) {
        // A failed attempt can leave a partial file behind; the next one starts from an empty folder.
        job.dir.listFiles()?.forEach { it.deleteRecursively() }
        job.percent = null
        Log.i(TAG, "$tag ${clients ?: "default clients"} after: $problem")
      }
      // An update can interrupt yt-dlp. Keep its job, client and partial file for the retry.
      while (true) {
        MusicPause.shared.awaitDownload { job.cancelled }
        if (job.cancelled) return
        val work = MusicPause.shared.begin {
          if (job.stage == "fetching") YoutubeDL.getInstance().destroyProcessById(job.id)
        } ?: continue
        // The library throws on a non-zero exit rather than returning it, so a failed attempt is a catch.
        val attemptBegan = android.os.SystemClock.elapsedRealtime()
        var terminalAge = false
        // MOBILE-SPEED-001: an anonymous YouTube extractor that has returned no NEW audio percentage in 75 seconds
        // should yield to the next client/queue song on metered data. This is an idle timer, NOT a whole-song cap:
        // every increase in downloaded bytes resets it. Never watchdog signed-in runs or other providers.
        val metered = runCatching { context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered }.getOrDefault(false)
        val lastProgress = AtomicLong(attemptBegan)
        val stalled = AtomicBoolean(false)
        var bestPercent = -1f // touched only by yt-dlp's progress callback
        var watch: Timer? = null
        val exit = try {
          ExtractorAccess.run {
            if (work.paused) throw java.io.InterruptedIOException("App update")
            // Start the idle clock *after* the extractor read lock is acquired. An updater may hold the write lock
            // for up to 45s; its wait is not stalled network traffic and must not abandon this song.
            lastProgress.set(android.os.SystemClock.elapsedRealtime())
            if (metered && signIn == null && (attempts.size == 2 || explicitDownbeat)) watch = Timer("jPlay:yt-dlp-stall", true).apply {
              scheduleAtFixedRate(object : TimerTask() {
                override fun run() {
                  if (job.cancelled || !YtdlpClients.stalled(metered, true, lastProgress.get(),
                      android.os.SystemClock.elapsedRealtime(), complete = job.stage == "converting" || (job.percent ?: 0.0) >= 100.0)) return
                  if (stalled.compareAndSet(false, true)) {
                    Log.w(TAG, "$tag metered attempt stalled: 75 seconds without new audio progress; trying next client/song")
                    runCatching { YoutubeDL.getInstance().destroyProcessById(job.id) }
                  }
                }
              }, 5_000L, 5_000L)
            }
            YoutubeDL.getInstance().execute(request(context, job, clients, Streams.cookiesFor(clients, signIn?.path), signedIn = signIn != null), job.id) { progress, _, line ->
              if (progress >= 0f) {
                job.percent = progress.toDouble().coerceIn(0.0, 100.0)
                if (progress > bestPercent) { bestPercent = progress; lastProgress.set(android.os.SystemClock.elapsedRealtime()) }
              }
              val t = line.trim()
              if (t.startsWith("JPLAY_STREAM:")) {
                offer?.invoke(t.removePrefix("JPLAY_STREAM:"))
              } else if (t.isNotEmpty()) {
                if (BuildConfig.DEBUG && !t.startsWith("[download]  ")) Log.i(TAG, "$tag +${android.os.SystemClock.elapsedRealtime() - began} ms ${t.take(160)}")
                job.message = t.take(300)
                if (t.startsWith("[ExtractAudio]") || t.startsWith("[Merger]") || t.startsWith("[Metadata]")) job.stage = "converting"
              }
            }
          }.let { resp -> if (resp.exitCode != 0) youtubeBackoff.observe(job.url,resp.err); terminalAge = isYouTubeAgeFailure(job.url, resp.err); if (resp.exitCode != 0) lastLine(resp.err) ?: "yt-dlp exited with code ${resp.exitCode}." else null }
        } catch (e: Exception) {
          if (job.cancelled) return
          youtubeBackoff.observe(job.url,e.message)
          terminalAge = isYouTubeAgeFailure(job.url, e.message)
          if (stalled.get()) "Metered download made no progress for 75 seconds; trying the next source."
          else lastLine(e.message ?: "") ?: e.javaClass.simpleName
        } finally {
          watch?.cancel()
          MusicPause.shared.end(work)
        }
        if (job.cancelled) return
        if (work.paused && (exit != null || audioFiles(job).isEmpty())) continue
        if (terminalAge) AgeGated.add(job.url)
        problem = exit ?: if (audioFiles(job).isEmpty()) "yt-dlp finished without producing an audio file." else null
        Log.i(TAG, "$tag attempt ${i + 1}/${attempts.size} ${clients ?: "default clients"}: ${android.os.SystemClock.elapsedRealtime() - attemptBegan} ms, ${if (problem == null) "complete" else "failed"}")
        if (problem == null || youtubeBackoff.active(job.url) || (terminalAge && Streams.ageIsFinal(clients, signIn?.path))) break@clientsLoop
        break
      }
    } } finally { offer?.invoke(null); YtCookies.close(signIn, keep = problem == null) }
    if (problem != null) return fail(job, problem)
    finishFiles(context, job, began, tag)
  }

  private fun finishFiles(context: Context, job: Job, began: Long, tag: String) {
    job.stage = "finalizing"
    val found = audioFiles(job)
    if (job.cache) {
      if (found.size != 1) return fail(job, "Private playback cache requires exactly one audio file.")
      val ran = android.os.SystemClock.elapsedRealtime()
      val cached = cacheSong(context, job, found.single())
      Log.i(TAG, "$tag done: fetch ${ran - began} ms, cache ${android.os.SystemClock.elapsedRealtime() - ran} ms, ${cached.length()} bytes")
      job.files.add(Triple(safeName(found.single().name), cached.length(), Uri.fromFile(cached)))
      // DL-KEEP-DURING-PREFETCH-001: a Download press that shared this fetch must publish a real
      // Music-file destination before the job reports success. A failed export stays a failed job
      // even though its private cache copy succeeded; the listener may retry Keep without fetching.
      val keepNow = synchronized(libraryLock) {
        if (!job.keepRequested) {
          job.savedTo = "Private audio cache"
          job.state = "done"
          job.stage = "done"
          job.percent = 100.0
          false
        } else { keepPins.add(job.url); true }
      }
      if (keepNow) {
        try {
          val (name, uri, where) = saveToMusic(context, cached, cacheDisplayName(context, job.url, found.single().name))
          check(uri != null) { "Could not save song to Music." }
          librarySet(context, job.url, uri)
          job.files.clear()
          job.files.add(Triple(name, cached.length(), uri))
          job.savedTo = where
          job.state = "done"
          job.stage = "done"
          job.percent = 100.0
        } finally { synchronized(libraryLock) { keepPins.remove(job.url) } }
      }
      landed(job.url)
      return
    }
    for (f in found) {
      val (name, uri, where) = saveToMusic(context, f)
      job.files.add(Triple(name, f.length(), uri))
      job.savedTo = where
    }
    if (found.size == 1) job.files.firstOrNull()?.third?.let { librarySet(context, job.url, it) }
    job.state = "done"
    job.stage = "done"
    job.percent = 100.0
    landed(job.url)
  }

  private fun audioFiles(job: Job): List<File> =
    job.dir.walkTopDown().maxDepth(4).filter { it.isFile && it.extension.lowercase() in audioExtensions }.sortedBy { it.name }.toList()

  /** Every option is written here; nothing from the page but the URL and format reaches yt-dlp. */
  private fun request(context: Context, job: Job, clients: String?, cookies: String? = null, signedIn: Boolean = false): YoutubeDLRequest {
    val r = YoutubeDLRequest(job.url)
    r.addOption("--ignore-config")
    r.addOption("--no-colors")
    r.addOption("--newline")
    if (cookies == null) {
      r.addOption("--print", "before_dl:JPLAY_STREAM:%(.{url,http_headers,ext,acodec,vcodec,protocol,duration})j")
      r.addOption("--no-simulate")
      r.addOption("--no-quiet")
      r.addOption("--progress")
    }
    r.addOption("--no-mtime")
    // YT-SIGNIN-FAST-001: signed-in runs keep yt-dlp's cache of solved player challenges (see Streams.options).
    val cache = YtCookies.cacheDir
    if (cookies != null && cache != null) r.addOption("--cache-dir", cache) else r.addOption("--no-cache-dir")
    r.addOption("--no-playlist")
    // MOBILE-SPEED-001: limit stalled sockets/repeated fetches on metered networks without truncating any progressing song.
    val metered = runCatching { context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered }.getOrDefault(false)
    val fast = metered && !signedIn // a sign-in may need slower JS challenge work; keep yt-dlp defaults.
    for ((option, value) in YtdlpClients.meteredOptions(metered, signedIn)) r.addOption(option, value)
    if (job.cache && android.net.Uri.parse(job.url).host in setOf("soundcloud.com", "www.soundcloud.com", "m.soundcloud.com", "on.soundcloud.com")) {
      if (!fast) {
        r.addOption("--socket-timeout", "15")
        r.addOption("--retries", "2")
      }
      r.addOption("--fragment-retries", "2")
      r.addOption("--abort-on-unavailable-fragments")
      r.addOption("--format", "bestaudio[format_id!*=preview]/best[format_id!*=preview]")
    }
    Log.i(TAG, "${job.id.take(8)} yt-dlp network=${if (metered) "metered" else "unmetered"} socket/retries=${if (fast) "15s/2" else "default"}")
    // DL-MOBILE-FRAGMENTS-001: measured uncached HLS 9-10s -> 5-6s on the LTE-shaped AVD.
    // Bound concurrency within explicit downloads; keep background jobs and full-quality formats unchanged.
    r.addOption("--concurrent-fragments", downloadFragmentParallelism(job.queueTask?.background == true).toString())
    if (job.cache) r.addOption("--max-filesize", cacheLimit(context).toString())
    r.addOption("--paths", job.dir.absolutePath)
    r.addOption("--output", "%(title).180B.%(ext)s")
    r.addOption("--extract-audio")
    if (job.downbeat) {
      if (job.publicOnly) r.addOption("--restrict-filenames")
      for ((option, value) in Downbeat.options(job.format)) r.addOption(option, value)
    }
    r.addOption("--embed-metadata")
    if (job.format != "original") r.addOption("--audio-format", job.format)
    if (clients != null) r.addOption("--extractor-args", clients)
    // YT-COOKIES-001: a private per-run copy of the listener's YouTube sign-in (age-restricted songs).
    if (cookies != null) r.addOption("--cookies", cookies)
    // YT-COOKIES-RUNTIME-001: signed in, YouTube's stream links need a JavaScript challenge solved.
    if (cookies != null || job.downbeat) YtCookies.js?.let { r.addOption("--js-runtimes", it) }
    // Debug builds only: extra yt-dlp options from files/ytdlp-extra-args (one per line), for timing
    // experiments on a device without a rebuild. Release builds never read it.
    if (BuildConfig.DEBUG) File(context.filesDir, "ytdlp-extra-args").takeIf { it.isFile }?.readLines()
      ?.map { it.trim() }?.filter { it.isNotEmpty() }?.forEach { line ->
        val sp = line.indexOf(' ')
        if (sp < 0) r.addOption(line) else r.addOption(line.substring(0, sp), line.substring(sp + 1))
      }
    return r
  }

  /**
   * Told the link of every song the moment its file is held, so a player waiting for the song the
   * listener chose opens it then rather than on its next look (DL-FAST-001).
   */
  private val landedListeners = java.util.concurrent.CopyOnWriteArraySet<(String) -> Unit>()
  fun onLanded(listener: (String) -> Unit): () -> Unit { landedListeners.add(listener); return { landedListeners.remove(listener) } }
  private fun landed(url: String) = landedListeners.forEach { runCatching { it(url) } }

  /** Radio excerpts share the owner-selected kept-music destination, never a renderer path. */
  fun saveRadioRecording(context: Context, file: File, title: String): JSONObject {
    val display = "${safeName(title).take(110)} - recording excerpt - ${System.currentTimeMillis()}.wav"
    val (name, uri, where) = saveToMusic(context, file, display)
    return JSONObject().put("file", uri?.toString() ?: name).put("saved_to", where).put("bytes", file.length())
  }

  /** Copies into a chosen SAF tree, otherwise Music/jPlay. */
  private fun saveToMusic(context: Context, f: File, displayName: String = f.name): Triple<String, Uri?, String> {
    val name = safeName(displayName)
    val type = mime[f.extension.lowercase()] ?: "application/octet-stream"
    chosenFolder(context)?.let { tree ->
      val resolver = context.contentResolver
      val parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
      val uri = DocumentsContract.createDocument(resolver, parent, type, name)
        ?: throw IOException("Selected folder is unavailable; choose it again.")
      try {
        (resolver.openOutputStream(uri) ?: throw IOException("Could not write to selected folder.")).use { out ->
          f.inputStream().use { it.copyTo(out) }
        }
      } catch (e: Exception) {
        runCatching { DocumentsContract.deleteDocument(resolver, uri) }
        throw e
      }
      return Triple(name, uri, destinationName(context))
    }
    if (Build.VERSION.SDK_INT >= 29) {
      val values = ContentValues().apply {
        put(MediaStore.Audio.Media.DISPLAY_NAME, name)
        put(MediaStore.Audio.Media.MIME_TYPE, type)
        put(MediaStore.Audio.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MUSIC}/${BrandFolders.NAME}")
        put(MediaStore.Audio.Media.IS_PENDING, 1)
      }
      val resolver = context.contentResolver
      val uri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values) ?: throw java.io.IOException("Could not create a file in the Music folder.")
      try {
        (resolver.openOutputStream(uri) ?: throw IOException("Could not open Music destination.")).use { out -> f.inputStream().use { it.copyTo(out) } }
        if (resolver.update(uri, ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }, null, null) < 1) throw IOException("Could not publish Music file.")
      } catch (e: Exception) {
        resolver.delete(uri, null, null)
        throw e
      }
      return Triple(name, uri, BrandFolders.MUSIC_PATH)
    }
    val dir = File(context.getExternalFilesDir(Environment.DIRECTORY_MUSIC), BrandFolders.NAME).also { it.mkdirs() }
    val dest = File(dir, name)
    f.copyTo(dest, overwrite = false)
    return Triple(name, Uri.fromFile(dest), dir.absolutePath)
  }

  private fun cancel(id: String): Boolean = synchronized(libraryLock) {
    val j = jobs[id] ?: return false
    if (j.state == "queued" || j.state == "running") {
      j.cancelled = true
      j.queueTask?.let(queue::cancel)
      runCatching { YoutubeDL.getInstance().destroyProcessById(id) }
      if (j.state == "queued") { j.state = "cancelled"; j.stage = "done"; finished(j); j.dir.deleteRecursively() }
    }
    return true
  }

  private fun reveal(context: Context, id: String): Boolean {
    val uri = jobs[id]?.files?.firstOrNull()?.third ?: return false
    val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "audio/*").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return runCatching { context.startActivity(intent) }.isSuccess
  }

  private fun fail(job: Job, reason: String) {
    job.state = "failed"
    job.stage = "done"
    job.error = reason.take(600)
  }

  private fun view(j: Job): JSONObject {
    val files = JSONArray()
    j.files.forEach { (n, b, _) -> files.put(JSONObject().put("name", n).put("bytes", b)) }
    return JSONObject().put("id", j.id).put("url", j.url).put("tool", "yt-dlp").put("format", j.format).put("label", j.label)
      .apply { if (j.downbeat) put("source", "downbeat") }
      .put("state", j.state).put("stage", j.stage).put("percent", j.percent ?: JSONObject.NULL).put("message", j.message ?: JSONObject.NULL)
      .put("error", j.error ?: JSONObject.NULL).put("files", files).put("saved_to", j.savedTo ?: JSONObject.NULL)
      .put("cached", j.cache)
  }

  fun safeName(name: String): String {
    val cleaned = name.replace(Regex("[\\u0000-\\u001f<>:\"/\\\\|?*]"), "_").trim().trim('.')
    return if (cleaned.isEmpty()) "song" else cleaned.take(160)
  }

  /** yt-dlp's last ERROR line; warnings (an old version, skipped formats) are not the reason it failed. */
  private fun lastLine(stderr: String): String? {
    val at = stderr.lastIndexOf("ERROR:")
    if (at < 0) return stderr.split("\n").map { it.trim() }.lastOrNull { it.isNotEmpty() && !it.startsWith("WARNING:", ignoreCase = true) }?.take(600)
    return stderr.substring(at + 6).trim().lineSequence().first().trim().take(600)
  }
}
