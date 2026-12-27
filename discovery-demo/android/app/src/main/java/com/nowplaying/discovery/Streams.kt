package com.nowplaying.discovery

import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Why a source gave no audio file. Only an explicit YouTube age-verification failure is told apart. */
enum class FailReason { AGE_VERIFICATION, OTHER }

sealed class StreamResult {
  data class Ok(val stream: Streams.Stream) : StreamResult()
  data class Failed(val reason: FailReason) : StreamResult()
}

/** What one yt-dlp attempt came to. */
sealed class AttemptOutcome {
  data class Success(val stream: Streams.Stream) : AttemptOutcome()
  object Age : AttemptOutcome()
  object Other : AttemptOutcome()
}

private val AGE_SIGNAL = Regex("confirm your age|inappropriate for some users", RegexOption.IGNORE_CASE)
private val BOT_SIGNAL = Regex("not a bot", RegexOption.IGNORE_CASE)

/** True for YouTube's explicit age-verification failure; the generic "not a bot" challenge is not one. */
fun isAgeRestricted(text: String?): Boolean =
  text != null && AGE_SIGNAL.containsMatchIn(text) && !BOT_SIGNAL.containsMatchIn(text)

/** The last ERROR line yt-dlp printed, or "" when it printed none: warnings and plain text never count. */
fun terminalLine(text: String?): String =
  text.orEmpty().lines().lastOrNull { it.startsWith("ERROR:") }.orEmpty()

internal fun streamIdentity(url: String): String =
  if (HostedYouTube.accepts(url)) "yt:" + url.takeLast(11) else url

private fun youtubeHost(url:String):Boolean {
  val host = runCatching { URI(url).host?.lowercase() }.getOrNull() ?: return false
  return host == "youtu.be" || host == "youtube.com" || host.endsWith(".youtube.com")
}

internal class YouTubeBackoff(private val now:()->Long) {
  private val limit = Regex("not a bot|HTTP (?:Error )?429\\b|too many requests",RegexOption.IGNORE_CASE)
  @Volatile private var until = 0L
  private var save: ((Long) -> Unit)? = null
  // The elapsed clock resets at boot. Restore only the unexpired part of the
  // original five-minute pause, even when the user reopens the application.
  @Synchronized fun restore(remainingMs: Long, persist: (Long) -> Unit) {
    save = persist
    if (remainingMs in 1L..300000L) until = maxOf(until, now() + remainingMs)
  }
  fun active(url:String) = now() < until && youtubeHost(url)
  @Synchronized fun observe(url:String,text:String?) {
    if (youtubeHost(url) && limit.containsMatchIn(terminalLine(text))) pause()
  }
  @Synchronized fun pause() {
    until = maxOf(until,now()+300000)
    save?.invoke(300000)
  }
}
internal val youtubeBackoff = YouTubeBackoff { android.os.SystemClock.elapsedRealtime() }

/** True only when a YouTube link ended with YouTube's own age-verification error. */
fun isYouTubeAgeFailure(url: String, text: String?): Boolean {
  val youtube = youtubeHost(url)
  val line = terminalLine(text)
  return youtube && line.startsWith("ERROR: [youtube") && isAgeRestricted(line)
}

/**
 * The attempts' verdict: a success wins even after an age failure; otherwise the failure is an age
 * failure when any attempt reported one.
 */
fun decide(outcomes: List<AttemptOutcome>): StreamResult {
  outcomes.firstOrNull { it is AttemptOutcome.Success }?.let { return StreamResult.Ok((it as AttemptOutcome.Success).stream) }
  return StreamResult.Failed(if (outcomes.any { it is AttemptOutcome.Age }) FailReason.AGE_VERIFICATION else FailReason.OTHER)
}

/**
 * STREAM-DL-001. Owner: "can we listen to a song while downloading it from source platforms".
 *
 * While a chosen song's file downloads, the engine can play the same song from its source: yt-dlp
 * names the source's own audio file (the Opus stream the download keeps) and [EnginePlayer] opens it
 * over the network through the same decoder, EQ and mixer as a file. The download carries on.
 *
 * Accepts every track link the native downloader accepts; the resolved format still has to be a
 * progressive audio file. A playlist-only (HLS) track cannot enter [DecodedSource] as a URL.
 * yt-dlp is asked with the fast client first, as downloads are ([YtdlpClients]).
 *
 * Mirrored by windows/streams.cjs.
 */
