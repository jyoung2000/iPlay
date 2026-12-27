# jPlay for iPhone, iPad and CarPlay

Open [jPlay.xcodeproj](jPlay.xcodeproj) on a Mac with Xcode 16 or later. The UIKit app targets iOS and iPadOS 16 or later and uses only Apple frameworks. The CarPlay scene runs from an iPhone.

## Signing and testing

1. Choose your Apple development team and registered bundle identifier in the jPlay target. The checked-in identifier is a placeholder.
2. For CarPlay, the App ID and provisioning profile must include Apple's [CarPlay audio entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.carplay-audio). Apple manages eligibility through its [CarPlay developer program](https://developer.apple.com/carplay/). The entitlements file declares the capability. No approval or signing credentials are included.
3. For a simulator compile without signing, run the following command from this directory.

   ```sh
   xcodebuild -project jPlay.xcodeproj -target jPlay -configuration Debug -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO build
   ```

4. With the car parked, open **Server** on the phone and enter your trusted HTTPS origin. In the embedded jPlay page, use Settings to sign in or link the Android library, then tap **Done**. A guest session cannot read the native queue. Safari and the native app have separate sign-in sessions.
5. Pull down to refresh on the phone or use **Refresh** in CarPlay. Select a track and verify that three ready tracks advance in order. Test pause, resume, previous, next and seeking from the system controls. Verify a session revoked on Docker clears the list on refresh and asks you to sign in again.

## Playback and privacy

The app reads the authenticated Docker endpoint `GET /hub/carplay`. It expects `items` containing `key`, `title`, `artist` and a relative `url`, with an optional `currentKey`. Only ready songs appear. The car list centers on the current selection and follows the vehicle's item limit. Playback continues through the full ordered response. Queue edits and progress synchronization back to other devices are outside this read-only client.

WebKit owns the session. The app saves the server origin in preferences and uses the matching HttpOnly cookie in memory for the queue and [AVURLAsset](https://developer.apple.com/documentation/avfoundation/avurlassethttpcookieskey). It accepts only the server's same-origin Apple audio route. Use **Server → Disconnect** to remove the local session. The server can also revoke it.

## Dashboard widget and system controls

The app supports iOS and iPadOS 16 or later. The jPlayWidget extension requires 17 or later. Set the same signing team on both targets. Use an extension identifier prefixed by the app identifier. Register the App Group and match its name in both entitlements files and WidgetBridge.swift. The sample group is `group.com.nowplaying.discovery.jplay`.

After signing in and preparing a queue, add jPlay from the Home Screen or Lock Screen widget gallery. Small and medium layouts show the current song and transport controls. Large adds the upcoming song. The rectangular Lock Screen layout offers compact controls. The app group stores title, artist, next title, control availability and a random selection identifier. It excludes media URLs and login details. Disconnecting clears the snapshot. Apple schedules widget updates.

Test play, pause, stop, previous, next, scrub, 15-second skips and repeat from the available system controls. The OS decides which controls appear. In CarPlay, test the Queue shortcut, skips and repeat along with the standard transport buttons. Confirm that the last song stops when repeat is off and that a stale widget after disconnect cannot start audio. Test the app and extension on a signed device before distributing them.

## Verification status

The Swift source, scene configuration, entitlements and Xcode project structure were checked on Windows. Both build configurations use the opaque 1024 × 1024 AppIcon rendered from the existing jPlay brand. No Xcode build, signing, simulator playback, physical CarPlay test or App Store submission has been performed.
