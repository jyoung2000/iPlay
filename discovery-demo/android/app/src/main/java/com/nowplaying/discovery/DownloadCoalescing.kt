package com.nowplaying.discovery

/** A cache fetch can satisfy an explicit original-format Download, but a different format cannot. */
internal data class DownloadRequest(val url: String, val format: String, val cache: Boolean)
internal enum class DownloadDecision { REUSE, REUSE_AND_KEEP, NEW_JOB }

internal fun decideDownload(active: List<DownloadRequest>, url: String, format: String, cache: Boolean): DownloadDecision {
  val same = active.firstOrNull { it.url == url && it.format == format } ?: return DownloadDecision.NEW_JOB
  return when {
    !cache && same.cache && format == "original" -> DownloadDecision.REUSE_AND_KEEP
    same.cache == cache -> DownloadDecision.REUSE
    else -> DownloadDecision.NEW_JOB
  }
}
