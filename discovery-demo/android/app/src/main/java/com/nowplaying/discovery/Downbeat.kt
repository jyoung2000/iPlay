package com.nowplaying.discovery

/** jyoung2000/Downbeat server.py, single-recording audio path. The shared
 * cache retains the original codec until the user requests an MP3 export. */
internal object Downbeat {
  private val recording = Regex("""https://(?:(?:(?:www|music|m)\.)?youtube\.com/watch\?v=|youtu\.be/)[\w-]{11}""")

  fun accepts(url: String) = recording.matches(url)
  fun use(url: String, signedIn: Boolean) = !signedIn && accepts(url)

  fun options(format: String) = buildList {
    add("--format" to "bestaudio/best")
    if (format == "mp3") add("--audio-quality" to "0")
  }
}
