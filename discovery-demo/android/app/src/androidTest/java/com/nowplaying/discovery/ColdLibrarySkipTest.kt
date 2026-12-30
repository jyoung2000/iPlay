package com.nowplaying.discovery

import android.net.Uri
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.MediaSession
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.*
import org.junit.Test
import org.junit.Assert.*
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Opt-in. Serve an authorized, no-store audio library through adb reverse on port 14772. */
@UnstableApi
class ColdLibrarySkipTest {
  private val instr = InstrumentationRegistry.getInstrumentation()
  private fun <T> main(block: () -> T): T {
    val out = AtomicReference<Result<T>>()
    instr.runOnMainSync { out.set(runCatching(block)) }
    return out.get().getOrThrow()
  }
  @Test fun phone() = exercise(false)
  @Test fun carController() = exercise(true)
  private fun exercise(car: Boolean) {
    org.junit.Assume.assumeTrue(InstrumentationRegistry.getArguments().getString("coldLibrary") == "1")
    val context = instr.targetContext
    // -e carNatural 1 uses short (under 10 s) fixtures. Every other local
    // download has disappeared but the server still holds the same recording.
    val natural = car && InstrumentationRegistry.getArguments().getString("carNatural") == "1"
    val rows = (0..28).map {
      val stale = natural && it%2 == 1
      MediaHub.Song("cold$it","Song $it","Library",null,null,180000,stale,
        "https://soundcloud.com/${if (stale) "old" else "fixture"}/song$it")
    }
    val links = rows.associate { it.id to it.source!!.replace("/old/","/fixture/") }
    val dhu = car && InstrumentationRegistry.getArguments().getString("dhu") == "1"
    val track = if (dhu) TrackOutput() else null
    val output = object : AudioOutput {
      override val sampleRate = 48000
      @Volatile var last = 0L
      @Volatile var gap = 0L
      @Volatile var blocks = 0
      override fun write(interleaved: FloatArray, frames: Int): Int {
        val now = SystemClock.elapsedRealtime()
        if (last > 0) gap = maxOf(gap, now-last)
        last = now
        if (interleaved.any { kotlin.math.abs(it) > 0.0001f }) blocks++
        if (track != null) return track.write(interleaved,frames)
        Thread.sleep((frames*1000L/sampleRate).coerceAtLeast(1))
        return frames
      }
      override fun play() { track?.play() }
      override fun pause() { track?.pause() }
      override fun flush() { track?.flush() }
      override fun pendingFrames() = track?.pendingFrames() ?: 0L
      override fun close() { track?.close() }
    }
    val mode = if (car) "car" else "phone"
    val player = main { EnginePlayer(context,Looper.getMainLooper(),manageFocus=dhu,output=output,
      resolve={null},measure=null,hubSource=links::get,stream={null},hubStream={url,_ ->
        val index = url.substringAfterLast("song").toInt()
        val endpoint = "http://127.0.0.1:14772/$mode/$index.opus"
        val data = ProgressiveAudio(AudioBlocks({ null }) { start ->
          (java.net.URL(endpoint).openConnection() as java.net.HttpURLConnection).apply {
            connectTimeout = 3000
            readTimeout = 5000
            setRequestProperty("Range", "bytes=$start-")
          }
        })
        try { DecodedSource(context, Uri.parse(endpoint), data = data) }
        catch (e: Exception) { data.close(); throw e }
      }).apply { linkedQueue(rows,shuffle=false,discover=false);pageLoad(rows.first(),null,0,true,Int.MAX_VALUE) } }
    val session = if(car) main { MediaSession.Builder(context,player).setId("cold-library-test").build() } else null
    val control = session?.let { main { MediaController.Builder(context,it.token).buildAsync() }.get(8,TimeUnit.SECONDS) }
    fun waitFor(i: Int) {
      val deadline=SystemClock.elapsedRealtime()+12000
      while(true) {
        val s=main { player.snapshotForPage() }
        if (s.optString("sounding")==rows[i].id && s.optBoolean("soundingPlaying")) return
        if (SystemClock.elapsedRealtime()>deadline) error("target=$i id="+s.optString("id")+" sounding="+s.optString("sounding")+" playing="+s.optBoolean("playing"))
        Thread.sleep(10)
      }
    }
    try {
      waitFor(0)
      val untilAudio = SystemClock.elapsedRealtime()+4000
      while(output.blocks==0 && SystemClock.elapsedRealtime()<untilAudio) Thread.sleep(10)
      Thread.sleep(150)
      val initial=output.blocks
      assertTrue(initial>0)
      val before = track?.underruns ?: 0
      output.gap=0
      if (natural) {
        for (i in 1..12) {
          val prior=output.blocks
          waitFor(i)
          assertTrue("no audio before song $i",output.blocks>prior)
          val state=main { player.snapshotForPage() }
          assertEquals("cold$i",state.getString("id"))
          assertTrue(state.getBoolean("fromHub"))
        }
        val underruns=(track?.underruns ?: 0)-before
        instr.sendStatus(0,android.os.Bundle().apply {
          putString("stream","12 automatic changes gap=${output.gap} ms blocks=${output.blocks-initial} underruns=$underruns\n")
        })
        assertEquals("AudioTrack underruns",0,underruns)
        assertTrue("output gap ${output.gap}",output.gap<100)
        return
      }
      if (dhu) {
        instr.sendStatus(0, android.os.Bundle().apply { putString("stream","DHU_READY\n") })
      } else for(i in 1..16) {
        main { if (control!=null) control.seekToNext() else player.seekToNext() }
        if(i<16) Thread.sleep(35)
      }
      if (dhu) {
        val limit = SystemClock.elapsedRealtime()+8000
        while(main { player.snapshotForPage().optString("id") } != "cold16") {
          assertTrue("Missing DHU commands",SystemClock.elapsedRealtime()<limit)
          Thread.sleep(5)
        }
      }
      val last=SystemClock.elapsedRealtime()
      waitFor(16)
      val delay=SystemClock.elapsedRealtime()-last
      val blocks=output.blocks
      Thread.sleep(400)
      assertTrue(output.blocks>blocks)
      val state=main { player.snapshotForPage() }
      assertEquals("cold16",state.getString("id"))
      assertEquals("cold16",state.getString("sounding"))
      val keys=state.getJSONArray("preloadKeys")
      assertEquals((16..26).map{"cold$it"},(0 until keys.length()).map{keys.getString(it)})
      instr.sendStatus(0, android.os.Bundle().apply { putString("stream","$mode delay=$delay gap=${output.gap} blocks=${output.blocks-initial}\n") })
      assertEquals("AudioTrack underruns",before,track?.underruns ?: 0)
      assertTrue("output gap ${output.gap}",output.gap<100)
    } finally { main { control?.release();session?.release();player.release() } }
  }
}
