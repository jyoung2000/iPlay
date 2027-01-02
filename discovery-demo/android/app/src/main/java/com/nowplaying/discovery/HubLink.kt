package com.nowplaying.discovery

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.util.Base64
import com.nowplaying.discovery.engine.AudioBlocks
import com.nowplaying.discovery.engine.DecodedSource
import com.nowplaying.discovery.engine.ProgressiveAudio
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection

internal val hubPublicPage = Regex("""https://(?:(?:music\.|www\.)?youtube\.com/watch\?v=[A-Za-z0-9_-]{11}|(?:www\.)?soundcloud\.com/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+)""")

internal fun recentSourceSnapshot(savedAt: Long, now: Long): Boolean =
  savedAt > 0 && now >= savedAt && now - savedAt < 5 * 60_000L

/** Only public, server-confirmed track pages, never tokens or filesystem paths.
 * Keep these in memory for Android Auto when the UI WebView isn't running. */
internal class HubSources {
  private class Snapshot(val links: Map<String,String>) { val urls = links.values.toHashSet() }
  @Volatile private var snapshot = Snapshot(emptyMap())
  private var requested = 0L
  private var applied = 0L
  @Volatile var window: LinkedWindow? = null
    private set
  @Synchronized fun begin(): Long = ++requested
  fun get(key: String): String? = snapshot.links[key]
  fun holds(url: String): Boolean = url in snapshot.urls
  fun encode(): String = JSONArray().apply { snapshot.links.forEach { (key,url) -> put(JSONArray().put(key).put(url)) } }.toString()
  @Synchronized fun restore(raw: String?) {
    if (requested != 0L || raw == null || raw.length > 32 * 1024 * 1024) return
    runCatching { receive(JSONObject().put("cachedSources",JSONArray(raw))) }
  }
  @Synchronized fun clear() { applied = ++requested; snapshot = Snapshot(emptyMap()); window = null }
  // Service and foreground sync can overlap. An older reply may still be
  // useful for its own acknowledgement, but cannot roll back the audio map.
  @Synchronized fun receive(reply: JSONObject, request: Long = begin()): Boolean {
    fun stale(): Boolean {
      // The page must not re-introduce a withdrawn alias or stale order.
      reply.remove("cachedSources")
      reply.remove("sourceVersion")
      reply.remove("preloadWindow")
      return false
    }
    if (request <= applied) return stale()
    if (reply.has("preloadWindow")) {
      val candidate = LinkedWindow.read(reply.optJSONObject("preloadWindow"))
      val prior = window
      if (candidate != null && prior != null &&
          (candidate.queueRev < prior.queueRev || candidate.orderVersion < prior.orderVersion)) return stale()
      window = candidate
      applied = request
    }
    val rows = reply.optJSONArray("cachedSources") ?: return false
    snapshot = Snapshot(buildMap {
      for (i in 0 until minOf(rows.length(), 10_000)) {
        val row = rows.optJSONArray(i) ?: continue
        val key = row.opt(0) as? String ?: continue
        val url = row.opt(1) as? String ?: continue
        if (key.length in 1..512 && url.length <= 500 && hubPublicPage.matches(url)) put(key,url)
      }
    })
    applied = request
    return true
  }
}

/** Process-local diagnostics. Numeric totals only, no track ids, credentials or URLs. */
internal class HubTransfers {
  private var streams = 0
  private var failures = 0
  private var copies = 0
  private var avoided = 0

  @Synchronized fun streamed() { streams++ }
  @Synchronized fun failed() { failures++ }
  @Synchronized fun copied() { copies++ }
  @Synchronized fun avoided() { avoided++ }
  @Synchronized fun snapshot(): JSONArray? =
    if (streams == 0 && failures == 0 && copies == 0 && avoided == 0) null
    else JSONArray().put(streams).put(failures).put(copies).put(avoided)
}

/** Guarded by sourceLock. Only disconnected startup ranges live here, at most
 * 288 KiB per song for the paused selection and 50 distinct upcoming songs.
 * A decoder owns its reader. Only tested starts are reusable and advertised. */
