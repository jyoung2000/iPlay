# jPlay 0.20.179 for Android, Windows and Docker

- In Discover, use **Download now playing queue as ZIP** to include YouTube and YouTube Music tracks beyond the preload window. Downbeat checks the full visible queue in order and reuses a recording when the video ID repeats.
- The single MP3 button can also fetch missing YouTube audio on Android and Windows. Guest access works for public recordings.
- Stop queue preparation at any time. If a recording is unavailable, expand the report to see the affected songs. During a provider pause, cached audio remains available. Only download audio you have permission to save.

Android version code 240. Use the ARM64 APK for most phones or universal for ARM64 and x86-64. Windows includes an x64 installer and a portable build. The [Docker package](https://github.com/jyoung2000/iPlay/blob/v0.20.179/docker-container/README.md) upgrades the web client and server together.

# jPlay 0.20.178 for Android, Windows and Docker

- Open **Settings → Music sources → Downbeat** to save a single YouTube or YouTube Music recording as an MP3. Guests can use public links without signing in. Only save audio you have permission to download. Provider access rules and rate limits still apply.
- Downbeat reuses a recording already in your library when available. It discards playlist and tracking parameters and keeps the selected video ID.
- Linked Discover prepares up to 50 upcoming recordings in order and retries missing entries. YouTube lookups share cached results and respect retry delays.

Android version code 239. Use ARM64 for most current phones or universal for ARM64 and x86-64. Install over the existing app to keep its data.

Windows includes an x64 installer and a portable build. The Docker package includes the web app, an amd64 image and upgrade scripts for Unraid. See the [Docker setup guide](https://github.com/jyoung2000/iPlay/blob/v0.20.178/docker-container/README.md).

# jPlay 0.20.175 for Android, Windows and Docker

- Discover checks artist credits before recommending songs. Misleading titles, false feature claims and conflicting artist pages are filtered from new picks, including Android Auto.
- Quick picks and New from favorite artists recheck existing tiles when favorites arrive. Manually chosen songs and saved playlists stay available.
- Linked playback prioritizes prepared audio. This release also reduces repeated catalog retries and the size of mood requests for large libraries.

Android version code 233. Choose ARM64 for the Galaxy or universal for ARM64 and x86-64. Install over the existing app to keep your data.

Windows includes an x64 installer and a portable build. The Docker update preserves the linked library and supports upgrades from 0.20.174. See the [Docker setup guide](docker-container/README.md).

# jPlay 0.20.174 for Android, Windows and Docker

- Discover aims to keep 50 distinct unheard songs in the queue. It starts refilling at 70 to leave time for skips while new songs load.
- Synced listening history and duplicate recordings no longer inflate the count. Refill respects your discovery and data settings and depends on available sources.
- The next 10 songs still get priority for playback, including in Android Auto. Keeping 50 suggestions in the queue doesn't require 50 downloads.
- Includes the Radio tab in Android Auto and fixes for playback after reconnecting.

Android version code 232. Choose ARM64 for most phones or universal for ARM64 and x86-64. Install over the existing app to keep your data.

Windows includes an x64 installer and a portable build. The Docker update preserves the linked library and supports upgrades from the 0.20.173 builds. See the [Docker setup guide](docker-container/README.md).

# jPlay 0.20.173 for Android, Windows and Docker

- In Android Auto, open Controls to adjust the three discovery sliders, select a saved algorithm, clear the listening mood or review a queue clear. Clearing the queue keeps saved music and history.
- In Discover, use Your sound → Current algorithm to switch algorithms. The built-in choice uses your signed-in name when available.
- Keep playback ready across rapid skips and reconnects. The blue Play button reflects audio ready on the current device.
- Access settings and live logs from the sticky navigation on smaller screens.

Android version code 231. Choose ARM64 for most phones, or universal for ARM64 and x86-64. Windows includes setup and portable builds. See the [Docker setup guide](https://github.com/jyoung2000/iPlay/blob/v0.20.173/docker-container/README.md).

# jPlay 0.20.172 for Android, Windows and Docker

- Keep the next ten distinct songs in playback order when skipping ahead. Late preview responses cannot take over a new selection.
- Linked Android and Windows clients compare their active unmetered link with Docker's host adapter. Docker gets priority when the links are close. A faster device can help fill gaps while Google credentials stay on Docker.
- Import Spotify Liked Songs and eligible playlists, or sync selected playlists and likes from YouTube Music. Configure the Spotify client ID and redirect URI under Admin → Spotify.
- On a linked Android phone, choose Spotify, YouTube Music or YouTube under Settings → Listening history and grant notification access. Plays of at least 30 seconds can sync to your other devices. Choose all algorithms, individual algorithms or history only for each source.
- Navigate Settings, Admin and Profile from the new menus and scroll to continue. EQ is directly below volume.

Android version code 230. Choose ARM64 for most current phones, or universal for ARM64 and x86-64. Windows includes an installer and a portable build. Update Docker for the new sync features.

See the [setup guide](https://github.com/jyoung2000/iPlay/blob/v0.20.172/docker-container/README.md) and [playback results](https://github.com/jyoung2000/iPlay/blob/v0.20.172/discovery-demo/docs/rapid-skip-172.md).

# jPlay 0.20.171 for Android, Windows and Docker

- On Windows and Docker web, the current song can keep playing while the next file buffers. Further skips replace the pending selection.
- Android and Android Auto shorten the wait for an unresponsive page when three or more transport requests are outstanding. Each Next and Back press still counts.

Android uses version code 229. Updating Docker also updates the web app.

# jPlay 0.20.170 for Android, Windows and Docker

- Your Sound now leaves genres that round to 0% out of the scrolling list. Those genres still count toward your listening history. Changes to hidden entries no longer restart the scroll.
- On Android and other small touchscreens, the Familiar–Adventurous, Underground–Mainstream and Older–Newer sliders now span the available width. Both labels sit above each track, leaving more room for precise adjustments.

Android uses version code 228. Updating Docker also updates the web app. Install the Android or Windows update to get the changes in those apps.

# jPlay 0.20.169 for Android, Windows and Docker

Update Docker first for linked libraries. Android uses version code 227. The Docker package also updates the iPhone and iPad home-screen app.

- Rapid Next and Back presses now advance in order on Windows and in the browser. Android Auto counts each timeout from the press so a slow phone screen cannot add a full delay for every skip.
- Android can start preloaded Docker audio while older stream requests are still pending. If you skip past the preloaded songs, a confirmed Docker copy can still start while both regular workers are busy.
- jPlay refills the next ten distinct songs from your new position. Skipped requests lose priority while explicit offline saves and transfers already in progress are preserved.

Preloading follows your settings and storage limits. Playback speed still depends on the connection and source availability.

# jPlay 0.20.168 for Android, Windows and Docker

Update Docker first for linked libraries. Android uses version code 226. The Docker update also serves the iPhone and iPad home-screen app.

- jPlay now prioritizes the next ten distinct songs in addition to the current track and refills the window as the queue advances. The phone follows the active playback order in the background and in Android Auto.
- Android prefers an existing local file, then a confirmed Docker copy. It can reuse the prepared stream when the phone has only a track ID or an older source link.
- A slow server response no longer makes Android bypass other confirmed Docker songs. New requests can also start while an idle playback helper shuts down.
- When the phone wakes up, jPlay processes pending listens in order and combines discovery requests to reduce delays.

Preloading respects your settings, network and storage limits. Availability depends on the server and music sources. Explicit offline saves still download a copy.

# jPlay 0.20.167 for Android, Windows and Docker

Update Docker first for linked libraries. Android uses version code 225. The Docker update also serves the iPhone and iPad home-screen app.

- Now Playing and playlist downloads automatically retry temporary failures. Other songs can continue in order while a failed source recovers. Playlist saves retry temporary network failures even after the last download finishes.
- SoundCloud preloads skip preview-only tracks and reject incomplete transfers. Docker schedules an earlier retry for unexplained SoundCloud failures. The Windows and Docker downloaders release stalled cache jobs.
- HearThis searches share identical requests and respect server-wide cooldowns. Repeated rate limits slow only that catalog.
- YouTube and YouTube Music share more lookups. Spotify and SoundCloud links can use verified matching recordings, and Docker logs identify the affected provider without exposing track URLs.

External providers can still restrict availability. Storage limits, account permissions and source access rules continue to apply.

# jPlay 0.20.166 for Android, Windows and Docker

Update Docker first for linked libraries. Android uses version code 224. The Docker update also serves the iPhone and iPad home-screen app.

- In Admin, search for **My Music** or go to **Users → Details → Save playlist music on jPlay**. Choose **Allow and keep My Music on Docker**, **Block new saves** or **Server default** per account. Explicit blocks override global saving. Existing files remain playable.
- With automatic server work enabled, Docker prepares available saved songs and playlists for allowed accounts even after the browser closes. Synced devices can stream these files while connected. Storage limits apply. Device-local imports stay private.
- One Admin search bar finds settings across sections and filters users or log events.
- My Music shows the profile icon and name below the heading. The sharing link sits beside the rename and download controls.
- Starting and switching tracks updates fewer rows in long queues. The Your sound spectrum blends adjacent colors more evenly.
- Radio directory requests share pending work and recover from failed mirrors. Queue repair can use the listener’s authorized YouTube backup catalog. Uncached tracks still depend on source availability and network speed.

# jPlay 0.20.165 for Android, Windows and Docker

Update Docker first if you use a linked library. Android uses version code 223. The Docker package also updates the iPhone and iPad home-screen app.

- Customize Discovery filters genres faster, remembers collapsed groups and saves slider changes without writing on every step. Artist searches reuse recent results and ignore late replies.
- Shuffle now switches on and off across linked devices. Use Reshuffle upcoming songs for a new order. Repeat syncs too, while volume stays local.
- Selecting an earlier queue entry with shuffle off plays forward from that song again. Android Auto follows the same rule.
- Ready files start on the press. Linked HTTPS browsers can replay recently loaded songs after checking access. Uncached songs still depend on the source and network.
- My Music adds profile controls and folder import in supported browsers. Share a playlist by link, update the shared copy or revoke it. Local audio files stay private.
- Your sound has a continuous gradient. The taste map is taller, desktop player controls are closer together, and the Docker admin panel uses section navigation.
- The installed iPhone and iPad web app supports an edge swipe and a keyboard shortcut for Back.

# jPlay 0.20.164 for Android, Windows and Docker

Update Docker first if you use a paired server. Android uses version code 222.

- Playlist is now My Music. Import audio files into the My Music playlist, or select a music folder on Windows and Android. Repeated imports append new songs in order.
- On Docker web, including iPhone and iPad, imported audio stays in that browser's local storage. Keep the originals and import them on each device where you want to listen.
- The empty desktop player now has a centered Play button and a shortcut to search. On Windows, Play becomes available when a song in the queue is ready.
- Search shows matching songs as each source answers. Repeated searches share work, and editing your query cancels outdated requests.
- Paired Android searches can reach the server while syncing or filling the queue. Android Auto starts longer searches sooner and handles spoken artist, album and lyrics requests more precisely.
- Android and Android Auto reuse the prepared stream when you skip. Windows and web start a ready song on the press and keep its existing preload.
- iPhone and iPad can jump to a buffered song in the same playlist. Songs that still need a source or a download can take longer to start.

# jPlay 0.20.163 for Android, Windows and Docker

- Click the My Algorithm or Settings title to return to its default view. The category row scrolls on smaller screens.
- Playlist replaces the Saved tab. On desktop, both page titles, Radio and Playlist line up with the jPlay logo. The Radio subtitle sits below the title.
- Explore the simplified taste map alongside your listening overview on desktop. Song details, the genre guide and recent plays are available on demand.
- In My Algorithm, open the profile options and choose Refresh sync code to replace old codes and sign out other devices on this server. Sign out everywhere also disconnects this device. Set up a login and password before signing out everywhere. Update your jPlay server first.
- Reset device volume to 100%. Boost quiet audio to 200% on supported playback paths. Choosing an equalizer or Solfeggio preset activates it. Direct browser playback remains limited to normal volume.
- Android can prepare the first public search match and use the server that returned it. Linked phones still prefer their own server. A cold request can take several seconds or fail if a provider declines it.
- Keep byte ranges on the same audio stream while a download finishes. If playback switches to a cached copy after an error, keep the position for that song only.

# jPlay 0.20.162 for Android

- Prepare the phone's public stream helper before a selection. This loads the playback tools without requesting music. Unlinked phones can reuse the helper between songs.
- Keep paired Docker playback first. Skip background helper startup on paired phones and during provider cooldowns. Slow public lookups hand off to the existing fallback after 3.5 seconds. Connection and buffering time can still vary.
- The Android version code is 220. Windows and Docker remain on [0.20.161](https://github.com/jyoung2000/iPlay/releases/tag/v0.20.161).

# jPlay 0.20.161 for Android, Windows and Docker

Update Docker first. Android uses version code 219.

- Docker keeps its public YouTube resolver ready between requests. The progressive playback path skips unneeded streaming playlists and shares lookups across matching YouTube and YouTube Music links.
- Windows sends preload hints to the signed-in server and gives playback priority over optional full-song analysis. When a renderer stops unexpectedly, jPlay can resume the same active track from a saved position. Paused tracks stay paused.
- A new, uncached track can still take time to start when the source or connection is slow.

# jPlay 0.20.160 for Android, Windows and Docker

Update Docker first. Android uses version code 218.

- A new song starts at the beginning, even when another device left a paused song waiting to resume. Returning to that same song still restores its position.
- jPlay reuses queue matches when you switch songs and checks for a local copy in the playback path. Android prepares the next stream in order. Windows checks the signed-in Docker server for YouTube playback before falling back to a direct connection. Docker and Android limit background requests for YouTube and YouTube Music. First playback still depends on the connection and provider availability.
- My Algorithm brings the profile, sync code, listening time, songs and artists together. With automatic sync and preload on, Android primes a ready server track and leaves bulk work on Docker while the queue is filling. Search, recommendation controls and detailed data expand when needed. Fixed-size profile icons keep their PNG or JPEG format.
- Your sound uses the same percentages and colors for the spectrum and its labels. Each play with known genres counts once, shared across those genres. Scrub through the last 16 classified plays in the listening timeline.
- Radio, My Algorithm, Settings and Admin use desktop and tablet layouts in the browser. Listing controls are circular, cover controls are white, genre labels wrap and the three discovery sliders line up after Reset.
- Settings groups controls by task. Search opens the matching section, and the DJ crossfade switch keeps its intensity when turned off.
- Quick picks and New from artists keep their placeholders while results load.

# jPlay 0.20.159 for Android, Windows and Docker

Update Docker first. Android uses version code 217.

- jPlay can prepare the first YouTube or YouTube Music track before you press play on an ordered queue with preloading enabled. Matching public watch links share lookups. A cold stream still needs a network connection and a provider response.
- Android keeps a pending first-track request when you tap early and remembers short YouTube challenge and quota pauses across restarts. Android Auto adds **Go to album** for the current song. The host may place this in the overflow menu.
- Split catalog searches favor idle authorized accounts. Shared provider cooldowns apply across the project. The existing jplay.jymedia.cc fallback can recover eligible public links when direct playback fails. Set JPLAY_HOSTED_FALLBACK=0 on Docker to disable it.
- Docker/web moves account access into Settings and removes the preloaded counter from the header. Supported browser media controls include forward and backward seeking.
- The Apple companion source includes an interactive iOS and iPadOS 17 widget, a ready-queue shortcut in CarPlay, repeat modes and 15-second skips. These require a signed Apple build. No iOS binary is included.

# jPlay 0.20.158 for Android, Windows and Docker

Update Docker first. Android uses version code 216.

- When a direct search is refused, YouTube and YouTube Music can use the public catalog. Force refresh checks the shared catalog once and reports it separately from playback.
- Android, Windows and the local Docker Compose setup can use jplay.jymedia.cc as a backup. Public search terms and YouTube watch links go to the service with a separate guest session. Docker operators can set JPLAY_HOSTED_FALLBACK=0 to disable this on the server.
- Playback keeps an active stream when the background file download fails. The player can prepare the next stream in queue order.

# jPlay 0.20.157 for Android, Windows and Docker

Update Docker first. Android uses version code 215.

- Docker can stream a newly selected audio link again. An unrelated queue variable was causing HTTP 400 errors before playback began. Windows and Docker check for a ready local copy before contacting the source.
- Windows opens Google consent in your regular browser. Sign in to your jPlay server profile first. Google account linking requires OAuth on the server.
- YouTube and YouTube Music share a five-minute pause after a verification challenge or rate limit. Prepared audio stays available. A Data API key or linked Google account can help catalog searches. YouTube still controls playback availability.
- Synced tracks with a missing source label now display a fallback label and keep the player usable.

# jPlay 0.20.156 for Android, Windows and Docker

Update Docker first, then update the apps. The server keeps existing libraries and pairing codes. Android version code 214 and both Windows packages use the existing release signing keys.

- Discover skips songs in your listening history, even with shuffle off. New picks use your taste and listening mood. A manual selection, Back, or a saved playlist can still replay a song.
- Upcoming songs keep their queue order. When an earlier song is unavailable, playback can continue from a ready song and return to missed music.
- Sign in to the same jPlay server with your name or email and password. Your account carries progress, queue, listening history, radio filters, algorithm profiles, EQ and listening settings. Volume stays on each device. Local guest libraries stay separate from password sign-ins.
- YouTube and YouTube Music work without an API key. Searches pause after rate limits. In **YouTube search backup**, add a personal Data API key or opt in to use a Google account connected on Docker for public catalog searches. A key takes priority. Device sign-in cookies stay on that device.
- This update includes the catalog recovery and account health changes from 0.20.155 and the mobile refresh and queue controls from 0.20.154.

Use HTTPS for connections between devices. Windows also accepts a server on its own loopback address. Google sign-in requires the server's OAuth configuration. A search backup supplies metadata. It cannot guarantee playback of an unavailable track or eliminate upstream service limits.

Choose the ARM64 APK for most Android phones or the universal APK for x86_64 emulators. Choose the Windows setup EXE for a regular installation or the portable EXE to run without installing. The Docker ZIP includes the image, instructions and Unraid scripts. Verify downloads against SHA256SUMS.txt.

# jPlay 0.20.153 for Android and Docker

- Linked Android phones can now send missing queue tracks to their own jPlay library over an unmetered connection. Enable automatic sync and preloading. The server handles the main workload.
- Choose a personal Google account under **Settings → Listening history → Import from YouTube Music**. The administrator configures the Google client once. You can select playlists and likes individually or together. Listening history uses a separate Google Takeout export.
- Now Playing, Radio and Saved show larger artwork and switch from Play to Pause as playback changes. Queue rows omit starting-song and listening-mood labels.
- Quick picks and New from favorite artists reserve their space while loading and have centered refresh controls.
- On Android, App updates comes before a more compact profile. Recent server availability hints expire on cold start.
- Use the HTTPS site for Google sign-in and iPhone or iPad Home Screen installation. Native CarPlay requires an approved, signed iPhone app.

Update both the server and the APK for two-way queue transfers. The installer keeps the previous server container and data directory.

# jPlay Docker 0.20.152

- Add jPlay to the Home Screen on iPhone and iPad. Open the HTTPS site in Safari and see **Settings → Add to Home Screen**.
- Linked browsers recheck Docker files on wake and reconnect. Expired lookups, rejected matches and previous playheads can no longer override the linked session during startup.
- Docker checks alternate URLs for the same recording and updates linked devices when a file arrives. The server log distinguishes Android cache probes from browser playback failures.
- Apple playback checks for stalls after each track change. A confirmed missing file gets a fresh lookup.
- The [native iOS source project](https://github.com/jyoung2000/iPlay/tree/docker-v0.20.152/discovery-demo/ios) adds ordered playback and a CarPlay scene for signed-in libraries. Building for CarPlay requires Xcode, a signed iPhone app and [approval from Apple](https://developer.apple.com/documentation/carplay/preparing-your-ios-app-for-carplay-development). No iOS binary is included.

This Docker update works with the Android 0.20.151 APK. The installer retains the previous container and data directory.

# jPlay 0.20.151 for Android and Docker

- Play requests take priority over background searches. A slow provider leaves time for alternatives, and a transient lookup failure gets one automatic retry.
- Search handles Apple Music collaborations with several artists in one credit. Docker checks for an alternate recording when a source fails and keeps the song in its queue position.
- Docker counts verified files consistently in the queue and sidebar. Guests start with available shared songs. Clearing a Docker queue starts a new search with the current listening preferences.
- Docker combines identical public catalog requests across listeners and reserves capacity for playback. Buffering and pauses are reported separately.

Android version code 210. Choose ARM64 for a 64-bit ARM phone or universal for ARM64 and x86_64. Windows remains on 0.20.146.

For Docker, extract the ZIP and follow the included README. Keep Safari open for automatic playback on iPad. Source availability still depends on the provider.

# jPlay 0.20.150 for Android and Docker

- Now playing keeps its order as songs load. The player prepares upcoming songs from the current position and skips unavailable sources without moving the rows.
- Android and Docker recognize files supplied by the other device. Docker spaces out failed background requests and browser tabs share the catalog allowance.
- Guest Quick picks, New from favorite artists and Discover start from shared files that Docker confirms are available.
- In Settings, Import from YouTube Music sits between Listening history and Import listening history. Choose the saved playlists and likes to add.

Android version code 209. Choose ARM64 for a 64-bit ARM phone or universal for ARM64 and x86_64. Windows remains on 0.20.146.

For Docker, extract the Docker ZIP and follow the included README. The package contains the image archive and Unraid installer. Keep Safari open during automatic playback on iPad.

# jPlay 0.20.148 for Android and Docker

- Linked devices keep the phone's queue order while Docker preloads upcoming songs. Library, profile and cache changes can sync even when the queue stays the same.
- On iPad, a single ready song starts directly from a tap. If a lookup times out, the player can advance past an unavailable row without reordering the queue.
- Docker spaces out catalog requests and skips device-only links in cache requests.
- In Settings, choose Import from YouTube Music to save selected playlists and Liked Music. You can choose separately whether likes influence recommendations. Google sign-in requires server configuration.

Android version code 208. Choose ARM64 for a 64-bit ARM phone or universal for ARM64 and x86_64. Windows remains on 0.20.146.

For Docker, extract the Docker ZIP and follow the included README. The package contains the image archive and Unraid installer.

# jPlay 0.20.147 for Android and Docker

- In Settings, choose Import from YouTube Music to select a Google account, save playlists and use liked music for recommendations. Add a playlist from another channel by link or import recent listening history from Google Takeout.
- Android Auto keeps the shared shuffle order and skips songs already heard when you switch between the car, phone and Docker. A refresh preserves the current song, playback position and pause state.
- Play Queue starts with the first ready, unheard song in the shared shuffle. You can still select a specific song to play it again.
- A delayed discovery result no longer overwrites newer queue edits. Android retries temporary sync failures and reloads the queue after a missed reply.
- The queue now stays in place after an hour of inactivity by default. If you enabled automatic clearing, your setting is respected and shuffle still remembers which songs played.
- When all playable songs have been heard, discovery retries with new picks. Fresh arrivals can reach Android Auto even when the first 500 rows have already played.

Android version code 207. Choose ARM64 for a 64-bit ARM phone or the universal APK for ARM64 and x86_64. Windows remains on 0.20.146.

# jPlay 0.20.146 for Android, Windows and Docker

- Devices linked with the same sync code now reconcile queue changes independently of settings conflicts. Android restores additions, removals, clears and shuffles after switching between the app and Android Auto.
- Switching songs avoids a second sync caused by changing preload priorities. Docker reuses recording matches while checking that cached files still exist.
- Returning guests can recover shared, playable songs without losing their own selections. Safari has an additional recovery path for playback stuck at 0:00. Settings → Live logs includes a playback report.
- Apple Check reports include a short run code. Server operators can opt into a read-only diagnostic connection for guest sessions, browser and device types, linked clients and recent playback events.

# jPlay 0.20.145 for Android, Windows and Docker

- Linked Android and Docker clients now send play, add, clear and shuffle changes immediately when automatic sync is on. The regular one-minute sync still catches missed updates.
- Clearing the linked queue stops playback and clears its resume position. Reconnecting a device with an older copy no longer brings the cleared songs back. Saved playlists and history stay intact.
- Safari can start playback as soon as the first audio segments are available. Guest sessions can retry playback after a failed start.
- In Docker, open **Admin → User logs → Apple checks** to review silent playback checks from guests and accounts. The log shows time in the background, playback progress, track transitions and media errors.

# jPlay 0.20.144 for Android, Windows and Docker

- Android, Android Auto and Windows now open the app files for the installed version. They bypass old page caches and retry failed startup files once.
- Docker browsers check the app build and active session when returning to a tab. A broken page can retry using fresh asset URLs. Playback and open forms are protected during ordinary updates. Signing in or out invalidates the previous session in other tabs.
- Damaged catalog entries and analysis vectors are ignored. A failed cache read no longer prevents a saved library from opening. Expired search and artist pages are no longer shown when a refresh fails.
- No reset of playlists, taste settings, listening history or downloaded music is required.

# jPlay 0.20.143 for Android, Windows and Docker

- On iPhone and iPad, Docker can send up to 24 consecutive ready songs through one native Safari playlist. The player uses each song's encoded duration to track position. If the playlist cannot open, jPlay retries the individual local file.
- Open /apple-check on the Docker site to test locked-screen playback with three silent sections. The check runs only when you tap Run.
- If YouTube Music refuses a search, Docker backs off and the player prioritizes the matching public YouTube link. A catalog result alone does not mark a song as loaded.
- The Android and Windows builds include the updated player and catalog code. Native playback remains on each platform's existing engine.

# jPlay 0.20.142 for Android, Windows and Docker

- On a phone or tablet, tapping a ready song starts the player directly. A previous failed lookup no longer hides a newly available file. The player checks that playback actually advances and retries a stalled start.
- Docker guests can play shared starter songs even when the private download workers are busy. Idle browser tabs release capacity sooner.
- When a selected recording or the first idle queue entry is missing, jPlay checks YouTube Music and the configured public YouTube catalog for official links. Search results stay separate from playable files in your library.
- Browsers pause catalog requests when the server asks them to slow down. Radio stops polling for an Android Auto session in idle browser tabs.

# jPlay 0.20.141 for Android, Windows and Docker

- On Android browsers, iPhone, iPad and desktop, the player retries a stalled or busy queue file. Docker checks the first row before the rotating cache scan and gives playback priority over background preparation.
- Sync reuses unchanged library records and lets controls take priority over background updates. Find similar can wait for an active discovery to finish. Radio resumes interrupted browser audio on a tap and explains when audio permission is needed.
- In Safari, tap Download MP3 when your file is ready. Share or save to Files is available where the browser supports file sharing. Canceling leaves the song unsaved.
- Docker checks for exact YouTube and YouTube Music recording IDs in your connected library before falling back to catalog matching. Linked Android devices can use a verified match even when the original queue row came from another catalog.
- In Admin → User logs, Copy to clipboard copies all pages matching your filters. Export JSON remains available.

# jPlay 0.20.140 for Android, Windows and Docker

- Discover and Radio share a centered timeline and playback controls on desktop and tablet. The current song and source stay together. The right side shows the next song or station and its controls.
- Safari guests can recover from a missed starter queue. Queue refreshes no longer stack up during a slow response. iPad desktop mode and iPhone use the Apple-compatible audio route, and tapping a paused or blocked selection again retries playback.
- Admin → User logs shows recent browser, linked device and server events. Filter by user or guest, time and event, then export the matching history to JSON. Reporting starts with this update. Docker retains up to 24 hours and 100,000 events. Linked devices report during automatic sync.
- If a recording is unavailable, jPlay offers external YouTube and YouTube Music links. Known recordings open directly. Other links search for the artist and title.

# jPlay 0.20.139 for Android, Windows and Docker

- Linked Android and Docker queues keep the same row numbers even when different songs finish preloading. Explicit shuffles sync with the library, including while paused.
- Docker admins can share a starter queue and two grids of ready songs under Admin → Guest listening. Guests start with a blank taste profile and keep their own saved songs and settings in their browser.
- Favorite artist cards show known release years. Unavailable songs offer searches in YouTube Music and YouTube.
- Radio tracks the audio you hear behind live. Desktop and tablet players use the available width for titles and controls.

# jPlay 0.20.138 for Android, Windows and Docker

- Android and Windows now show your name, icon and live preload count in Settings → Profile. Docker keeps its existing layout.
- Android can copy saved music to a private linked Docker library. Go to Settings → Profile → Music on Docker. The copy uses files already on Docker first and sends supported files held on the phone. You can retry after an interruption. Automatic sync and preloading can stay off.
- Docker admins can open Admin → Users → Details and allow one library to save music while keeping the global switch off. Existing saved files stay in place when access is turned off.
- Android handles discovery, sync and long copies on separate workers. Live logs separate copy progress and engine timeouts from server errors.

Update both Android and Docker for private library copying. Unavailable tracks and imported local files are excluded from the copy.

# jPlay 0.20.137 for Android, Windows and Docker

- Radio on Docker uses your existing jPlay session to browse and search the station directory. Guests can browse without creating an account.
- Starred stations, saved places and radio filters sync between devices linked to the same library. Update both the Docker server and your apps to use radio sync.
- Radio keeps matching call signs and dial frequencies when a station uses a different display name. Matching iHeart stations can still appear if the main directory is unavailable.
- The queue keeps overlapping Quick Picks and favorite-artist selections in their original positions. Docker can match another provider’s copy already held in your library. A missing source stays eligible for retry.
- Live logs now identify which part of the app reported an error while leaving out personal search terms.
- Docker gives Google sign-in refresh, YouTube search and video details separate time limits to prevent slow sign-in from cutting searches short.
- When Discover is idle, Docker can start with a song already in its cache. Background preloads share a retry timer for unavailable sources, so other songs get a turn. Press Play to retry a song immediately.

# jPlay 0.20.132 for Android, Windows and Docker

- Use the download button in the Now playing header to save a ZIP of available MP3s in queue order. The button on a song saves one MP3. If tracks are missing, the export reports the gaps and keeps the original numbering.
- Docker exports use audio already stored for your library. Android and Windows export local audio. For a track that only streams from Docker, use the Docker browser to export it or save it offline first. Export only music you have permission to copy.
- An admin can enable shared public YouTube searches with a YouTube Data API v3 key. Guests and account holders can then opt into remixes, mashups and other versions in Settings → Discovery. The key stays on the server. Personal Google sign-ins remain private.
- A browser linked by sync code can now keep its queue preloading while the phone is away. The server still respects sync and preload preferences.

# jPlay 0.20.131 for Android, Windows and Docker

- Queue preparation now includes starting songs and follows playback order. A failed link can yield to an alternate while later tracks continue loading. An active signed-in browser can keep its private queue loading when its linked phone is idle, subject to sync and preload settings.
- A linked Android player and Android Auto can stream confirmed Docker cache hits without automatically saving a second copy on the phone. Manual offline downloads remain available.
- Quick picks and New from favorite artists share a coordinated first load. Short queues can use additional catalog suggestions to fill both grids without repeating a song.
- Docker’s YouTube settings now use an account-specific Google sign-in popup with a same-tab fallback. A server admin must configure Google OAuth. Google sign-in provides read-only metadata access.
- Copy Live logs or the displayed Admin preload activity with one click. Admin logs include successful Android file and range transfers.
- Docker adds browser security headers, validates outgoing provider addresses, isolates media helper settings and filters download diagnostics.

Use the matching Docker update for the new queue scheduler and transfer reporting. Source availability and configured storage limits still affect how many songs can be prepared.

# jPlay 0.20.130 for Android, Windows and Docker

- Continue a listening session on another linked device. The player restores the track, position, shuffle, repeat and queue order paused. Press Play to take over. A guest or a device with automatic sync off keeps its local resume point for two hours.
- Linked Android and Android Auto can use prepared Docker audio and offload queue preparation and discovery. The phone can fall back to local processing. A blue play button can indicate a verified stream. The status distinguishes Docker from a local file.
- Queue rows renumber as songs leave. Idle preloading prioritizes the first visible track. Quick picks and New from favorite artists stay separate and can fill gaps as more eligible songs arrive.
- Docker admins can choose up to 100 GB and All songs, browse mounted queue folders and see volume use. Changes to the queue folder take effect after a container restart. The Tower upgrade enables 100 GB and All songs once, retaining custom user and guest quotas.
- Admin sign-in is at the bottom of Settings. The account modal opens the profile directly.

Install the matching Docker update for playback handoff. Keep a separate backup of the persistent data directory before upgrading.

# jPlay 0.20.129 for Android, Windows and Docker

- Open Profile in Settings or tap your name or icon to edit a linked profile. The main taste tab is now Algorithm. The Android download button hides after linking.
- Automatic sync continues during discovery. Large listening histories restore in batches. Android checks for ready Docker audio before starting another lookup.
- Docker keeps unplayed queue files when space runs low. Removing a song releases its queue copy. Playback and skips make space available when needed. The default preparation plan covers the full queue. Concurrent transfers can finish out of order.
- Admin controls shared or separate discovery storage, guest and account limits, saved playlist access and queue compression. Playlist storage starts with admins only. Choose Original or Lossless for unchanged audio samples, or Balanced or Compact for smaller AAC files.
- Live logs keep the last 24 hours. Discovery reports rate limits, denied requests, network problems and other failures separately. Admin can review earlier preload activity and see approximate locations from verified proxy connections.
- Docker supports alternate versions from artist-credited public catalog listings. Linked YouTube metadata settings survive restarts. The iPhone browser player reuses its audio session for track changes, including shuffle and repeat. Background playback depends on iOS and browser media policies.
- Install the matching Docker update for server features. Keep the existing /data volume.

# jPlay 0.20.128 for Android, Windows and Docker

- Saved now places the playlist picker beside a full-height song queue with track numbers, durations and the same layout as Discover. Phones and short windows keep one scrolling page.
- Linked libraries sync every minute while jPlay is active. In Settings, each device can turn off automatic sync and use Sync now. Queue changes and listening settings sync sooner when discovery is idle.
- Shared settings now include queue auto-clear, sound matching, EQ and mixing. Independent edits on two devices merge, and changes to the same setting can be reviewed in Settings.
- Docker accounts can change display name, password, optional email and profile icon in Account settings. PNG, JPG and JPEG uploads appear on linked Android phones after sync. The redesigned Admin page shows account activity, taste, recent and total transfer usage, and last connection details.
- Install the matching Docker update to use the new server features. Existing links and profiles continue to use the same data directory.

# jPlay 0.20.127 for Android and Windows

- Quick Picks and New from favorite artists appear together when enough songs are available. The grids use different recordings and refresh independently.
- Under Settings → Discovery, turn off Auto-clear the queue after 60 minutes to keep your place between listening sessions. Manual clearing still works.
- With the updated jPlay Docker server, choose Settings → Generate Android code and enter it on your phone under Settings → Accept sync code. The phone remembers the link and syncs your queue, playlists and listening preferences.
- Android can stream a preloaded song from Docker while the full file downloads. Playback checks the phone first and falls back to the usual source if the server is unavailable.
- Updated account settings group profile, password, linking, sync status and data export controls.

Use the ARM64 APK for most Android phones or the universal APK for ARM64 and x86-64. Windows x64 users can choose the installer or the portable app.

# jPlay 0.20.126 for Android

- **Full songs only**: Docker, Windows and Android never substitute a 30-second catalogue preview; queue and player show the full recording's time.
- **Faster Docker playback**: songs stream from their source and start playing while yt-dlp downloads the full file.
- **New from favorite artists** spreads the grid across artists (at most three songs per artist) instead of filling all nine with one artist.
- **Quick picks and New from favorite artists refresh only when you press Refresh**, leaving download slots for the now-playing queue.
- **Sync-code password**: set a password for a sync-code-only account in Settings and sign in on any browser with the sync code and password.
- **Redesigned account settings** with profile, sync-code password, Android link, and data cards.

# jPlay 0.20.125 for Android

- **New from favorite artists** fills all nine tiles in one painted batch. When favorite releases are sparse or a catalog check times out, the empty tiles are filled with unheard queue discoveries and labelled **New to you** instead of settling on two tiles.
- **Account display name**: Docker accounts can change their display name in **Settings → jPlay account**; it persists on the server and updates the signed-in name after reload and on other devices.
- Includes the 0.20.124 sync-code generation buttons, Docker live blue play buttons, fresh-start popular music, Quick picks/artist grid split, ten Docker download slots, and Settings Android app download.

# jPlay 0.20.124 for Android

- **Sync codes can now be generated from either side.** Android's **Settings → Generate sync code** creates a private library if needed and shows the phone's persistent code for jPlay on Docker or Windows (**Settings → Link to Android**); Docker's guest **Settings → Generate Android code** creates a five-minute code for Android's **Accept sync code**.
- Android **Settings → Accept sync code** lets the phone take the one-time sync code from jPlay on Docker or your account (with the server address) to sync playlists, queue, mood and listening data. The connected view still shows the phone's own persistent sync code for linking a PC or browser.
- **Docker live play buttons**: Play buttons turn blue as songs finish downloading without a reload, including songs finished by the server's shared cache worker.
- A fresh app with no starting song, starred artist, taste or history no longer shows “Nothing to go on yet”. **Find new music** loads at least fifty songs from random popular public-catalog charts and adds new songs on later presses.
- **Quick picks** and **New from favorite artists** split the queue instead of showing the same songs twice; saved playlist and searched picks stay in Quick picks.
- **Docker**: a session can download up to 10 songs at once (10 shared slots), Settings adds a **Download Android app** button that resolves the latest universal APK from GitHub, and the web UI carries the same quick-pick, sync-code and settings improvements.
- Additional queue, playback, discovery and settings fixes from the 0.20.116–0.20.123 development builds are included.

Android version code 184. Choose ARM64 for most phones or universal for ARM64 and x86_64. The latest [Windows build is 0.20.114](https://github.com/jyoung2000/iPlay/releases/tag/v0.20.114).

# jPlay 0.20.115 for Android

- Shuffle immediately redraws the unplayed queue while the current song keeps playing. Songs you chose to play next keep their order.
- Tap a search result, Quick Pick or starred release to queue it next. When the queue is idle, the selected song starts at the top.
- Android Auto now has Quick Picks and New from starred artists under Library. Refresh each list independently.
- Playback tries another source when a lookup stalls and retries a temporary service error once. Android can now pick up a song link that arrives before the player reports it is waiting.
- The pencil beside Play lets you rename a saved playlist.

Android version code 178. Choose ARM64 for most phones or universal for ARM64 and x86_64. The latest [Windows build is 0.20.114](https://github.com/jyoung2000/iPlay/releases/tag/v0.20.114).

# jPlay 0.20.114 for Android and Windows

- **Quick Picks** mixes one or two unheard discoveries into your playlist picks when they match your taste and listening mood. Look for the New badge. Songs you hid, disliked, played, or already saved are excluded from the discovery slots.
- **New from starred artists** checks up to nine artists per refresh. Each artist gets a turn before repeats, even when one artist just released an entire album.
- **Listening taste** uses feedback from your current session, recent plays, and longer listening history. Quick Picks scores songs without changing the queue or the current mood.
- **App updates** checks GitHub’s latest stable release separately if the release list fails or shows no upgrade. The app now tells you which version is installed and whether a compatible update is available.

Android version code 177. Choose ARM64 for most Android phones or universal for ARM64 and x86_64. Windows x64 includes setup and portable editions. Windows may display a SmartScreen prompt for the project's self-signed certificate.

# jPlay 0.20.113 for Android and Windows

- **Quick Picks** puts songs from your saved playlists alongside a separate grid of new music from starred artists. Refresh either grid independently. Tap a song to play it at the top of the queue.
- **Discovery** improves song and artist matching, genre recognition, and listening moods. It can find music even with a full restored queue. Reset all three discovery sliders with one button.
- **Listening sessions** refresh the queue after an hour of inactivity. Active playback keeps the session going.
- **Saved playlists** support search by name, genre, or subgenre. Long press a playlist to rename or delete it.
- **Android Auto** adds seven-day History and Controls for listening mood, discovery sliders, and the queue. Phone playback shares the car media session.
- **Android updates** pause discovery and music downloads while the update downloads.

Android version code 176. Choose ARM64 for most Android phones or universal for ARM64 and x86_64. On Windows x64, choose setup to install jPlay or portable to run without installing. Windows may display a SmartScreen prompt because the builds use the project's self-signed certificate.

# jPlay 0.20.112 for Android and Windows

- **History** now shows a Play icon in place of the Replay text. Tap the icon or the song listing to play a recent song, even if it has left the queue.
- **Discovery** reconnects to running searches and checks for unfinished Android searches before filling the queue. If a search has expired, you can start another one. Stop stays available during recovery.
- **Queue and shuffle** keep newer queue entries during discovery previews and keep Android and Android Auto in sync as you move through a shuffled queue.
- **Playback and diagnostics** improve access to cached Android audio and show more detail about discovery progress, skipped searches and playback waits in the live log.

Android version code 175. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. On Windows x64, choose setup to install jPlay or portable to run without installing. The Windows builds use the project's self-signed certificate, so Windows may display a SmartScreen prompt.

# jPlay 0.20.111 for Android and Windows

- **Queue controls** appear together when you open Now playing, including History, Play and Folder.
- **Discovery** keeps searching through song changes and blocks competing searches and queue replacements. Press Stop beside Find to cancel in-flight requests and pause automatic queue filling. Start a new search to resume.
- **Windows preloading** is off by default. Enable **Preload music in the background** in Settings to prepare upcoming tracks automatically. Playback and manual downloads remain available.
- **Live logs** in Settings show the last 200 session events. Export them as JSON or copy a report and open ChatGPT Codex. On Windows, you can also submit a task directly after signing in with the npm Codex CLI and entering your Codex Cloud environment ID.

Android version code 174. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. On Windows x64, choose setup to install jPlay or portable to run without installing. The Windows builds use the project's self-signed certificate, so Windows may display a SmartScreen prompt.

# jPlay 0.20.110 for Android and Windows

- **Queue controls** — The seven-day History clock button sits beside Play, Download and Folder in the now playing queue. The shuffle-off control is now an icon without visible text. Both controls remain labeled for accessibility.
- **Layout** — The queue toolbar keeps all six touch-sized buttons on one row at 320-pixel phone width.

Android version code 173. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. On Windows x64, choose setup to install jPlay or portable to run without installing. The Windows builds use the project's self-signed certificate, so Windows may display a SmartScreen prompt.

# jPlay 0.20.109 for Android and Windows

- **Listening history** — Open History · 7 days in the Now playing queue to see recent plays, including repeats. Songs still in the queue have artwork and a Replay button. The log holds up to 5,000 entries, subject to available storage.
- **Shuffle** — Press Shuffle again to change upcoming songs without interrupting the current song or restarting the round. Use Turn off shuffle in the queue or Android Auto controls to return to regular playback.
- **Discovery** — Song-level genre evidence takes priority over weaker artist tags. Subgenre matching now uses the original provider label where available. The Newer ranking bonus follows the slider more gradually. Tune discovery explains the controls and can center all three sliders.
- **Recovery and controls** — Recover pending discovery slider changes, keep the shuffle order across restarts and save playback position more frequently. Active blue controls use white icons.
- **Mobile data** — Includes the 0.20.108 changes to shorten stalled metadata requests and move past stalled anonymous YouTube transfers on metered networks.

Android version code 172. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. On Windows x64, choose setup to install jPlay or portable to run without installing. The Windows builds use the project's self-signed certificate, so Windows may display a SmartScreen prompt.

# jPlay 0.20.108 — local LTE/data performance candidate (not published)

- **MOBILE-SPEED-001:** on a metered connection, metadata calls default to an 18-second deadline and one retry rather than waiting for multiple 30-second timeouts. Explicit caller deadlines/retries win; audio and full-song transfers never use this metadata rule. The Find button checks the current network too. It asks small catalogue sources before larger YouTube Music sources for its provisional first wave; all sources still run and the final ordering/ranking is unchanged.
- The Android downloader on a metered connection limits yt-dlp to a 15-second *socket inactivity* timeout and two network retries. Anonymous YouTube attempts with no new audio percentage for 75 seconds yield to the next client or song; every increase in download progress resets that clock. There is **no whole-song duration limit**, and unmetered Wi-Fi/unknown networks and signed-in runs retain their defaults. Jobs converting or already 100% downloaded are exempt.
- **Measured, with caveats:** on a shaped 15 Mbps-down / 6 Mbps-up, 60–120 ms-RTT emulator connection, source gathering took 73.4→58.2 seconds and metadata enrichment 88.2→69.5 seconds with 184 candidates each, but the full batch was ~180 seconds in both runs. A stalled anonymous YouTube attempt yielded after 75 seconds, versus 165–213 seconds before. An 11.5 MB whole Archive.org song completed in 51 seconds on metered Wi-Fi; a 2.5 MB YouTube song completed in 30 seconds. The emulator's cellular route also hit YouTube bot checks and a failed Archive.org request; those upstream failures are **not** fixed by this change. Do not claim overall queue or playback is faster in every LTE condition.
- Tests: TypeScript; 4,345 web tests passed (one load-sensitive full-suite timeout passed alone, 4/4); Android JVM 718/0/0; Windows node 144/144. Android version code 171. The signed universal/ARM64 APKs and Windows setup/portable builds are in `Documents/Airwave/jPlay 0.20.108 local/`; **not published** pending the owner's choice.

# jPlay 0.20.107 for Android and Windows

- **Discovery, downloads and preloading carry on with the phone off** (PHONE-OFF-001, owner: "ensure songs can be discovered, downloaded, and preloaded with the phone off"). Measured first on the emulator with the display off and the device forced into deep Doze: the hidden service kept finding and downloading (0 → 50 → 140 queue rows over six minutes, transfers completing, Doze held the whole time). Three things a real phone adds are now covered:
  - **Battery optimisation.** Samsung-style battery management stops a hidden service it deems idle unless the app is exempt. On the first play, after the notification permission is settled, jPlay asks once with Android's own "Let app always run in background?" dialog. Allow once and it stays; Deny and jPlay never asks again (Settings › Apps can change it later).
  - **Wi-Fi.** The service holds a Wi-Fi lock while it works so Wi-Fi is not powered down under the transfers with the screen off.
  - **Time.** One stretch of hidden work was capped at 45 minutes, and once the cap expired nothing restarted until the app was opened. On a slow or throttled network 100 songs take longer than that. The cap is now two hours (Android's own six-hours-a-day limit still applies).
- The first-play asks (notifications, battery) now hang off the native engine's own "playing" state; the page's media snapshot no longer carried it, so on the native player neither dialog had a trigger.
- Verified: Android JVM 716 tests (`PhoneOffTest` new), Windows node 144, both APKs signed with the 0.20.106 certificate, web bundle byte-identical to 0.20.106 (no web change). On the emulator: the dialog appeared once on first play and never again; Allow put the app on the device-idle whitelist; `WifiLock{jPlay:MusicWork type=4}` and the partial wake lock were held while the service worked.
- Not verified: a physical phone or an OEM battery manager; the emulator cannot show those. Download failures in today's runs were YouTube's "confirm you're not a bot" throttling of the emulator's address, equally with the screen on.
- Android version code 170.

# jPlay 0.20.106 for Android and Windows

- **A download that has started is never cancelled by a change of the queue** (DL-KEEP-RUNNING-001, owner: "ensure the queue can't cancel when downloading music"). Before, pressing Clear, a refresh, a saved list taking the queue, or a later fill phase dropping a heard row told the shell a new wanted list, and every background transfer missing from it was killed mid-stream — a ring at 80% snapped back to grey and the bytes were thrown away. Now only *queued* work that nobody wants any more is dropped; a transfer whose bytes are arriving finishes, and its file is simply the first to be evicted when the cache next needs room. The same rule on Android (`Downloads.kt`, `DownloadSelection.dropsOnListChange`) and Windows (`downloads.cjs`).
- The web preloader keeps a running transfer in the list it sends the shell until that transfer ends, so neither shell sees an in-flight song vanish. A song still looking up its source is not kept. Finishing transfers do not count towards "N of M loaded" or hold the list's download slots.
- Measured on the emulator (0.20.106, vc169): queue cleared from the UI button while two background transfers were running — both finished (`done` at +16 s and +21 s, the second after a retry), zero cancellations in the download log, and the refill went on to 90 rows.
- Verified: TypeScript, Vite build, web tests, 29 Windows shell tests (two rewritten for the new rule), Android JVM tests including `DownloadSelectionTest`, both APKs and Windows setup/portable.
- Android version code 169.

# jPlay 0.20.105 for Android and Windows

- Preload the **entire** queue in play order: in 0.20.104, heard starting songs were still prepended before the reordered Discover rows and could occupy all 100 preload slots. Now the playing song comes first, every unheard starting or discovered song follows in play order, and all heard rows come last.
- A hidden fill no longer gives up forever after four failed searches. It backs off to one retry every five minutes while the service's own work budget permits, and new candidate songs reset the backoff. Clear, explicit cancellation and coming back to the app still stop the hidden retry timer.
- This follows 0.20.104-rc.1's 20-song runway, background refill based on *unheard* songs, and Android Auto queue selection in place. Those earlier changes remain included.
- Verified: TypeScript, Vite build, 4,340 web tests passed (one full-suite 5-second timeout passed alone, 4/4), 713 Android JVM tests, 144 Windows node tests; both Android APKs signed with the 0.20.104 certificate and carrying identical web files to the signed Windows builds. The universal APK was installed on the emulator; a selected queue song played with progress advancing and no error.
- Not verified: Android Auto head unit, physical phone, or recovery through a prolonged network outage. No software can promise uninterrupted music when network, storage, or sources are unavailable.
- Android version code 168. The prerelease includes the universal and ARM64 Android APKs; signed Windows setup and portable builds remain local in `Documents/Airwave/jPlay 0.20.105 local/`.

# jPlay 0.20.104 for Android and Windows

- The queue now downloads ahead of the listener, not ahead of the list. The "Songs to preload" count used to cover the first rows of the queue in the order they were found, heard rows included, so songs a top-up added past that count were never downloaded while the app was open and the listener waited on a download when the queue reached them. The count now covers the song playing and the next songs in the order they will actually play; heard songs fall to the back.
- With the app closed or hidden, the catalogue service judges the queue by how many songs are still unheard, not by how many rows it has. Before, a queue of 100 rows with 90 of them heard read as full and the service never looked for more; now it tops the queue back up to 100 unheard songs, and a song the engine finishes or skips is what prompts the next check.
- The runway: a top-up is asked for while at least 20 unheard songs are still ahead (the time a search and the first download take, divided by how fast a listener can skip: (180 s + 20 s) / 10 s), or at 60% of the queue played as before, whichever comes first; never later than five songs left. A queue smaller than 50 rows keeps the 60% rule's timing.
- Android Auto: choosing a song from the car's queue list now plays it where it sits. Before, under shuffle the car's request carried only the song playing and the songs still to come, and the phone replaced the whole queue with that list, deleting every song already played; a played song chosen from the list went to the front of a queue that had just lost its history, and a song the phone could not match made the first row play instead, or nothing at all.
- Android version code 167 uses the same signing certificate as 0.20.103. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. This prerelease contains Android builds only; Windows builds were made locally.

# jPlay 0.20.103 for Android and Windows

- The three Discover dials now change what a search looks for, not only how it ranks what it found. Underground↔Mainstream toward Underground asks Deezer for the least-followed artists related to your starting artists (walking one step further out at a strong lean) and for your starting artists' own least-played songs; the ranking already preferred low-listen songs, but the search had only ever brought back each scene's biggest names. Older↔Newer opens albums at the asked end of connected artists' catalogues, each with its release date, so the age preference has years to read; before, nine rows in ten reached the queue with no date.
- Toward Mainstream keeps the genre charts in the search even for a listener whose scene is small.
- Past the middle, a dial also judges harder: at the end of a dial a mismatched song keeps a tenth of its score instead of a quarter, and a song the dial cannot judge (no listen data, or no release year) counts as half a match rather than a full one. Before, songs with no data led a full-Underground list.
- The middle of each dial is unchanged: a neutral run makes exactly the requests it made before.
- Measured on the Android emulator with five starred pop artists: full Underground + Older put 15 of 50 songs from the new lanes in the list, with the median listen rank 1.8× lower and the median release year 2012 against 2023 for Mainstream + Newer; on 0.20.102 the two settings produced indistinguishable lists.
- A row shown by a search's first wave now takes the search's final reading of it (release date, genres, factors) even when the final ranking did not choose it again.
- Dial positions were already saved on every move and restored after a restart; this was re-verified on Android, including a force stop.
- Android version code 166 uses the same signing certificate as 0.20.102. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. This prerelease contains Android builds only; Windows builds were made locally.

# jPlay 0.20.102 for Android and Windows

- Refresh the queue, then switch apps, lock the phone or dismiss jPlay from Recents: the catalogue service keeps finding and downloading songs until 100 are ready on the device. Songs whose sources fail twice no longer hold a place; later songs are prepared instead, and jPlay asks for more candidates when the list runs short. Your preload count, parallel download and storage settings still apply.
- Download retries, timeouts and progress checks now run on Android's own clock, so a hidden screen does not pause them. If Android stops the service during a fill, it resumes with the saved queue and the original 45-minute budget.
- Returning to jPlay shows songs found while you were away. A queue you cleared or a newer search is never overwritten.
- Saved: your list bubbles sit under the Saved heading, above the Play and download controls.
- Android version code 165 uses the same signing certificate as 0.20.101. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. This prerelease contains Android builds only; Windows builds were made locally.

# jPlay 0.20.101 for Android and Windows

- Start **Find new music** or a download, then lock your phone, switch apps or dismiss jPlay from Recents. Android keeps active work in a foreground service even with playback paused. Reopening jPlay follows the original search. The preload queue respects your cache, network and preload settings.
- Back dismisses dialogs, closes artist and album pages, leaves search and returns to earlier tabs. On Android, Back at the root minimizes jPlay. Windows also supports Alt + Left and the mouse Back button.
- Play sits below the Now playing queue heading on the left. Saved uses the same Play ring and a compact download button. The ring counts each song once, includes partial downloads and turns blue only when every song is available.
- A small waveform replaces the loading text on startup and while opening views. It stays still with reduced motion.
- Background work is bounded to 45 minutes per continuous session to limit battery use. Force stop, Android background restrictions and loss of connectivity can interrupt it. jPlay does not schedule continuous discovery while idle.
- This prerelease includes the two signed Android packages only. Use ARM64 for a modern ARM phone or universal for ARM64 and x86_64. Version code 164 updates 0.20.100 in place.

# jPlay 0.20.100 for Android and Windows

- Reopening jPlay on Android after the system reclaims the player screen now reconnects to the running session. If the screen repeatedly fails, use the temporary playback controls or tap **Reopen jPlay**.
- Play opens the first song in a new queue, even if you have never selected a row. The native player also sends the limiter's last samples to the output before stopping.
- Android waits for running song lookups before replacing its extractor files. Android and Windows can use a compatible stream found during a save or a queue download. Music can start while the file finishes downloading. Some sources still need the complete file.
- Long queues render controls and artwork near the screen while keeping the full list in place. Status checks transfer less queue data.
- Open **Settings > Updates > Check for updates** to find compatible GitHub releases, including prereleases. Android checks the download, package, version and signing certificate before offering **Install update**. If prompted, allow jPlay as a source, then return and tap **Install update** again.
- Android version code 163 uses the 0.20.99 signing certificate. Choose ARM64 for a modern ARM64 phone or universal for ARM64 and x86_64. This prerelease contains Android builds only.

# jPlay 0.20.99 for Android and Windows

- Listening mood can show Hip-hop alongside a specific style such as Trap or Plugg. Select both in Edit listening mood to prioritize that style, or let automatic mood follow the music you play.
- Discover uses all artists starred in the active algorithm, saved songs and albums, playlists, completed plays, replays and skips. Song explanations can show which of these influenced a recommendation.
- A confident mood filters out known genre conflicts. Targeted artist searches check artist credits, and broad charts or title searches need extra evidence for a specific style.
- Choose **Find new music** to append fresh suggestions. Your existing queue stays in order.
- Android version code 162 uses the same signing certificate as 0.20.98.

# jPlay 0.20.98 for Android and Windows

- Discover gives better-supported matches more influence when several starting songs disagree. A broad mood such as Rock can start discovery even with no history or saved artists.
- Listening mood follows measured playback, ignores paused time and seek distance, and gives recent listening more influence than old outliers. Lock a genre to keep it steady. The default scorer uses up to 18% mood weight. Custom formulas can use the new mood and mood_confidence inputs.
- Find similar sound considers more related songs and reuses cached audio from previous discoveries. It separates close scores more precisely and keeps measured matches distinct from suggestions without audio.
- The discovery counter updates as songs appear, including while jPlay compares audio. Existing queue rows stay in order. Android version code 161. Both APKs use the same signing certificate as 0.20.97.

# jPlay 0.20.97 for Android and Windows

- Tap or click a song in Discover, Now Playing or Saved, or a station in Radio, to start it. Artist, album, save, download and menu controls keep their own actions. Use + to queue a search result without playing it.
- Moving through a long queue updates the affected rows while retaining the rest of the list and its preload order. Listening history remains separate from queue order.
- Android can reuse the last local song for Back. The player checks the track and source before switching, starts output with a shorter initial buffer on Android 12 and newer, and reports playback when the first audio is written.
- Windows prepares the next available local song even with blending off. Choosing that exact song starts its buffered audio without reopening the file. Tracks that still need a network source can take longer.

Android version code 160. Use ARM64 for most phones, or the universal build for an x86_64 emulator.

# jPlay 0.20.96 for Android and Windows

- Switching to a song in the Now Playing queue is faster. The app now looks up the audio for up to three queue songs that stay in view for about half a second (or that you point at), and for the next three songs in the Up next order, while the current song plays. Before, a song that had not been played yet was looked up only after the tap, which took about 6.5 seconds on the emulator; a looked-up song now starts in about 1.7 to 3.7 seconds and a prepared song in about 0.5 to 0.6 seconds (QUEUE-SKIP-WARM-001). Lookups stay within the existing limits of two at a time and 24 songs per ten minutes; held and imported songs are never looked up again, and songs still play in full.
- The 0.20.95 radio control deck and the 0.20.94 queue continuity rule are unchanged.

# jPlay 0.20.95 for Android and Windows

- The phone radio player uses the same control deck as the Now Playing player: one row with shuffle, previous, pause, next and LIVE, and a second row with rewind 15, the artist's star, Add to playlist and Download. Every control is at least 44 px, positions are fixed and the deck is centred, as on the song player since 0.20.92. Wider layouts are unchanged.

For most phones choose the ARM64 APK. The universal APK includes x86_64 for emulators. Both use version code 158 and the same signing key as 0.20.94.

[Verification and limitations](discovery-demo/docs/plans/2026-12-13-radio-dock-grid.md) · [Build instructions](BUILD.md)

# jPlay 0.20.94 for Android and Windows

- Now Playing keeps every song it has shown while new music is still being found. A discovery run answers in stages, and each stage used to replace the rows the previous stage had already added, so songs you had scrolled past could be gone when you scrolled back. Later stages now only add songs and refresh the ones already listed; nothing is removed or moved. The per-artist spacing and the re-rank pool count the kept rows.

For most phones choose the ARM64 APK. The universal APK includes x86_64 for emulators. Both use version code 157 and the same signing key as 0.20.93.

[Verification and limitations](discovery-demo/docs/plans/2026-12-13-queue-fill-keep.md) · [Build instructions](BUILD.md)

# jPlay 0.20.93 for Android and Windows

- Now Playing starts automatic downloads from the top down, within your preload target and storage limit. Parallel downloads can finish at different times. Shuffle, replay and skipping leave the list in place.
- Tap Play on any row to prioritize it immediately. If an earlier source lookup stalls for four seconds, the remaining ready rows can proceed. The delayed song stays eligible for retry.
- The crossfader can cue an existing file without starting a second download out of order.
- The apps share matching work across preload and Play. An active download can supply its stream link while the player looks for a faster start.
- Android can begin compatible streams in small blocks and continue from a matching cached file without restarting the decoder. Cached and known-source picks go directly to the native player.

For most phones choose the ARM64 APK. The universal APK includes x86_64 for emulators. Both use version code 156 and the same signing key as 0.20.92.

[Verification and limitations](discovery-demo/docs/plans/2026-12-13-ordered-preload.md) · [Build instructions](BUILD.md)

# jPlay 0.20.92 for Android and Windows

- Now Playing stays in order when you listen, skip, go back, shuffle or replay a track. Shuffle changes the playback sequence. Up Next shows the upcoming picks.
- Playing a new single from search, an artist or All saved appends it once. Playing a song already in your queue keeps its place. Use **+** to put a song next.
- **Settings → Listening history** shows the most recent 500 starts on this device, including replays. Choose oldest or newest first, or clear history without changing the queue or recommendations. Recording begins with this version.
- The phone player separates playback and song actions into two rows. Android sends local picks directly to the audio engine and can switch to a prepared track without reopening it.
- Search starts sooner and shows results as they arrive. Discovery can check independent music sources in parallel. Follow-up searches keep the listener's original era and artist preferences.
- Failed downloads share time with fresh tracks, so a few unavailable songs at the front of a queue no longer monopolize preloading.
- Download progress and playback time update fewer controls. A completed download can wake the player immediately.
- Secondary screens load when opened. Library access can start while the audio model is being checked.
- Windows plays local files using byte ranges, scans music folders in a worker, and defers downloader maintenance while busy.
- Android can start fast streams with less buffered audio. Imported files go straight to the native folder resolver. Tap a finished song to play it again.
- Both platforms limit recovery attempts after a player page crash and bound completed download history. Active jobs stay visible.

For the shortest Windows launches, install the x64 setup package. For an ARM64 phone, use the smaller ARM64 APK. The universal APK also supports x86_64. Both Android builds use version code 155.

[Verification and limitations](discovery-demo/docs/plans/2026-12-12-perf-pass.md) · [Build instructions](BUILD.md)

---

# jPlay 0.20.28 — Android discovery and radio

## Changes
- Includes the latest artist-discovery changes.
- Adds semantic Android Auto browse icons and embedded radio artwork.
- Handles the first A–Z station's immediate HTTP 404 by advancing within the same browse context to the next station, up to three attempts. This does not repair the remote station's dead stream; it avoids leaving playback stuck on that 404. Other network and decoder errors are not silently skipped.
- Android versionName `0.20.28`, versionCode `91`. Windows package version metadata is also `0.20.28`; no Windows installer is included in this release.

## Shipped APK verification
- APK signature verifies; signer certificate SHA-256 `e0762da5853f6ac2012fc680d0caca9840650fd4e8b18c3c095d4b3212dd394d`, matching the 0.20.27 APK.
- Manifest package `com.nowplaying.discovery`, versionCode `91`, versionName `0.20.28`; release manifest has no debuggable flag.
- Installed over signed 0.20.27 on emulator 5556 with `adb install -r`; the app launched and rendered the jPlay screen.
- Release and debug APKs contain the same 36 `assets/web/` entries. Bundled model files match the hashes in `BUILD.md`.

## Automated and emulator verification
- Android unit tests: 421 passed, 0 failures/errors.
- Android emulator device suites: RadioBrowse 5, CarArt 2, RadioArt 3, CarRadioControls 7 passed.
- Frozen-source live-radio suite: 4 passed, 0 skipped. The first A–Z station advanced after its pre-audio 404 and decoded 49,664 frames on the next station; WGN 720 decoded 50,176 frames.
- Web TypeScript check and Vite production build passed.
- Web Vitest: 3,387 passed, 7 skipped. Output included caught localhost `ECONNREFUSED` traces because the optional API server was absent; tests exited successfully, but this was not a clean/no-noise run.
- Windows Node tests: 98 passed, 0 failed. Server pytest: 111 passed, 13 deselected, 5 warnings.
- Physical phone/car testing was not performed.

## Source snapshot scope

The source archive is Android-focused and contains the app plus required shared workspace source and manifests. It omits unrelated monorepo apps; the standalone shared UI gallery/styleguide typecheck imports those omitted app sources and is not part of this snapshot's build path. The app-level web checks and Android build above passed. See `BUILD.md` and `SOURCE-MANIFEST.sha256` for reproducible build steps and per-file hashes.
