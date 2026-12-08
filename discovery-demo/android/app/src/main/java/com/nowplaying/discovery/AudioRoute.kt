package com.nowplaying.discovery

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler

/**
 * SPEAKER-QUIET-001: whether the sound is going out of the phone's own speaker, and watching for a change (a headset
 * plugged in, a Bluetooth speaker joining, the car arriving) so the level follows the way out at once.
 *
 * "Connected" is the honest test for this phone: an output device that is not the phone's own speaker or earpiece is
 * only listed while it is really attached, so a paired-but-away Bluetooth car keeps the reduction. Android Auto is a
 * separate signal ([CarProjection]): the car's own projection connection is what says a driver is listening, and the
 * owner asked for the reduction *not* to apply there.
 */
internal object AudioRoute {
  /**
   * Every way out that is not the phone speaking for itself. The numbers the API does not expose below this project's
   * minimum (BLE headsets/speakers, HDMI eARC, BLE broadcast) are written as their documented values, which is what the
   * framework constants hold anyway.
   */
  private val AWAY = setOf(
    AudioDeviceInfo.TYPE_WIRED_HEADSET,      // 3
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,   // 4
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,     // 8  a car's stereo, a Bluetooth speaker or headphones
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,      // 7  a headset or a car's hands-free link: Bluetooth is attached
    AudioDeviceInfo.TYPE_HDMI,               // 9
    AudioDeviceInfo.TYPE_HDMI_ARC,           // 10
    AudioDeviceInfo.TYPE_USB_DEVICE,         // 11
    AudioDeviceInfo.TYPE_USB_ACCESSORY,      // 12
    AudioDeviceInfo.TYPE_DOCK,               // 13
    AudioDeviceInfo.TYPE_AUX_LINE,           // 19
    AudioDeviceInfo.TYPE_LINE_ANALOG,        // 20
    AudioDeviceInfo.TYPE_LINE_DIGITAL,       // 21
    AudioDeviceInfo.TYPE_USB_HEADSET,        // 22
    AudioDeviceInfo.TYPE_HEARING_AID,        // 23
    26,                                      // AudioDeviceInfo.TYPE_BLE_HEADSET
    27,                                      // AudioDeviceInfo.TYPE_BLE_SPEAKER
    29,                                      // AudioDeviceInfo.TYPE_HDMI_EARC
    30,                                      // AudioDeviceInfo.TYPE_BLE_BROADCAST: LE audio announced by a speaker or car
  )

  /**
   * What to assume when the audio service cannot be asked or the read throws. A failed read must not un-quiet the
   * phone's own speaker, so the default is the reduction: speaker-only.
   */
  const val FAILURE_SPEAKER_ONLY = true

  /** True when [type] is anything but the phone speaking for itself. Pure, so the set is testable on the JVM. */
  fun isAway(type: Int): Boolean = type in AWAY

  /** True when nothing but the phone's own speaker or earpiece is attached. */
  fun speakerOnly(am: AudioManager): Boolean =
    am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).none { isAway(it.type) }

  /**
   * [read]'s answer, or [FAILURE_SPEAKER_ONLY] when it throws. Kept pure so the failure default is a tested decision
   * rather than a device-only one.
   */
  fun reduceOnFailure(read: () -> Boolean): Boolean = runCatching(read).getOrDefault(FAILURE_SPEAKER_ONLY)

  /**
   * Calls [onChanged] with the current answer and again whenever a device comes or goes. The callback runs on the main
   * thread: it only re-reads the level, so it is a cheap, synchronous decision. [stop] both unregisters the callback
   * and marks the watcher inactive, so a report that was already posted when the stop arrived is dropped rather than
   * waking the level after the service is gone.
   */
  class Watcher(
    private val manager: AudioManager,
    private val handler: Handler,
    private val onChanged: (Boolean) -> Unit,
  ) {
    private val callback = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) = report()
      override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) = report()
    }

    /** False once [stop] has run; every delivery checks it, so a change racing the stop is dropped. */
    @Volatile private var active = false

    fun start() {
      if (active) return
      active = true
      manager.registerAudioDeviceCallback(callback, handler)
      report()
    }

    fun stop() {
      active = false
      manager.unregisterAudioDeviceCallback(callback)
    }

    private fun report() {
      val only = reduceOnFailure { speakerOnly(manager) }
      handler.post { if (active) onChanged(only) }
    }

    companion object {
      /** The watcher for a context, or null when this device has no audio service to ask. */
      fun of(context: Context, handler: Handler, onChanged: (Boolean) -> Unit): Watcher? {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return null
        return Watcher(am, handler, onChanged)
      }
    }
  }
}