object Streams {
  private const val TAG = "AirwaveStream"
  private val HEADER_NAME = Regex("^[A-Za-z0-9-]{1,40}$")

  /**
   * FAST-PLAY-002. Owner: "I want to be able to play a song instantly when i click on it on all
   * platforms". Naming the source's file costs a yt-dlp run, so the answer is kept ([StreamCache])
   * and asked for before the tap: the page warms the row under the pointer, the first rows of a
   * list and the song queued next, and the tap then finds the answer already waiting.
   *
   * One warm runs at a time with a short queue, because each is a process on a phone; a tap's own
   * resolve never queues behind warms — it calls [resolve] directly and shares the cache.
   */
  private val cache = StreamCache()
  private val downloads = DownloadStreams()
  fun downloading(url: String): (String?) -> Unit = downloads.begin(url) { value ->
    cache.put(url, value, System.currentTimeMillis())
    runs.offer(url, value)
  }

  /**
   * One warm at a time, three waiting, and when they are full the *oldest* waiting one is dropped:
   * the row a listener has just scrolled to matters more than one they scrolled past.
   */
  private val warmers = ThreadPoolExecutor(
    1, 1, 0L, TimeUnit.MILLISECONDS, LinkedBlockingQueue(3),
    { r -> Thread(r, "airwave-warm").apply { isDaemon = true; priority = Thread.MIN_PRIORITY } },
    ThreadPoolExecutor.DiscardOldestPolicy(),
  )

  data class Stream(val url: String, val headers: Map<String, String>)


  fun streamable(raw: String?): Boolean = raw != null && Downloads.urlAllowed(raw)

  /** yt-dlp's options: name the best progressive audio file and print it; download nothing. */
  fun options(clients: String?, cookies: String? = null, js: String? = YtCookies.js, cache: String? = YtCookies.cacheDir): List<Pair<String, String?>> = buildList {
    add("--ignore-config" to null)
    add("--no-colors" to null)
    // YT-SIGNIN-FAST-001: a signed-in run keeps yt-dlp's cache of solved player challenges, so the next song skips
    // solving it again (measured on the PC: 5.2 s -> 4.3 s per song); anonymous runs stay as they were.
    if (cookies != null && cache != null) add("--cache-dir" to cache) else add("--no-cache-dir" to null)
    add("--no-playlist" to null)
    add("--no-warnings" to null)
    add("-f" to "bestaudio[protocol=https]/bestaudio[protocol=http]/best[protocol=https]/best[protocol=http]")
    add("--print" to "%(.{url,http_headers,ext,acodec,vcodec,protocol})j")
    if (clients != null) add("--extractor-args" to clients)
    // YT-COOKIES-001: the listener's YouTube sign-in, for age-restricted songs (a private per-run file).
    if (cookies != null) add("--cookies" to cookies)
    // YT-COOKIES-RUNTIME-001: signed in, the stream links need a JavaScript challenge solved (QuickJS ships with the app).
    if (cookies != null && js != null) add("--js-runtimes" to js)
  }

  /**
   * YT-COOKIES-001: the fast client stays anonymous (no slower for ordinary songs); the sign-in goes with yt-dlp's
   * default clients, which accept cookies. Signed in, an age refusal is final only once the signed-in attempt refused.
   */
  fun cookiesFor(clients: String?, cookies: String?): String? = if (clients == null) cookies else null
  fun ageIsFinal(clients: String?, cookies: String?): Boolean = cookies == null || clients == null

  /** YT-COOKIES-001: a new or removed sign-in changes what an age-restricted link can give; ask again. */
  fun forgetAgeFailures() = cache.forgetAgeFailures()

