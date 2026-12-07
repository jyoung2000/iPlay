package com.nowplaying.discovery

import java.io.File
import java.io.IOException

/** Stage each audio file outside the library lock; a job ID prevents two finalizers clobbering each other. */
internal fun stageCacheCopy(source: File, cacheDir: File, hash: String, jobId: String): File {
  val temp = File(cacheDir, "$hash.${source.extension.lowercase()}.partial-$jobId")
  try {
    source.copyTo(temp, overwrite = true)
    if (temp.length() != source.length()) throw IOException("Incomplete cache copy.")
    return temp
  } catch (e: Exception) {
    temp.delete()
    throw e
  }
}
