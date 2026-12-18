package com.nowplaying.discovery

/**
 * PHONE-OFF-001 (owner, 2026-12-18): "ensure songs can be discovered, downloaded, and preloaded with the phone off".
 *
 * Measured on the emulator with the display off and the device forced into deep Doze: the dataSync foreground
 * service with its partial wake lock kept discovery and downloads running (0 -> 50 -> 140 rows, transfers completing).
 * What a real phone adds, and what this object decides:
 *
 * - OEM battery management (Samsung "sleeping apps" and the like) stops a foreground service it considers idle unless
 *   the app is exempt from battery optimisation. The app asks for the exemption once, with the system's own dialog,
 *   at a moment that explains itself (the first play), only in the foreground, and never on top of the notification
 *   permission dialog.
 * - Wi-Fi may be powered down while the screen is off. The service holds a Wi-Fi lock while it works.
 * - The service's own time cap was 45 minutes; on a slow or throttled network 100 songs take longer than that, and once
 *   the cap expired nothing restarted until the app was opened again. The cap is now two hours. Android's own
 *   six-hours-a-day dataSync quota still applies and still ends the work through onTimeout.
 */
object PhoneOff {
  /** The self-imposed cap on one stretch of hidden work. */
  const val WORK_LIMIT_MS = 2 * 60 * 60_000L

  /**
   * Whether to show the battery-optimisation exemption dialog now.
   * @param exempt the system already exempts the app
   * @param asked the dialog was shown before on this install (never nag)
   * @param notificationsSettled the notification permission is granted or not needed on this Android
   * @param foreground the activity is in front (a system dialog from the background is refused anyway)
   */
  fun shouldAskBattery(exempt: Boolean, asked: Boolean, notificationsSettled: Boolean, foreground: Boolean): Boolean =
    !exempt && !asked && notificationsSettled && foreground
}