internal class HubPrefixes {
  private class Warm(val link:HubLink.Session,val created:Long,val blocks:AudioBlocks,val playable:Boolean)
  private val entries = LinkedHashMap<String,Warm>()
  fun contains(source:String, link:HubLink.Session, now:Long):Boolean {
    val entry = entries[source] ?: return false
    return link.preload && entry.link.client == link.client && entry.link.library == link.library &&
      now - entry.created in 0L until 600_000L
  }
  fun put(source:String, link:HubLink.Session, now:Long, blocks:AudioBlocks, playable:Boolean = false) {
    entries.remove(source)?.blocks?.close()
    if (entries.size >= NEXT_TRACKS + 1) entries.remove(entries.keys.first())?.blocks?.close()
    entries[source] = Warm(link,now,blocks,playable && blocks.startPrepared)
  }
  fun take(source:String, link:HubLink.Session, now:Long):AudioBlocks? {
    if (!contains(source,link,now)) return null
    val entry = entries.getValue(source)
    return if (entry.playable) entry.blocks.reader() else entries.remove(source)?.blocks
  }
  fun hasStart(source: String) = entries[source]?.playable == true
  // A busy codec may time out during a probe. Retry with the same disconnected
  // bytes, leaving a foreground tap free to take its own reader meanwhile.
  fun retryProbe(source: String, link: HubLink.Session, now: Long): AudioBlocks? {
    if (!contains(source,link,now)) return null
    val warm = entries.getValue(source)
    return if (!warm.playable && warm.blocks.startPrepared) warm.blocks.reader() else null
  }
  fun prepared(link: HubLink.Session, now: Long): Set<String> =
    entries.keys.filterTo(mutableSetOf()) { contains(it, link, now) && entries[it]?.playable == true }
  fun retain(held:(String)->Boolean) {
    for (source in entries.keys.filterNot(held)) entries.remove(source)?.blocks?.close()
  }
  fun clear() = retain { false }
}

/** The account credential stays in Android private storage. Only the separate, revocable
 * browser code is ever returned to the settings view. */