  /** The printed JSON, checked: a web file, with the headers yt-dlp would send; null otherwise. */
  fun parse(out: String?): Stream? {
    val line = out?.lineSequence()?.map { it.trim() }?.firstOrNull { it.startsWith("{") } ?: return null
    val o = runCatching { JSONObject(line) }.getOrNull() ?: return null
    val protocol = o.optString("protocol")
    if (protocol != "https" && protocol != "http") return null
    if (o.optString("acodec") == "none" || (o.has("acodec") && o.isNull("acodec"))) return null
    val video = o.optString("vcodec")
    if (video.isNotEmpty() && video != "none" && video != "unknown") return null
    val ext = o.optString("ext")
    if (ext.isNotEmpty() && ext !in setOf("mp3", "m4a", "aac", "flac", "opus", "ogg", "oga", "wav", "webm")) return null
    val url = o.optString("url")
    val scheme = runCatching { URI(url).scheme }.getOrNull()
    if (scheme != "https" && scheme != "http") return null
    val headers = mutableMapOf<String, String>()
    o.optJSONObject("http_headers")?.let { h ->
      // YT-COOKIES-001: a signed-in run's cookies never travel with the stream (to the player, the page or a log).
      for (k in h.keys()) { val v = h.opt(k); if (v is String && HEADER_NAME.matches(k) && !k.equals("Cookie", true) && !k.equals("Authorization", true)) headers[k] = v }
    }
    return Stream(url, headers)
  }

  /** Ask yt-dlp for the song's audio file: the fast client first, then yt-dlp's own defaults. */
  /**
   * The source's audio file for this link. Cached, and shared with a warm already running for the
   * same link, so a tap right after a warm waits for that one run rather than starting another.
   */
  fun resolve(url: String): Stream? {
    if (!streamable(url)) return null
    // A verified catalogue preview is the audio itself, not an extractor page. Do not send it
    // through yt-dlp (or wait for a full-song download) before opening the native decoder.
    if (Downloads.previewAllowed(url)) return Stream(url, emptyMap())
    cache.get(url, System.currentTimeMillis())?.let { return it }
    return runs.get(url)
  }

  // Separate bounded workers allow a verified before_dl offer to wake even
  // the first caller while the fallback finishes. No backlog of stale skips.
  private val lookups = ThreadPoolExecutor(
    0, 3, 30L, TimeUnit.SECONDS, java.util.concurrent.SynchronousQueue(),
    { r -> Thread(r, "airwave-stream-lookup").apply { isDaemon = true } },
    ThreadPoolExecutor.CallerRunsPolicy(),
  )
  private val runs = StreamRuns(lookups) { url -> resolveNow(url) }

  /**
   * Like [resolve], but says why when there is no file. A recent age-verification failure is
   * answered from the cache without starting another yt-dlp run.
   */
  fun resolveResult(url: String): StreamResult {
    if (!streamable(url)) return StreamResult.Failed(FailReason.OTHER)
    if (cache.failureReason(url, System.currentTimeMillis()) == FailReason.AGE_VERIFICATION) {
      return StreamResult.Failed(FailReason.AGE_VERIFICATION)
    }
    resolve(url)?.let { return StreamResult.Ok(it) }
    return StreamResult.Failed(cache.failureReason(url, System.currentTimeMillis()) ?: FailReason.OTHER)
  }

  // Keep personal and cached sources first. A guest can reuse the responsive
  // public server for an exact match without a second provider lookup.
  internal fun warmCatalog(url: String) {
    warmers.execute { if (preferCatalog(url)) HostedYouTube.prepare(url) }
  }

  internal fun preferCatalog(url: String): Boolean {
    if (!HostedYouTube.recent(url) || downloads.active(url) || runs.active(url)) return false
    val at = System.currentTimeMillis()
    return cache.get(url, at) == null && cache.failureReason(url, at) != FailReason.AGE_VERIFICATION &&
      !AgeGated.has(url) && !YtCookies.status().saved
  }

