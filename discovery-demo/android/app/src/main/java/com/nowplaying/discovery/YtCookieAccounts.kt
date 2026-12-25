package com.nowplaying.discovery

import java.io.File

/**
 * YT-ACCOUNTS-001: account-keyed sealed stores. The old yt-cookies.bin remains the legacy account;
 * each shared account id gets its own folder under yt-accounts. Removing one account never touches
 * another, and a removed selected account does not silently reuse a different credential.
 */
class YtCookieAccounts(
  private val dir: File,
  private val vault: YtCookieStore.Vault,
  private val now: () -> Long = System::currentTimeMillis,
) {
  private val ids = Regex("^[A-Za-z0-9_-]{8,64}$")
  private val legacy = YtCookieStore(dir, vault, now)
  private val none = YtCookieStore(File(dir, "yt-accounts/__none__"), vault, now)
  private val stores = mutableMapOf<String, YtCookieStore>()
  private val activeFile = File(dir, "yt-active-account")
  @Volatile private var activeId: String? = null
  @Volatile private var explicitNone = false

  init {
    runCatching {
      if (activeFile.isFile) {
        when (val marker = activeFile.readText().trim()) {
          "-" -> explicitNone = true
          "" -> Unit
          else -> if (ids.matches(marker)) activeId = marker
        }
      }
    }
  }

  private fun remember(id: String?, none: Boolean = false) {
    dir.mkdirs()
    activeFile.writeText(if (id == null && none) "-" else id ?: "")
  }

  private fun storeFor(id: String?): YtCookieStore {
    if (id == null) return legacy
    require(ids.matches(id)) { "Unknown YouTube account." }
    synchronized(stores) { return stores.getOrPut(id) { YtCookieStore(File(dir, "yt-accounts/$id"), vault, now) } }
  }

  private fun current(id: String?): YtCookieStore = when {
    id != null -> storeFor(id)
    activeId != null -> storeFor(activeId)
    explicitNone -> none
    else -> legacy
  }

  fun active(): String? = activeId
  fun status(id: String? = null): YtCookieStore.Status = current(id).status()
  fun save(input: String, id: String? = null): Pair<YtCookieStore.Status?, String?> = current(id).save(input)
  fun clear(id: String? = null) {
    current(id).clear()
    if (id != null && activeId == id) {
      activeId = null
      explicitNone = true
      runCatching { remember(null, true) }
    }
  }
  fun open(id: String? = null): YtCookieStore.Run? = current(id).open()
  fun close(run: YtCookieStore.Run?, keep: Boolean) {
    if (run == null) return
    legacy.close(run, keep)
    none.close(run, keep)
    synchronized(stores) { stores.values.forEach { it.close(run, keep) } }
  }
  fun <T> withFile(id: String? = null, block: (String?) -> T): T = current(id).withFile(block)
  fun select(id: String?): String? {
    if (id != null) require(ids.matches(id)) { "Unknown YouTube account." }
    activeId = id
    explicitNone = false
    remember(id)
    return activeId
  }
  fun statusAll(): Map<String, YtCookieStore.Status> {
    val out = LinkedHashMap<String, YtCookieStore.Status>()
    val old = legacy.status()
    if (old.saved || old.problem != null) out["legacy"] = old
    synchronized(stores) { stores.forEach { (id, store) -> out[id] = store.status() } }
    File(dir, "yt-accounts").listFiles()?.forEach { f ->
      val id = f.name
      if (ids.matches(id) && id !in out) out[id] = storeFor(id).status()
    }
    return out
  }
}