internal object HubLink {
  // Both WebViews can sync. Never accumulate stale manifests behind an upload.
  private val queueCopyActive = AtomicBoolean(false)
  // A playhead poll can see a queue reset before the library catches up.
  // Keep the watermark local to this pairing, never to a shared account ID.
  private data class Reset(val library:String,val client:String,val revision:Long)
  @Volatile private var reset:Reset?=null
  internal fun knownReset(link:Session):Long =
    reset?.takeIf { it.library==link.library && it.client==link.client }?.revision ?: 0L
  internal fun acknowledgeReset(library:String,client:String,revision:Long) {
    if (library.isBlank() || client.isBlank() || revision<=0) return
    synchronized(sourceLock) {
      val prior=reset
      if (prior==null || prior.library!=library || prior.client!=client || prior.revision<revision)
        reset=Reset(library,client,revision)
    }
  }
  @Volatile var transfers = HubTransfers()
    private set
  private val sources = HubSources()
  fun cachedSource(key: String) = sources.get(key)
  internal fun preloadWindow(): LinkedWindow? = sources.window
  fun held(url: String) = sources.holds(url)
  fun canStreamInstead(url:String) = held(url) && android.os.SystemClock.elapsedRealtime()>=unavailableUntil
  @Volatile private var initialized = false
  private val sourceLock = Any()
  private val prefixes = HubPrefixes()
  fun discardWarm() = synchronized(sourceLock) { prefixes.clear() }
  internal fun preparedSources(context: Context): Set<String> {
    val link = session(context) ?: return emptySet()
    return synchronized(sourceLock) { prefixes.prepared(link, android.os.SystemClock.elapsedRealtime()) }
  }
  private const val savedSources = "held_sources"
  private const val confirmedAt = "held_sources_time"
  @Volatile private var unavailableUntil = 0L
  private fun dropSources() = synchronized(sourceLock) {
    initialized = true
    transfers = HubTransfers()
    sources.clear()
    discardWarm()
    controls=null
    unavailableUntil = 0L
  }
  /** Called on a background worker. A cold car doesn't need to await a network sync. */
  fun restore(context: Context) {
    if (initialized) return
    val p = prefs(context)
    synchronized(sourceLock) {
      if (!initialized && p.contains("secret") && p.getBoolean("preload",false) && p.getBoolean("automatic",true)) {
        if (recentSourceSnapshot(p.getLong(confirmedAt,0),System.currentTimeMillis())) {
          sources.restore(p.getString(savedSources,null))
        }
      }
      initialized = true
    }
  }
  private const val MAX_AUDIO = 96L * 1024 * 1024
  private val formats = setOf("m4a","mp3","webm","flac","opus","ogg","wav","aac")
  private fun prefs(context: Context) = context.getSharedPreferences("jplay-hub", Context.MODE_PRIVATE)
  private fun key() = Base64.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) },
    Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
  fun folders(context: Context) = prefs(context).getBoolean("folders", false)
  internal fun libraryScope(context: Context): String {
    val p = prefs(context)
    return if (p.getBoolean("passwordSession",false)) p.getString("library","").orEmpty() else ""
  }

  private fun resetProfile() = ServiceApi.onMain {
    MediaHub.retireIdleQueue()
    com.nowplaying.discovery.engine.EngineHub.fromPage("""{"op":"clear-playback"}""")
    ServiceApi.profileChanged?.invoke()
  }

  private fun info(p: SharedPreferences) = JSONObject()
    .put("connected",p.contains("secret")).put("library",p.getString("library",""))
    .put("url",p.getString("url","")).put("preload",p.getBoolean("preload",false))
    .put("folders",p.getBoolean("folders",false))
    .put("automatic",p.getBoolean("automatic",true))
    .put("session",p.getString("session",null))

  internal data class Session(val library:String, val client:String, val id:String, val preload:Boolean)
  @Volatile private var controls:JSONObject?=null
  internal fun phoneControls()=controls
  internal fun automatic(context:Context):Boolean {
    val p=prefs(context)
    return p.contains("secret") && p.getBoolean("automatic",true)
  }
  internal fun session(context:Context):Session? {
    val p = prefs(context)
    if (!p.contains("secret") || !p.getBoolean("automatic",true)) return null
    val library=p.getString("library",null) ?: return null
    val client=p.getString("client",null) ?: return null
    val session=p.getString("session",null) ?: return null
    return Session(library,client,session,p.getBoolean("preload",false))
  }
  internal fun exchange(context:Context, current:Session, action:String, payload:JSONObject):JSONObject {
    val p=prefs(context)
    val link=p.all
    check(link["library"]==current.library && link["client"]==current.client && link["automatic"]!=false)
    if (action=="preload") check(link["preload"]==true)
    val c=connect(link["url"] as String,"/hub/$action",link["secret"] as String)
    c.connectTimeout=1800
    c.readTimeout=if (action=="playhead" && payload.has("watchQueue")) 15000 else 4000
    val reply=post(c,payload)
    check(p.getString("secret",null)==link["secret"] && p.getBoolean("automatic",true))
    return reply
  }
  internal fun acceptSession(context:Context, current:Session, session:String) {
    val p=prefs(context)
    if (session!=current.id && current==this.session(context) && HubPoint.idPattern.matches(session)) {
      p.edit().putString("session",session).apply()
    }
  }

  internal fun origin(raw: String): String {
    val uri = URI(raw)
    require(uri.scheme == "https" && uri.host != null && uri.userInfo == null &&
      uri.path in listOf("", "/") && uri.query == null && uri.fragment == null) {
      "Enter the HTTPS address of your jPlay server."
    }
    return raw.trimEnd('/')
  }

  private fun connect(base: String, path: String, token: String?,
                      openConnection: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection }): HttpsURLConnection {
    val c = openConnection(URL(origin(base) + path))
    c.instanceFollowRedirects = false
    c.connectTimeout = 8000
    c.readTimeout = 25000
    c.useCaches = false
    c.setRequestProperty("X-jPlay", "1")
    if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
    return c
  }

  private fun open(p: SharedPreferences, path: String): HttpsURLConnection {
    // Read the address and its credential together, even if the user re-pairs mid-request.
    val state = p.all
    return connect(state["url"] as String, path, state["secret"] as String)
  }

  private fun post(c: HttpsURLConnection, body: JSONObject, unlink: Boolean = false, revoked: (() -> Unit)? = null): JSONObject {
    try {
      c.requestMethod = "POST"
      c.doOutput = true
      c.setRequestProperty("Content-Type","application/json")
      val bytes = body.toString().toByteArray()
      c.setFixedLengthStreamingMode(bytes.size)
      c.outputStream.use { it.write(bytes) }
      if (c.responseCode == 401) {
        if (unlink) return JSONObject()
        revoked?.invoke()
      }
      if (c.responseCode == 507) error("Saved music limit reached. Increase it in Settings to save more songs.")
      check(c.responseCode == 200) {
        if (c.responseCode == 401) "Invalid or expired pairing. Disconnect and pair again." else "Music server returned HTTP " + c.responseCode
      }
      val text = StringBuilder()
      c.inputStream.bufferedReader().use { reader ->
        val chunk = CharArray(8192)
        while (true) {
          val count = reader.read(chunk)
          if (count < 0) break
          require(text.length + count <= 32 * 1024 * 1024)
          text.append(chunk,0,count)
        }
      }
      return JSONObject(text.toString())
    } finally { c.disconnect() }
  }

  internal fun youtubeLaunch(base: String, address: String, provider: String = "youtube"): String {
    require(provider == "youtube" || provider == "spotify")
    val prefix = origin(base) + "/hub/$provider/launch?ticket="
    require(address.startsWith(prefix) && Regex("[A-Za-z0-9_-]{43}").matches(address.removePrefix(prefix))) {
      "Invalid music sign-in link."
    }
    return address
  }

  /** Give typed searches a shorter wait than a sync transfer. Keep the pairing attached to
   * the request, including while deciding whether the existing hosted fallback is allowed. */
  internal fun pairedCatalog(
    data: JSONObject, base: String, secret: String, stillPaired: () -> Boolean,
    openConnection: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection },
  ): JSONObject {
    val connection = connect(base, "/hub/youtube-public", secret, openConnection)
    if (!data.optBoolean("background")) {
      connection.connectTimeout = 2500
      connection.readTimeout = 12000
    }
    val result = post(connection, data)
    check(stillPaired()) { "Music server link changed" }
    return result
  }

  fun handle(context: Context, req: JSONObject): JSONObject {
    val p = prefs(context)
    val data = req.optJSONObject("payload") ?: JSONObject()
    val action = req.optString("action")
    if (action == "info") return info(p).apply {
      // A metered or unvalidated route must never get an early download lane.
      val mbps = runCatching {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        val caps = manager?.getNetworkCapabilities(manager.activeNetwork)
        if (caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) &&
          caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) caps.linkDownstreamBandwidthKbps / 1000 else 0
      }.getOrDefault(0)
      if (mbps in 1..1_000_000) put("linkMbps", mbps)
    }
    if (action == "youtube-public") {
      val link = p.all
      val secret = link["secret"] as? String
      val response = if (secret == null) HostedYouTube.search(data) else {
        val base = link["url"] as String
        val own = pairedCatalog(data, base, secret, { p.getString("secret", null) == secret })
        if (own.optString("status") == "disabled" && base != "https://jplay.jymedia.cc") HostedYouTube.search(data) else own
      }
      check(p.getString("secret",null) == secret) { "Music server link changed" }
      // A foreground public search has a likely first selection. Resolve only
      // its metadata on the existing rate-limited warmer, never download audio.
      if (secret == null && !data.optBoolean("background",false)) {
        val id = response.optJSONArray("items")?.optJSONObject(0)?.optString("id")
        if (!id.isNullOrBlank()) {
          val url = "https://music.youtube.com/watch?v=$id"
          if (HostedYouTube.recent(url)) Streams.warmCatalog(url)
        }
      }
      return response
    }
    if (action == "connect" || action == "native-login") {
      require(!p.contains("secret")) { "Disconnect your current server first." }
      val base = origin(data.getString("url"))
      val sync = key()
      val login = action == "native-login"
      val reply = if (login) post(connect(base,"/hub/native-login",null),
        JSONObject().put("name",data.getString("name")).put("password",data.getString("password"))
          .put("platform","android").put("syncKey",sync))
      else post(connect(base,"/hub/pair",null),JSONObject().put("code",data.getString("code")).put("syncKey",sync))
      val secret = reply.getString("secret")
      require(secret.matches(Regex("[A-Za-z0-9_-]{43}")))
      check(p.edit().clear().putString("url",base).putString("secret",secret)
        .putString("library",reply.getString("library")).putString("sync",sync)
        .putBoolean("passwordSession",login).putBoolean("preload",true).commit())
      dropSources()
      if (login) resetProfile()
      return info(p)
    }
    require(p.contains("secret")) { "Connect your music server first." }
    when (action) {
      "session-control" -> synchronized(sourceLock) {
        check(p.getString("library",null)==data.getString("library")) { "Music server link changed" }
        if (data.optBoolean("bootstrap")) restore(context)
        val session=data.optString("session",p.getString("session",null) ?: key())
        require(HubPoint.idPattern.matches(session))
        val edit=p.edit()
        if (!p.contains("client")) edit.putString("client",key())
        if (data.optBoolean("bootstrap") && p.contains("automatic")) {
          if (!data.getBoolean("automatic")) edit.putBoolean("automatic",false)
        } else edit.putBoolean("automatic",data.getBoolean("automatic"))
        if (!data.optBoolean("bootstrap") || !p.contains("session")) edit.putString("session",session)
        edit.apply()
        val automatic=p.getBoolean("automatic",true)
        if (!automatic) { dropSources(); p.edit().remove(savedSources).apply() }
        else if (data.has("order")) controls=JSONObject()
          .put("order",JSONArray(HubPoint.keys(data.optJSONArray("order"))))
          .put("heard",JSONArray(HubPoint.keys(data.optJSONArray("heard"))))
          .put("session",session).put("shuffle",data.optBoolean("shuffle")).put("repeat",data.optString("repeat"))
        return JSONObject().put("session",p.getString("session",session)).put("automatic",automatic)
          .apply { if (data.optBoolean("bootstrap") && p.getBoolean("preload",false)) put("cachedSources",JSONArray(sources.encode())) }
      }
      "youtube","spotify" -> {
        val link = p.all
        val operation = data.getString("action")
        if (action == "spotify") require(operation in setOf("status","connect","disconnect","library","save","now","stop"))
        else require(operation in setOf("status", "connect", "disconnect", "library", "playlist", "likes", "items",
          "watch-start", "watch-adopt", "watch-status", "watch-now", "watch-stop"))
        require(link["library"] == data.getString("library") && link["secret"] != null)
        val base = link["url"] as String
        val reply = post(connect(base,"/hub/$action",link["secret"] as String), data)
        check(p.getString("secret",null) == link["secret"]) { "Music server link changed" }
        if (operation == "connect") {
          // Google's account chooser belongs in the system browser. The
          // one-time launch ticket never travels through the WebView.
          val address = youtubeLaunch(base, reply.getString("url"),action)
          reply.remove("url")
          context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(address))
            .addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        return reply
      }
      "playhead","queue-work","playlist-link" -> {
        val link=p.all
        require(link["library"]==data.optString("library"))
        if (action=="playhead") require(link["automatic"]!=false)
        if (action=="queue-work" && data.optBoolean("automatic") && data.optBoolean("preload")) {
          check(link["automatic"]!=false && link["preload"]==true)
        }
        val reply=post(connect(link["url"] as String,"/hub/$action",link["secret"] as String),data)
        check(p.getString("secret",null)==link["secret"]) { "Music server link changed" }
        if (action=="playlist-link") reply.put("origin",origin(link["url"] as String))
        return reply
      }
      "show" -> return JSONObject().put("code",p.getString("sync",""))
      "queue-audio" -> return supplyQueue(context.applicationContext,data)
      "copy-saved" -> return copySaved(data, { p.all }, localAudio(context))
      "saved-matches" -> return copySaved(data, { p.all }, { null }, matchesOnly = true)
      "config" -> {
        val edit = p.edit()
        for (flag in listOf("folders","preload")) if (data.has(flag)) edit.putBoolean(flag,data.getBoolean(flag))
        if (data.has("preload") && !data.getBoolean("preload")) edit.remove(savedSources)
        check(edit.commit())
        if (!p.getBoolean("preload",false)) dropSources()
      }
      "refresh-code","signout-all" -> {
        val current = p.getString("secret",null) ?: error("Not connected")
        val response = post(open(p,"/hub/$action"),JSONObject())
        check(current == p.getString("secret",null)) { "Music server link changed" }
        if (response.optBoolean("ok")) {
          if (action == "refresh-code") {
            val code = response.getString("code")
            check(code.matches(Regex("[A-Za-z0-9_-]{43}")))
            check(p.edit().putString("sync",code).commit())
          } else {
            val scoped = p.getBoolean("passwordSession",false)
            check(p.edit().clear().commit())
            dropSources()
            if (scoped) resetProfile()
          }
        }
        return response
      }
      "rotate" -> {
        val sync = key()
        post(open(p,"/hub/rotate"),JSONObject().put("syncKey",sync))
        check(p.edit().putString("sync",sync).commit())
      }
      "unlink" -> {
        val scoped = p.getBoolean("passwordSession",false)
        post(open(p,"/hub/unlink"),JSONObject(),true)
        check(p.edit().clear().commit())
        dropSources()
        if (scoped) resetProfile()
      }
      "forget" -> {
        val scoped = p.getBoolean("passwordSession",false)
        check(p.edit().clear().commit()); dropSources()
        if (scoped) resetProfile()
      }
      "sync" -> {
        val link = p.all
        check(link["library"] == data.optString("library")) { "Music server link changed" }
        val request = sources.begin()
        val reply = post(connect(link["url"] as String,"/hub/sync",link["secret"] as String),data) {
          // A revoked credential must not keep a stale account open. Never
          // clear a new login because an earlier request finished late.
          val removed = synchronized(sourceLock) {
            if (p.getString("secret",null) != link["secret"]) false else {
              check(p.edit().clear().commit())
              dropSources()
              true
            }
          }
          if (removed && link["passwordSession"] == true) resetProfile()
        }
        synchronized(sourceLock) {
          check(p.getString("secret",null) == link["secret"]) { "Music server link changed" }
          if ((reply.optJSONArray("conflicts")?.length() ?: 0) == 0) {
            acknowledgeReset(link["library"] as String,link["client"] as? String ?: "",reply.optLong("queueResetRev"))
          }
          if (p.getBoolean("preload",false) && p.getBoolean("automatic",true)) {
            unavailableUntil = 0L
            if (sources.receive(reply,request)) {
              initialized = true
              prefixes.retain(::held)
              val next=sources.encode()
              val now=System.currentTimeMillis()
              if (next!=p.getString(savedSources,null) || !recentSourceSnapshot(p.getLong(confirmedAt,0),now)) {
                p.edit().putString(savedSources,next).putLong(confirmedAt,now).apply()
              }
            }
          } else { dropSources(); reply.remove("cachedSources"); reply.remove("sourceVersion"); reply.remove("preloadWindow") }
        }
        return reply
      }
      "discovery" -> return discover(data,{p.all})
      "preload","revoke","sessions","work","presence","profile","password","youtube-accounts" -> return post(open(p,"/hub/$action"),data)
      else -> error("Unknown music server action")
    }
    return info(p)
  }

  /** Pin each catalog job to the selected library, including polls after a reconnect.
   * Cleanup contains only the job id and is safe even after the user turns discovery off. */
  internal fun discover(
    data: JSONObject,
    settings: () -> Map<String,*>,
    openConnection: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection },
  ): JSONObject {
    val initial = settings()
    val library = data.getString("library")
    val body = data.getJSONObject("request")
    val action = body.getString("action")
    require(action in setOf("start","status","stop","finish"))
    val cleanup = action == "stop" || action == "finish"
    val base = initial["url"] as? String
    val secret = initial["secret"] as? String
    fun allowed(snapshot: Map<String,*>) = library.isNotBlank() && snapshot["library"] == library &&
      snapshot["url"] == base && snapshot["secret"] == secret &&
      (cleanup || (snapshot["preload"] == true && snapshot["automatic"] != false))
    fun unavailable() = JSONObject().put("response",JSONObject().put("missing",true))
    if (base == null || secret == null || !allowed(initial)) return unavailable()
    val request = if (cleanup) JSONObject().put("action",action).put("id",body.getString("id")) else body
    val connection = connect(base,"/hub/discovery",secret,openConnection).apply {
      connectTimeout = 3500
      readTimeout = 9000
    }
    val result = post(connection,request)
    if (!allowed(settings())) return unavailable()
    // The worker's optional error belongs to the job, not to the native transport.
    return JSONObject().put("response",result)
  }

  private fun query(url: String) = "?u=" + URLEncoder.encode(url,"UTF-8")

  /** Test the retained bytes on a disconnected reader before telling the
   * phone that this recording can start. Never probe a live network stream. */
  internal fun verifyStart(context: Context, source: String, blocks: AudioBlocks): Boolean {
    if (!blocks.startPrepared) return false
    return runCatching {
      val data = ProgressiveAudio(blocks.reader(offline = true), probe = true)
      DecodedSource(context, Uri.parse(source), data = data).use { it.awaitStart(1500) }
    }.getOrDefault(false)
  }

  internal fun warm(context:Context,source:String, idle:Boolean = false) {
    val link=session(context) ?: return
    if (!link.preload || !held(source) || android.os.SystemClock.elapsedRealtime()<unavailableUntil) return
    val metered = runCatching {
      context.getSystemService(android.net.ConnectivityManager::class.java).isActiveNetworkMetered
    }.getOrDefault(true)
    if (idle && metered) return
    val retry = synchronized(sourceLock) {
      val now = android.os.SystemClock.elapsedRealtime()
      if (prefixes.contains(source,link,now) && (metered || prefixes.hasStart(source))) return
      prefixes.retryProbe(source,link,now)
    }
    val p=prefs(context)
    val blocks=retry ?: streamBlocks(source,{null},{p.all},prefixOnly=true,prepareStart=!metered) ?: return
    if (retry == null) {
      if (metered) blocks.keepPrefix() else blocks.prepareStart()
    }
    val playable = !metered && verifyStart(context,source,blocks)
    synchronized(sourceLock) {
      val now = android.os.SystemClock.elapsedRealtime()
      if (link!=session(context) || !held(source) || (prefixes.contains(source,link,now) &&
          (prefixes.hasStart(source) || (retry != null && !playable)))) { blocks.close(); return }
      prefixes.put(source,link,now,blocks,playable)
    }
  }

  /** Scheduling hint only. stream() checks the live pairing again when taking ownership. */
  internal fun hasWarmPrefix(context: Context, source: String): Boolean {
    val link = session(context) ?: return false
    return synchronized(sourceLock) {
      held(source) && prefixes.contains(source, link, android.os.SystemClock.elapsedRealtime()) &&
        prefixes.hasStart(source)
    }
  }

  /** The native decoder gets bytes, never the token or server URL. */
  fun stream(context: Context, source: String, local: () -> File?): ProgressiveAudio? {
    val p = prefs(context)
    val link=session(context)
    val ready=synchronized(sourceLock) {
      if (link != null && held(source)) prefixes.take(source,link,android.os.SystemClock.elapsedRealtime()) else null
    }
    if (ready!=null) return ProgressiveAudio(ready.apply { onLocalFile(local) })
    val backingOff = android.os.SystemClock.elapsedRealtime() < unavailableUntil
    return try {
      streamBlocks(source, local, { p.all }, confirmed = held(source), backingOff = backingOff)?.let {
        unavailableUntil = 0L
        ProgressiveAudio(it)
      }
    }
    catch (e: IOException) {
      if (e is java.net.SocketTimeoutException || e is java.net.UnknownHostException || e is java.net.ConnectException) {
        unavailableUntil = android.os.SystemClock.elapsedRealtime()+15000
      }
      null
    }
  }

  internal fun streamBlocks(
    source: String,
    local: () -> File?,
    settings: () -> Map<String, *>,
    prefixOnly:Boolean = false,
    confirmed:Boolean = false,
    backingOff:Boolean = false,
    prepareStart:Boolean = false,
    openConnection: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection },
  ): AudioBlocks? {
    // During a network outage suppress probes, but still give an advertised
    // file one chance. Only a confirmed healthy-link play can retry opening.
    if (backingOff && !confirmed) return null
    val paired = settings()
    if (paired["preload"] != true || paired["automatic"] == false || !Downloads.urlAllowed(source)) return null
    val base = paired["url"] as? String ?: return null
    val secret = paired["secret"] as? String ?: return null
    val path = "/local-audio" + query(source)
    return AudioBlocks(local, retryOpeningTimeout = confirmed && !backingOff && !prefixOnly, validate = { c, size ->
      if (c.responseCode != 206 || size !in 12..MAX_AUDIO ||
          c.getHeaderField("X-Jplay-Format") !in formats || !c.contentType.orEmpty().startsWith("audio/")) {
        throw IOException("Invalid cached audio")
      }
    }) { start ->
      val current = settings()
      if (current["preload"] != true || current["automatic"] == false || current["secret"] != secret || current["url"] != base) {
        throw IOException("Music server link changed")
      }
      connect(base, path, secret, openConnection).apply {
        // A single GET starts playback or falls back on a cache miss. No separate HEAD probe.
        connectTimeout = 650
        readTimeout = 1200
        setRequestProperty("Accept-Encoding", "identity")
        val firstBytes = if (prepareStart) AudioBlocks.START_BYTES else AudioBlocks.BLOCK
        setRequestProperty("Range", if (prefixOnly && start == 0L) "bytes=0-${firstBytes-1}" else "bytes=$start-")
      }
    }
  }

  /** An optional cache miss must always fall through to the existing resolver. */
  fun pull(context: Context, job: Downloads.Job): Boolean {
    val p = prefs(context)
    if ((!folders(context) && (!p.getBoolean("preload",false) || !p.getBoolean("automatic",true))) || job.format != "original" || !Downloads.urlAllowed(job.url)) return false
    val part = File(job.dir,"server.part")
    return runCatching {
      val c = open(p,"/local-audio"+query(job.url))
      c.connectTimeout = 2200
      c.readTimeout = 4000
      val work = MusicPause.shared.begin { c.disconnect() } ?: return false
      try {
        if (c.responseCode != 200) return false
        val ext = c.getHeaderField("X-Jplay-Format") ?: return false
        val size = c.contentLengthLong
        if (ext !in formats || size !in 12..MAX_AUDIO || !c.contentType.orEmpty().startsWith("audio/")) return false
        c.inputStream.use { input ->
          part.outputStream().use { output ->
            val buf = ByteArray(65536)
            var total = 0L
            while (!job.cancelled && !work.paused) {
              val n = input.read(buf)
              if (n < 0) break
              total += n
              if (total > size) return false
              output.write(buf,0,n)
            }
            if (total != size) return false
          }
        }
        val header = part.inputStream().use { input -> ByteArray(12).also { check(input.read(it) == it.size) } }
        val start = String(header,Charsets.ISO_8859_1)
        val audio = start.startsWith("ID3") || header[0].toInt() == -1 || start.substring(4,8) == "ftyp" ||
          start.take(4) in listOf("OggS","fLaC","RIFF","\u001a\u0045\u00df\u00a3")
        val copied = audio && !job.cancelled && !work.paused && part.renameTo(File(job.dir,"jPlay-"+job.id+"."+ext))
        if (copied) transfers.copied()
        copied
      } finally { c.disconnect(); MusicPause.shared.end(work); part.delete() }
    }.getOrDefault(false)
  }

  // Queue copies run on a dedicated bridge worker. Report progress so
  // the next batch need not wait for another full library exchange.
  private fun supplyQueue(context: Context, data: JSONObject): JSONObject {
    val skipped = JSONObject().put("queued",false)
    val cm = context.getSystemService(ConnectivityManager::class.java) ?: return skipped
    val network = cm.activeNetwork ?: return skipped
    val work = queueCopy(data, { prefs(context).all }, { Downloads.queueCopy(context,it) }, {
      network == cm.activeNetwork &&
        cm.getNetworkCapabilities(network)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true
    }) { url -> network.openConnection(url) as HttpsURLConnection } ?: return skipped
    if (!queueCopyActive.compareAndSet(false,true)) return skipped.put("busy",true)
    return try {
      android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
      JSONObject().put("queued",true).put("copied",work())
    } catch (_: Exception) {
      // No provider URL, credential or local path crosses the bridge on failure.
      skipped
    } finally {
      queueCopyActive.set(false)
    }
  }

  internal fun queueCopy(
    data: JSONObject, settings: () -> Map<String,*>, local: (String) -> HubMusicCopy.Audio?,
    unmetered: () -> Boolean, openConnection: (URL) -> HttpsURLConnection,
  ): (() -> Int)? {
    val original = settings()
    val base = original["url"] as? String ?: return null
    val secret = original["secret"] as? String ?: return null
    val library = original["library"] as? String ?: return null
    val pairs = data.optJSONArray("pairs") ?: return null
    if (library.isBlank() || data.opt("library") != library || pairs.length() !in 1..100 ||
        secret.isBlank() || runCatching { origin(base) }.isFailure) return null
    fun allowed(): Boolean {
      val link = settings()
      return link["library"] == library && link["url"] == base && link["secret"] == secret &&
        link["automatic"] == true && link["preload"] == true && !MusicPause.shared.updating && unmetered()
    }
    if (!allowed()) return null
    return {
      HubMusicCopy(local, ::allowed) { path -> connect(base,path,secret,openConnection) }
        .supplyQueue(library,pairs)
    }
  }

  private fun localAudio(context: Context): (String) -> HubMusicCopy.Audio? = { url ->
    if (!Downloads.urlAllowed(url)) null else Downloads.localFile(context,url)?.let { (uri,size,mime) ->
      HubMusicCopy.Audio(size, mime, uri.lastPathSegment?.substringAfterLast('.', "")?.lowercase()) {
        context.contentResolver.openInputStream(uri)
      }
    }
  }

  fun saveList(context: Context, req: JSONObject) =
    copySaved(req, { prefs(context).all }, localAudio(context), folder = true)

  internal fun copySaved(
    data: JSONObject, settings: () -> Map<String,*>, local: (String) -> HubMusicCopy.Audio?,
    folder: Boolean = false, matchesOnly: Boolean = false,
    openConnection: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection },
  ): JSONObject {
    // Capture the URL and token once. A re-pair must never redirect an in-flight upload.
    val original = settings()
    val base = original["url"] as? String
    val secret = original["secret"] as? String
    val library = (data.opt("library") ?: if (folder) original["library"] else null) as? String
    check(!base.isNullOrBlank() && !secret.isNullOrBlank() && !library.isNullOrBlank()) {
      "Connect to the music server before copying."
    }
    val operation = HubMusicCopy(local, current = {
      val active = settings()
      active["library"] == library && active["url"] == base && active["secret"] == secret &&
        (!folder || active["folders"] == true)
    }, open = { path -> connect(base, path, secret, openConnection) })
    return if (matchesOnly) operation.matches() else operation.copy(data, folder)
  }
}