  private fun resolveNow(url: String): Stream? {
    cache.get(url, System.currentTimeMillis())?.let { return it }
    // A recent age-verification failure is answered without starting another yt-dlp run.
    if (cache.failureReason(url, System.currentTimeMillis()) == FailReason.AGE_VERIFICATION) return null
    downloads.await(url, 80)?.let { return it }
    if (youtubeBackoff.active(url)) return null
    val signIn = YtCookies.openFor(url)
    val cookies = signIn?.path
    // YT-SIGNIN-FAST-001: a video known to be age-gated goes straight to the signed-in attempt.
    val clients = YtdlpClients.attempts(url, gatedAndSignedIn = cookies != null && AgeGated.has(url))
    // YT-SIGNIN-STREAM-001: signed in, the fast way and the signed-in way start together; the first file wins.
    val race = cookies != null && clients.size > 1
    val began = System.nanoTime()
    val run = "s${runSeq.incrementAndGet()}"
    val stopped = java.util.Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
    val alreadyRefused = AtomicBoolean(false)
    val signInOpen = AtomicBoolean(signIn != null)
    fun closeSignIn(keep: Boolean) { if (signInOpen.compareAndSet(true, false)) YtCookies.close(signIn, keep) }

    // The public helper is only used on the sequential, signed-out path.
    // Once its deadline expires hand off to playback fallback immediately.
    var helperExpired = false
    fun attempt(client: String?): AttemptOutcome {
      val name = client ?: "defaults"
      val id = "$run-$name"
      val signedIn = cookiesFor(client, cookies) != null
      var ok = false
      try {
        // Re-consulted before every attempt: an age failure another resolver stores meanwhile stops this one.
        if (cache.failureReason(url, System.currentTimeMillis()) == FailReason.AGE_VERIFICATION) { alreadyRefused.set(true); return AttemptOutcome.Age }
        if (id in stopped || youtubeBackoff.active(url)) return AttemptOutcome.Other
        val t0 = System.nanoTime()
        var age = false
        val found = runCatching {
          if (client == YtdlpClients.FAST && cookies == null) {
            val answer = ExtractorAccess.run { PublicStreams.lookup(url) }
            if (answer != null) {
              Log.i(TAG, "public helper answered in " + (System.nanoTime() - t0) / 1_000_000 + " ms")
              when (answer) {
                "timeout" -> helperExpired = true
                "limited" -> youtubeBackoff.pause()
                "age" -> { age = true; AgeGated.add(url) }
                else -> return@runCatching parse(answer)
              }
              return@runCatching null
            }
          }
          val r = YoutubeDLRequest(url)
          for ((k, v) in options(client, cookiesFor(client, cookies))) if (v == null) r.addOption(k) else r.addOption(k, v)
          parse(ExtractorAccess.run { YoutubeDL.getInstance().execute(r, id) }.out)
        }.onFailure {
          if (id in stopped) return@onFailure
          youtubeBackoff.observe(url,it.message)
          age = isYouTubeAgeFailure(url, it.message)
          if (age) AgeGated.add(url)
          Log.w(TAG, "no stream ($name): ${it.message?.take(200)}")
        }.getOrNull()
        val ms = (System.nanoTime() - t0) / 1_000_000
        if (id in stopped) Log.i(TAG, "resolve stopped after $ms ms ($name): the other way answered first")
        else Log.i(TAG, "resolve ${if (found != null) "ok" else "failed"} in $ms ms ($name)${if (signedIn) " signed in" else ""}")
        ok = found != null
        return when {
          found != null -> AttemptOutcome.Success(found)
          // A terminal age refusal belongs to this URL: another client is not a fallback recording. Signed in, the
          // anonymous client's refusal is not terminal; only the signed-in run's is.
          age && ageIsFinal(client, cookies) -> AttemptOutcome.Age
          else -> AttemptOutcome.Other
        }
      } finally {
        // The signed-in way owns the sign-in's file: it is put away when that run ends, however it ends.
        if (client == null) {
          if (signedIn) { if (ok) solverWarm.set(WARM) else solverWarm.compareAndSet(WARMING, COLD) }
          closeSignIn(keep = ok)
        }
      }
    }

    val outcomes = if (race) {
      val lanes = clients.map { c -> AttemptRace.Lane(c ?: "defaults", final = ageIsFinal(c, cookies)) { attempt(c) } }
      AttemptRace.run(
        lanes, racers,
        stop = { lane -> val id = "$run-${lane.name}"; stopped += id; runCatching { YoutubeDL.getInstance().destroyProcessById(id) } },
        // Once per start of the app the signed-in run is left to finish, so yt-dlp keeps the solved player and the
        // next restricted song starts from it (measured on the phone: about 9 s to solve a new player from nothing).
        letFinish = { lane -> lane.final && solverWarm.compareAndSet(COLD, WARMING) },
      ).also { Log.i(TAG, "race of ${lanes.size} answered in ${(System.nanoTime() - began) / 1_000_000} ms") }
    } else {
      try {
        val got = mutableListOf<AttemptOutcome>()
        for (c in clients) {
          val o = attempt(c)
          got += o
          if (helperExpired || o !is AttemptOutcome.Other) break
        }
        got
      } finally { closeSignIn(keep = false) }
    }
    // A concurrently completed download is already the playable answer.
    cache.get(url, System.currentTimeMillis())?.let { return it }
    // The refusal was already on record: it is not recorded a second time.
    if (alreadyRefused.get() && outcomes.none { it is AttemptOutcome.Success }) return null
    return when (val result = decide(outcomes)) {
      is StreamResult.Ok -> {
        cache.put(url, result.stream, System.currentTimeMillis())
        result.stream
      }
      is StreamResult.Failed -> {
        cache.putFailure(url, System.currentTimeMillis(), result.reason)
        null
      }
    }
  }

