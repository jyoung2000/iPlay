package com.nowplaying.discovery

import java.io.File
import java.io.OutputStream

/** Only staged JSON files inside the app's private cache can be restored after a picker recreates the Activity. */
internal class JsonExportStore(private val directory: File) {
  fun stage(text: String): File {
    require(text.length in 1..32_000_000) { "Invalid export size." }
    directory.mkdirs()
    // A killed picker can leave a file. Remove only our own expired staging files, never other cache data.
    directory.listFiles()?.filter { validName(it.name) && it.lastModified() < System.currentTimeMillis() - 86_400_000L }
      ?.forEach { it.delete() }
    val file = File.createTempFile("jplay-export-", ".json", directory)
    try { file.writeText(text, Charsets.UTF_8) }
    catch (error: Exception) { file.delete(); throw error }
    return file
  }

  fun restore(name: String): File? {
    if (!validName(name)) return null
    return File(directory, name).takeIf { it.isFile && it.length() in 1..128_000_000L }
  }

  fun writeTo(name: String, destination: OutputStream) {
    val file = restore(name) ?: error("The staged export is no longer available. Please export again.")
    file.inputStream().use { it.copyTo(destination) }
  }

  fun discard(name: String) { if (validName(name)) File(directory, name).delete() }

  private fun validName(name: String): Boolean = Regex("^jplay-export-[A-Za-z0-9_-]+\\.json$").matches(name)
}
