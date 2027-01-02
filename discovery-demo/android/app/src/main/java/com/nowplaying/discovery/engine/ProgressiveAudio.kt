package com.nowplaying.discovery.engine

import android.media.MediaDataSource
import com.nowplaying.discovery.Streams
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Feed the extractor the first audio block as soon as it arrives. The platform HTTP
 * extractor can buffer for several seconds before even reporting the audio track.
 * Keep reading the same response for sequential playback. Container probes and seeks
 * can revisit recent blocks without reconnecting.
 */
internal class AudioBlocks private constructor(
  seed: AudioBlocks?,
  private var local: () -> File?,
  private val validate: ((HttpURLConnection, Long) -> Unit)?,
  private val retryOpeningTimeout: Boolean,
  private val connect: (Long) -> HttpURLConnection,
) : AutoCloseable {
  constructor(
    local: () -> File? = { null },
    validate: ((HttpURLConnection, Long) -> Unit)? = null,
    retryOpeningTimeout: Boolean = false,
    connect: (Long) -> HttpURLConnection,
  ) : this(null, local, validate, retryOpeningTimeout, connect)
  private var disk: RandomAccessFile? = null
  private var checkedFile = false
  private val prefix: ByteArray
  private val blocks = LinkedHashMap<Long, ByteArray>(8, 0.75f, true)
  private var input: InputStream? = null
  private var connection: HttpURLConnection? = null
  private var cursor = 0L
  var size = -1L
    private set
  var startPrepared = false
    private set

  init {
    if (seed == null) {
      try { prefix = block(0) } catch (e: Exception) { close(); throw e }
    } else {
      check(seed.startPrepared && seed.connection == null && seed.blocks.isNotEmpty())
      prefix = seed.prefix
      size = seed.size
      blocks.putAll(seed.blocks)
      startPrepared = true
    }
  }

  /** Retain one disconnected start per URL. Byte arrays are immutable once
   * published. Every decoder gets its own cursor, eviction order and socket.
   * A cancelled spare deck, a seek or Back cannot consume another start. */
  fun reader(offline: Boolean = false): AudioBlocks =
    AudioBlocks(this, { null }, validate, retryOpeningTimeout,
      if (offline) { _ -> throw IOException("Outside retained audio") } else connect)
  private val ogg = prefix.size >= 4 && prefix.decodeToString(0, 4) == "OggS"
  private val mp4 = prefix.size >= 8 && prefix.decodeToString(4, 8) == "ftyp"
  // The car often has just one block on mobile data. Indexing a whole Ogg
  // here would download it before playback and again as the decoder advances.
  // Permit the same header and final granule windows as a fully warmed start.
  // Android also scans past the buffered header of MP4s in setDataSource.
  // Only limit this scan once both MP4 windows are present. Ordinary reads
  // resume on the full source, and a later seek can rebuild the index.
  fun deferIndex() = (ogg || (mp4 && startPrepared)) && tailStart() > START_BYTES
  fun startProbeAllowed(position: Long) = position < START_BYTES || position >= tailStart()

  /** A speculative request retains just block zero. Do not keep a connection
   * or the decoder open between songs. Later reads resume at the next block. */
  fun keepPrefix() = disconnect()
  /** Prime the reads MediaExtractor makes before it can return PCM. A lone
   * 16 KiB prefix leaves an Ogg duration probe and the decoder's next read
   * waiting for separate HTTP round trips on the listener's tap. */
  fun prepareStart() {
    try {
      var offset = BLOCK.toLong()
      while (offset < minOf(size, START_BYTES.toLong())) {
        block(offset)
        offset += BLOCK
      }
      // Ogg probes the final granule and MP4 may have a trailing moov atom.
      if ((ogg || mp4) && size > offset) {
        disconnect()
        offset = maxOf(offset, tailStart())
        while (offset < size) {
          block(offset)
          offset += BLOCK
        }
      }
      startPrepared = true
    } finally { disconnect() }
  }
  private fun tailStart() = ((size - 1) / BLOCK - (OGG_TAIL_BLOCKS - 1)) * BLOCK
  fun onLocalFile(resolve: () -> File?) { local=resolve }

  private fun open(start: Long) {
    disconnect()
    val c = connect(start)
    connection = c
    val length = when (c.responseCode) {
      200 -> if (start == 0L) c.contentLengthLong else -1L
      206 -> {
        val range = RANGE.matchEntire(c.getHeaderField("Content-Range").orEmpty())?.groupValues
        if (range == null || range[1].toLongOrNull() != start) throw IOException("Mismatched audio range")
        val end = range[2].toLongOrNull() ?: -1L
        val total = range[3].toLongOrNull() ?: -1L
        if (end !in start until total) throw IOException("Invalid audio range")
        total
      }
      else -> throw IOException("Audio response unavailable")
    }
    if (length <= start || (size >= 0 && length != size)) throw IOException("Invalid audio length")
    validate?.invoke(c, length)
    size = length
    cursor = start
    input = c.inputStream
  }

  // The same recording may have several encodings. Only reuse a completed private
  // download when the size and first block agree, keeping the decoder and playhead.
  private fun onDisk(): RandomAccessFile? {
    if (checkedFile) return disk
    val file = local() ?: return null
    checkedFile = true
    val candidate = RandomAccessFile(file, "r")
    try {
      if (candidate.length() != size) return null
      val header = ByteArray(prefix.size)
      candidate.readFully(header)
      if (!prefix.contentEquals(header)) return null
      disk = candidate
      disconnect()
      return candidate
    } finally {
      if (disk == null) candidate.close()
    }
  }

  private fun block(start: Long): ByteArray {
    blocks[start]?.let { return it }
    if (size > 0) {
      try {
        onDisk()?.let { file ->
          val bytes = ByteArray(minOf(BLOCK.toLong(), size - start).toInt())
          file.seek(start)
          file.readFully(bytes)
          return remember(start, bytes)
        }
      } catch (_: IOException) {
        runCatching { disk?.close() }
        disk = null
      }
    }
    // A stale keep-alive or closed partial response can be retried at its exact byte offset.
    for (attempt in 0..1) {
      try {
        if (input == null || cursor != start) open(start)
        val bytes = ByteArray(minOf(BLOCK.toLong(), size - start).toInt())
        var n = 0
        while (n < bytes.size) {
          val got = input!!.read(bytes, n, bytes.size - n)
          if (got <= 0) throw IOException("Truncated audio block")
          n += got
        }
        cursor += n
        return remember(start, bytes)
      } catch (e: IOException) {
        disconnect()
        val openingTimeout = retryOpeningTimeout && e is java.net.SocketTimeoutException
        if (attempt == 1 || (size < 0 && !openingTimeout)) throw e
      }
    }
    throw IOException("Audio unavailable")
  }

  private fun remember(start: Long, bytes: ByteArray): ByteArray {
    blocks[start] = bytes
    if (blocks.size > MAX_BLOCKS) blocks.remove(blocks.keys.first())
    return bytes
  }

  fun readAt(position: Long, dst: ByteArray, offset: Int, count: Int): Int {
    if (count == 0) return 0
    if (position < 0 || position >= size) return -1
    val within = (position % BLOCK).toInt()
    val start = position - within
    // MediaExtractor probes the last Ogg page, then scans backwards for
    // the final granule. Read that small window in one forward range.
    if (ogg && size > MAX_BLOCKS * BLOCK && cursor < size - OGG_TAIL_BLOCKS * BLOCK &&
        start >= size - 2L * BLOCK && start !in blocks) {
      var offset = tailStart()
      while (offset < start) {
        block(offset)
        offset += BLOCK
      }
    }
    val bytes = if (start == 0L) prefix else block(start)
    val n = minOf(count, bytes.size - within)
    bytes.copyInto(dst, offset, within, within + n)
    return n
  }

  private fun disconnect() {
    runCatching { input?.close() }
    connection?.disconnect()
    input = null
    connection = null
  }

  override fun close() { disconnect(); blocks.clear(); disk?.close() }

  companion object {
    // Return the first decoder probe after 16 KiB, keeping the same
    // 384 KiB seek window and the same connection for sequential reads.
    const val BLOCK = 16 * 1024
    const val START_BYTES = 8 * BLOCK
    private const val MAX_BLOCKS = 384 * 1024 / BLOCK
    private const val OGG_TAIL_BLOCKS = 10
    private val RANGE = Regex("bytes ([0-9]+)-([0-9]+)/([0-9]+)")
  }
}