  private val runSeq = AtomicInteger(0)
  private const val COLD = 0
  private const val WARMING = 1
  private const val WARM = 2
  /** Whether a signed-in run has finished since the app started (yt-dlp then holds the solved player on disk). */
  private val solverWarm = AtomicInteger(COLD)
  private val racers = java.util.concurrent.Executors.newCachedThreadPool { r -> Thread(r, "airwave-resolve").apply { isDaemon = true } }

  /**
   * Name this song's file now, so a tap does not wait for it. Does nothing when the answer is
   * already held or a run is in flight, and drops the request when the short warm queue is full:
   * warming must never hold up the song the listener actually chose.
   */
  fun warm(url: String?) {
    val link = url ?: return
    // A transfer is already looking up this link. Its before_dl callback
    // warms the stream cache without another extractor process.
    if (!streamable(link) || downloads.active(link)) return
    val at = System.currentTimeMillis()
    if (youtubeBackoff.active(link) || HostedYouTube.recent(link)) {
      if (HostedYouTube.accepts(link) && cache.get(link, at) == null &&
          cache.failureReason(link, at) != FailReason.AGE_VERIFICATION) {
        warmers.execute {
          if (!downloads.active(link) && cache.failureReason(link, System.currentTimeMillis()) != FailReason.AGE_VERIFICATION) {
            if (youtubeBackoff.active(link) || preferCatalog(link)) HostedYouTube.prepare(link)
            else resolve(link)
          }
        }
      }
      return
    }
    if (!cache.tryClaim(link, at)) return
    runCatching {
      warmers.execute {
        // The claim was taken before queueing, so this is the run it stands for; a tap meanwhile
        // joins it through StreamRuns rather than starting its own.
        if (downloads.active(link)) return@execute
        Log.i(TAG, "warming ahead of a tap")
        if (resolve(link) == null && youtubeBackoff.active(link) &&
            cache.failureReason(link, System.currentTimeMillis()) != FailReason.AGE_VERIFICATION)
          HostedYouTube.prepare(link)
      }
    }
  }
}


// ONE-RESOLVE-001: only join a download that is actually running. A failed,
// segmented, or slow answer leaves the normal client and failure policy intact.
internal class DownloadStreams {
  private val offers = ConcurrentHashMap<String, java.util.concurrent.CompletableFuture<Streams.Stream?>>()

  fun begin(url: String, publish: (Streams.Stream) -> Unit = {}): (String?) -> Unit {
    val answer = java.util.concurrent.CompletableFuture<Streams.Stream?>()
    if (offers.putIfAbsent(streamIdentity(url), answer) != null) return {}
    return { raw ->
      if (raw == null) {
        offers.remove(streamIdentity(url), answer)
        answer.complete(null)
      } else {
        val checked = Streams.parse(raw)
        if (answer.complete(checked) && checked != null) publish(checked)
      }
    }
  }

  fun active(url: String): Boolean = offers[streamIdentity(url)]?.isDone == false

  fun await(url: String, timeoutMs: Long): Streams.Stream? {
    val offer = offers[streamIdentity(url)] ?: return null
    return runCatching { offer.get(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS) }.getOrNull()
  }
}