internal class ProgressiveAudio(private val blocks: AudioBlocks, val probe: Boolean = false) : MediaDataSource() {
  val preparedStart get() = blocks.startPrepared
  internal fun retainPrefix() = blocks.keepPrefix()
  internal fun attachLocal(resolve: () -> File?) = blocks.onLocalFile(resolve)
  override fun getSize() = blocks.size
  // Android's extractor can scan past the buffered range for a seek table inside
  // setDataSource. Keep its duration probe but defer the uncached index to
  // an actual seek. Subsequent sample reads see the entire recording.
  fun startView(): StartView? = if (blocks.deferIndex()) StartView() else null
  inner class StartView : MediaDataSource() {
    @Volatile var probing = true
    @Volatile var deferred = false
      private set
    override fun getSize() = blocks.size
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
      if (probing && position in 0 until blocks.size && !blocks.startProbeAllowed(position)) {
        deferred = true
        return -1
      }
      return this@ProgressiveAudio.readAt(position, buffer, offset, size)
    }
    // DecodedSource owns the shared ranges, including across a later seek.
    override fun close() = Unit
  }
  // MediaExtractor translates a thrown read exception to apparent end-of-song.
  // Let the playback engine distinguish that from a genuine EOF and resume on disk.
  @Volatile var failure: IOException? = null
    private set
  @Synchronized override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
    if (failure != null) return -1
    return try {
      blocks.readAt(position, buffer, offset, size)
    } catch (_: IOException) {
      failure = IOException("Audio stream interrupted")
      -1
    }
  }
  @Synchronized override fun close() = blocks.close()

  companion object {
    /** Only validated progressive media URLs. Other providers keep their own stream handling. */
    fun open(stream: Streams.Stream, local: () -> File?): ProgressiveAudio? {
      val url = URL(stream.url)
      if (url.protocol != "https" || !url.host.endsWith(".googlevideo.com", ignoreCase = true)) return null
      return ProgressiveAudio(AudioBlocks(local) { start ->
        (url.openConnection() as HttpURLConnection).apply {
          instanceFollowRedirects = false
          connectTimeout = 3000
          readTimeout = 5000
          for ((name, value) in stream.headers) setRequestProperty(name, value)
          setRequestProperty("Accept-Encoding", "identity")
          setRequestProperty("Range", "bytes=$start-")
        }
      })
    }
  }
}
