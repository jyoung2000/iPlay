# jPlay 0.20.179 for Docker

## Sign in and continue listening

Linked players share a queue and a preload target. Discover starts refilling at 70 songs and prioritizes the current recording plus the next 50 distinct unheard songs. A larger shared target or **All songs** extends that window, subject to the server limit and the number of eligible rows. Saved playlists follow their chosen order. The shared count includes only files Docker can serve for those exact rows. A missing song keeps its place even if later files are ready.

Each device separately checks its local audio before offering immediate playback. Network access, provider availability, storage and each device’s preload settings can limit how much audio is ready locally.

Create an account on the web server. In Android or Windows Settings, enter the same server address, name or email and password. Use HTTPS across devices. Windows can also connect to its own Compose server at `http://127.0.0.1:4546`. Automatic sync carries the queue, resume point, history, listening settings, radio filters, algorithms and EQ. Each device keeps its own volume. Password sign-ins open a separate library from the local guest profile.

YouTube and YouTube Music can search without a key. In **YouTube search backup**, optionally save a personal YouTube Data API key on the server or enable a Google account connected there. A personal key takes priority. The server uses these credentials for public catalog fallback and keeps keys out of synced settings. This does not transfer browser cookies or grant access to restricted playback.

Android, Windows, the web app and queue workers share verified Music results when they use the same server's public catalog. The server combines simultaneous requests, ignores differences in case and spacing, and stores up to 1,024 public pages for seven days in its SQLite database. A warm lookup can succeed while new searches are paused. Changing the shared catalog credentials clears those pages. Personal search results stay in memory under the listener's credentials. Direct keyless searches still use each client's own cache.

Search results only identify possible recordings. Playback readiness still requires an existing local file or enough prepared audio. The server checks a linked phone's queue before a scheduled metadata retry and leaves the playhead, downloads and queue order alone. See [one-time catalog retry](LOOKUP-RETRY.md) for the optional operator procedure.

On iPad, shared guest queues play directly from the cached files. After a native playlist failure, the player keeps using direct files until the page reloads. Keep Safari open for automatic transitions because iPadOS can suspend background tabs.

## Install on iPhone or iPad

Open your jPlay HTTPS address in Safari. In **Settings**, tap **Add to Home Screen** for instructions. In Safari's Share menu, choose **Add to Home Screen**, enable **Open as Web App** if shown, then tap **Add**. Launch jPlay from the new icon. If it opens as a guest, sign in or link your library inside the new window.

The web app requires a connection to Docker. It uses system playback controls where available. An installed website cannot register a CarPlay app. The separate [native client](https://github.com/jyoung2000/iPlay/tree/v0.20.179/discovery-demo/ios) is an Xcode source project. Its CarPlay scene needs an iPhone, Apple's [CarPlay audio approval](https://developer.apple.com/documentation/carplay/preparing-your-ios-app-for-carplay-development) and a signed build. This archive contains the server only.

A synced browser reloads its queue and playback position from the linked library. If you switch automatic sync off, a short resume point stays local to that library. The preload counter counts songs playable from Docker. A phone can have additional downloads while transfers are pending or ineligible. A mobile cache probe can miss while playback continues locally. The log records those probes separately from failed browser playback requests.

## My Music and sharing

Open **My Music** to edit your profile or import local audio. Browsers with folder selection can also import a folder. Keep the original files available on each device. A playlist link never publishes a local audio file.

To share a playlist, link or sign in to the Docker server, open the playlist and select **Share playlist**. **Create public link** publishes a copy of up to 500 catalogue entries. Anyone who can reach that server and has the link can view the titles and artists and save a copy. Use a server address your friends can reach. Playback depends on the recipient's available sources.

Choose **Update shared copy** to publish later edits. **Remove link** stops new visits. Copies already saved by someone else remain in their library. You can also remove links from **Other shared playlists**, even after deleting the original playlist.

## Playback order and availability

**Shuffle** switches between shuffled and ordinary playback. **Reshuffle upcoming songs** changes the upcoming order while shuffle stays on. Linked sessions share the order and repeat setting. Volume stays local. Picking an earlier song with shuffle off plays forward again from there, including songs you just heard.

Secure, linked web sessions can reuse up to three recently loaded files in memory for two minutes. Replay checks the signed-in session and the current file on the hub first. A cold or unavailable source can still take time to load.

The visible queue holds its order as files arrive. With shuffle off, preparation starts at the current song and follows the list. Matching can overlap. An unresolved match gets up to four seconds of priority before later matches may start. Downloads can finish in any order. Queue Play can start the first available file and a tap on a specific song still selects that song.

Guests start with the songs shared by the operator and confirmed on disk. A small collection can supply both grids. The listener can still run Find new music. Without a shared selection, normal discovery remains available.

After a source refusal, Docker defers background retries for 15 minutes, then one hour, then six hours. Network errors use shorter intervals of two, eight and 30 minutes. A completed file restores availability immediately on the next check. Retry history uses the bounded preload log. No cooldown guarantees that a provider will supply a file.

The Docker queue and sidebar count the same distinct track keys. A completed download record alone is insufficient. A current file in the session cache, a saved file or a verified alternate counts once. Returning guests see confirmed starter rows plus their own explicit picks. Clearing a Docker queue requests 100 fresh recommendations with the listener's settings. The initiating tab requests the refill after a successful clear. Other linked devices adopt the reset and replacement rows through sync.

## Lookup and recovery

Pressing Play promotes a pending recording lookup ahead of background metadata work. Host pacing preserves a turn for background work after two priority requests. Direct source checks have 3.2 seconds. The search shares a 16-second budget across recording providers and allows up to two additional seconds for previews when the recording budget is spent. Slow requests are cancelled where the transport supports cancellation. A timeout does not create a negative recording cache entry. An empty transient response gets one foreground retry while the selection is still current.

A rejected file triggers a search for another match. The queue keeps its position. Public watch URL variants for the same failed video are excluded together. A repair only counts after file confirmation. A provider may be offline, deny access or have no matching recording. Use the next available song while a repair is pending.

The Docker catalog bridge combines simultaneous identical public Apple and Deezer metadata reads. It retains no shared response cache. Authenticated requests, media and private results stay separate. The pool rotates libraries with 24 active public reads in total and six per library, reserving four and one respectively for playback. Session quotas still apply to every caller.

For diagnostics, `queue done` counts distinct visible queue tracks. `queue ready` reports loaded and total songs as displayed. Use Settings → Listening history → YouTube Music to import a saved playlist.

## Linked queue and diagnostics

Use the same sync code and enable automatic sync on both devices. Each library keeps a separate queue revision. A newer clear retires the old queue and its playback cursor. Compatible concurrent edits use the last common queue as a base. When that base has expired, the server copy takes priority. A phone that missed a change refreshes its view on wake. Guests still have separate queues.

Docker collects limited diagnostic events for up to 24 hours and caps the log at 100,000 entries. Linked Android clients report through authenticated sync. No debugging port is needed on a phone. The optional MCP reader has two read-only tools.

- `jplay_sessions` returns anonymous labels, reported device and browser families, and the most recent queue count and order checksum observed before sync. Follow `nextOffset` using `offset`. Use `guestsOnly` for guests. An order checksum is only a troubleshooting hint. Older clients may not report a queue.
- `jplay_logs` filters on `scope`, `source` or `area`. Use `nextBefore` as `before` for older events. Apple Check uses the `apple-check` area. Guest playback is under `playback`. Device classification depends on the browser and can be approximate.

## Guest playback in Safari

When Safari omits the guest cookie on a range request, the player can use a temporary page pass for songs the operator shared in the guest starter. Personal tracks and unrelated routes still require the normal session. The server checks the current sharing grant and file identity on each read. The pass expires after four hours or a container restart. Reload the page to obtain a fresh pass. Keep media URLs out of proxy access logs.

The WebKit regression test uses a disposable library, a built web client and the silent fixture from the Docker image. Set `JPLAY_TEST_IMAGE` to the image tag and `JPLAY_SAFARI_SMOKE=1`, then run `node --test docker-container/guest-webkit.test.cjs docker-container/guest-media.test.cjs` from the repository root.

## Diagnostics setup

The reader is disabled until enrolled. Its key grants read access to diagnostics across **all** users and guests. Protect it as an operator credential. Browser cookies, sync codes and account tokens do not grant this access. The MIT license in `monitor/LICENSE` applies to the standalone monitor and the new diagnostics MCP module.

1. On the Windows PC, run `./docker-container/monitor/Enroll.ps1 -Server https://your-host.example` with your own HTTPS origin. The client stores its key encrypted for the current Windows user. Only the verifier is printed.
2. In an authenticated server terminal, replace VERIFIER with those 64 hex digits and run `docker exec jplay node -e 'require("node:fs").writeFileSync("/data/.diagnostics-mcp.sha256","VERIFIER",{mode:384,flag:"wx"})'`. To revoke access, remove that single verifier file. The server checks it on each call.
3. On Windows, register the local bridge with `codex mcp add jplay-logs -- node "$env:LOCALAPPDATA\jPlay\Diagnostics\jplay-monitor.cjs"`. Use Node 22 or later. For rotation, revoke access first and enroll a fresh credential on the PC.

Filter `jplay_logs` by `area: "source"` to see public catalog results, recognized upstream failures and discovery failure counts by provider. The `source` filter selects the reporting platform (server, Android, Windows or web). For example, `source ytmusic discovery denied 3` counts three failed discovery operations. Several operations can encounter the same pause. For file preparation, filter by `area: "preload"`. Recognized hosts appear as service labels. The logs omit URLs, titles, queries, credentials and raw error text. Older events retain their original labels.

The browser player checks the head of the queue before the rotating cache scan and retries temporary file failures twice. On Apple devices, playback takes priority over background audio preparation. In Safari, wait for the MP3 to finish preparing and tap **Download MP3** or **Share or save to Files** if available.

In **Admin → User logs**, choose your filters and click **Copy to clipboard** to copy matching events across pages. If the browser denies clipboard access, the dialog provides selectable text.

If a song stays at 0:00 in Safari, keep the song selected and open **Settings → Live logs → Copy playback details**. The report includes the player clock, loading state and recent events. In **Admin → User logs**, search for `apple-file` to see how many bytes Docker served. A two-byte probe alone does not establish that playback started.

To test screen locking separately, open `/apple-check` in Safari and tap **Run**. If the clock advances, lock for 25 seconds and unlock. If it stays at zero, keep the screen on and tap **Copy report**. Use **Retry sending** after a network failure. **Admin → User logs → Apple checks** shows recent checks across sessions. Search for the eight-character test code to isolate one run. The four counters show milliseconds hidden, milliseconds of playback progress, transitions out of two and media error code (zero means none). A manifest entry only confirms a request for the silent playlist.

For an operator check, run `docker exec jplay node --no-warnings queue-report.cjs --watch=VIDEO_ID` with an 11-character YouTube ID. A matching phone-linked queue reports whether the exact ID is cached or saved and whether the song has a playable library match. The check reads local indexes and file metadata only.

In **Admin → Guest listening**, share a snapshot of the ready songs in your library’s queue and grids. Sharing starts off. Only enable this for music you are authorized to share with all visitors. Guests get song labels and playback access. They start with a blank listening profile and keep their own history, preferences and playlists in their browser. Use **Update guest music** to publish a new selection. Turning sharing off revokes access to the shared files. Guest-owned files are independent.

Linked clients use the library queue order even when their local downloads finish at different times. The queue Play button can start a ready song while the earlier rows are pending. With automatic sync enabled, playing, adding, clearing or shuffling triggers an immediate update. Clearing also removes the linked resume position and prevents stale queues from returning when a client reconnects.

Background preloads share a retry timer for each source in a cache. An unexplained SoundCloud transfer failure gets a first retry after 30 seconds. Network timeouts wait 2 minutes. Missing links, access denials and source rate limits wait 15 minutes. Repeated failures extend these delays. Restarting preserves the timers and a completed download clears them. Manual Play can bypass the background wait.

Now Playing and playlist downloads try other matching sources while a link recovers. Temporary playlist save failures get three more attempts after 2, 10 and 60 seconds. Changing libraries cancels pending saves. HearThis public searches share a server cooldown and respect the provider's retry time.

## Radio

Open Radio to search stations by name, call letters, frequency or a song currently on air. Listings and track identification depend on the broadcasters. The server rechecks saved stations against public directories after restart. Each listening tab has its own controls and rewind buffer. Idle players close after 90 seconds without contact. Docker supports up to two active players per session and eight on the server.

Guests keep starred stations and filters in their browser. Link devices to the same library and enable automatic sync or use Sync now. Saved stations, locations, genre, country and language sync with 0.20.148 clients. Radio recording export is unavailable in Docker.

## Check the queue

On the host, run `docker exec jplay node --no-warnings queue-report.cjs`. The report reads the queue and checks indexed cache files without starting playback. It omits account names, song titles, URLs and credentials. `readyMatches` counts queue keys with a verified cache match, including the starting row. `readyPast51` counts matches beyond position 51. A true `limited` flag means the 1,000-hint response limit may undercount. Permanent playlist files and shared pool files are separate.

In Admin, use **Preload activity** to copy the displayed events. Android range and file events indicate completed HTTP transfers from Docker. A range alone does not show that playback started. On the phone, check Live logs for `playback docker-streaming` and compare the transfer counters before and after playback.

Tower restricts the Host header to its local address, tunnel domain and Tower names. For another installation set `JPLAY_ALLOWED_HOSTS` to the comma-separated hostnames and IP addresses your clients use. Keep the service isolated from private networks with an outbound firewall policy. Application-level address checks cover the catalogue bridge and Python media requests, and do not replace network isolation.

## Run on Tower

On the Windows PC open PowerShell and run the command below. Keep the tar, both install scripts, my-jPlay.xml and sha256.txt together. The installer checks the files and uses OpenSSH. Enter the Unraid password only at your local SSH prompt. It may ask more than once.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$HOME\Downloads\jPlay-0.20.179\Install-JPlay.ps1"
```

The installer targets the Unraid host at 192.168.8.119. It stages the archive in /mnt/user/appdata/jplay-install-179, checks it on the host, loads the Linux amd64 image and starts the jplay container on TCP port 4546. The installer upgrades 0.20.116 through 0.20.178 with the existing data directory. It keeps the previous container stopped as jplay-before-179 and restores it if startup or the traffic check fails. The old container shares the data directory. Keep a separate backup.

Use http://192.168.8.119:4546 for the Cloudflare Tunnel origin. Keep the public address https://jplay.jymedia.cc and use the same hostname for all requests. Preserve the Host header, disable caching of the app, and check /healthz for jPlay and ready=true. Use the HTTPS address for sign-in. No router port forward is required.

### Alternative with no SSH

Copy jplay-0.20.179.tar, sha256.txt, my-jPlay.xml and install-jplay.sh to /mnt/user/appdata/jplay-install-179 on Unraid. From the Unraid terminal run

```sh
cd /mnt/user/appdata/jplay-install-179 &&
sha256sum -c --ignore-missing sha256.txt &&
sh install-jplay.sh "$(awk '$2=="jplay-0.20.179.tar"{print $1}' sha256.txt)"
```

The Unraid installer mounts /mnt/user/appdata/jplay/data as /data for the database, downloads and Music/Playlists and Music/Albums. A fresh directory is private to UID 1000. Stop the container before taking a file-level backup of the entire directory. Keep the directory when replacing the container. Check free space before copying a large library. The separate local development Compose configuration uses the jplay_jplay-data volume.

## Linked playback

Sign in or link a private library, then turn on automatic sync on each device. Android’s **Preload upcoming music and find new music on jPlay** option enables server discovery and preparation. Docker uses the linked library's listening preferences. It prioritizes the active track and upcoming songs, then fills the remaining queue. Each pass rotates through up to eight active libraries, so a busy server can also serve later arrivals. Server and device can both recover when a source is unavailable.

With Android and server version 0.20.153 or later, an automatically synced phone gives the server a head start on preparing the queue. A tap or a manual save can still start immediately. If jPlay lacks a track the phone has already cached, the phone offers its identity during sync. Only a private linked library with automatic sync and preloading enabled can request the file. Uploads use an unmetered network, check up to 100 candidates per offer and send up to ten missing files in sequence. A transfer is limited to 96 MiB per file. Imported files and permanent saved copies are excluded. The server validates the current queue, recording, file format and available space before publishing a new cache entry. An offer alone never increases the ready count.

Play on a linked phone, Android Auto or jPlay in a browser to take over. The account stores one current position, order, repeat, shuffle and listening session. Opening another client restores the position paused. Changes in progress can take several seconds to arrive. A stale device's background updates cannot take back playback. Guests without a link and devices with automatic sync off only resume locally for two hours.

## Queue folders

Open Admin → Queue storage. The usage meter reports the mounted filesystem's capacity and free space. On Tower this is the Unraid user share filesystem, which may differ from raw disk capacity. Browse the default app storage or a dedicated mount, create a folder, confirm the destination and restart the container. You can undo a pending selection before restarting. jPlay moves each library's cache and index when it next opens that library. Keep the previous volume attached until all libraries have moved. Cross-volume moves need room for a full copy. Permanent music, accounts and credentials stay in /data.

The installer maps /mnt/user/appdata/jplay/data to /data and /mnt/user/appdata/jplay/queue to /storage. For a different drive, map a dedicated, writable folder owned by UID 1000 at /storage and set JPLAY_QUEUE_HOST to its host path. The browser exposes only this volume and /data/QueueStorage. Avoid mounting the entire array or another app's files. Container settings live in /data. Keep both mounts across updates.

## Accounts and storage

Use the user icon above the preload count to register with a unique name and password over HTTPS or localhost. A new account copies your guest library. Email is optional and can be added later in Settings. Existing email sign-ins still work. There is no email verification or password recovery. Use Export account data in Settings for a JSON copy of your synced records and feedback.

Open Profile from Settings, or click your display name or icon. The download button hides once Android is linked. Choose initials, a preset or a PNG, JPG or JPEG photo up to 10 MB. Linked phones receive your display name and icon during sync. A photo is only transferred again when the icon changes. Photos are cropped on your device and saved as 96 by 96 pixel images. Change your display name without changing your original login name. Use Change password for your jPlay account. Accounts with a login name can also remove an optional email.

Admin shows the current profile, password status and last password change time. The password itself stays private. Use Export account data for a copy of your profile and library. Exports omit sign-in credentials.

Account details, password verifiers and profile photos live in /data/jplay.db. Private music libraries live under /data/Accounts. Keep the /data bind mount when upgrading, restarting or recreating the container. Deleting the volume deletes the profiles. Back up the whole directory with jPlay stopped. Unraid's installer keeps a restricted bootstrap file under /data. Never share this file, your Unraid template with a populated password, or the volume.

## Account activity

Admin shows the last reported song and taste summary for connected accounts using automatic sync. The app reports while open and active. Playback expires after 45 seconds without a report and is kept in memory only. The taste summary includes the current algorithm, discovery controls, preferred genres and favorite artists.

Data use counts request and response bodies handled by the server for each signed-in account, including range responses. It excludes provider downloads and network overhead. Totals start at this upgrade. Recent usage covers the current minute and the previous 9 or 1,439 minutes. Last connection details use the immediate peer unless an operator explicitly trusts the forwarding proxy. JPLAY_TRUSTED_PROXIES accepts exact proxy addresses. Only trust a proxy that sets its own client headers. The Tower installer sets `JPLAY_VERIFY_TUNNEL=1`. It checks the peer with a single-use HTTPS challenge over https://jplay.jymedia.cc and renews that trust periodically. Set the trusted proxy list only for a dedicated proxy. Leave it empty on shared gateways. The health endpoint includes `tunnelVerified` and `cityLookup`. Local estimates use [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). No visitor IP is sent to a geolocation service. Location depends on the headers available and can be unknown. No external location lookup runs.

## Admin mode

The installer prompts for a separate jPlay bootstrap password only on first setup. The Unraid template also accepts a masked JPLAY_ADMIN_PASSWORD value. Keep it blank to use /data/.admin-password. A nonempty template value overrides the file. Applying a changed template password recreates the container and locks all admin sessions. Direct changes to the mounted file are checked at each admin request when no template override is set. Docker Compose can use the same environment variable. A fresh server without either credential leaves Admin locked.

Unlock Admin in Settings on the HTTPS website. The Admin tab manages server activity, network adaptation, storage limits, user suspension, session revocation and password changes. Changing the password inside jPlay persists an override in the database and immediately locks all admin sessions. Changing the bootstrap password replaces the override. Use at least 12 characters. Never reuse the host root password. Pairing an Android device does not grant Admin.

Open Admin → Network and storage to set the queue cache and saved playlist limits independently. Saved music starts unlimited. The limit counts unique managed audio in the permanent library, including phone uploads. New saves pause at capacity without removing files. Browser Download exports locally available audio as an MP3. It does not add a permanent server copy.

In **Admin**, search for **My Music** or go to **Users → Details → Save playlist music on jPlay**. Choose **Allow and keep My Music on Docker** for accounts that should automatically store available songs from All saved and playlists. Choose **Block new saves** to override even an enabled global default. **Server default** follows the setting under **Network & limits**. Leave the global option off to restrict saving to selected accounts and admins. Existing copies remain playable.

Automatic saving runs on Docker while automatic background work is enabled and the account has a linked session. It survives browser closure and server restarts. Synced devices can stream available copies while connected to the server. Private storage is limited to 5,000 tracks and 50 GB per account, subject to the server budget. Unavailable sources, radio and device-local imports are excluded.

Discovery caches are separate by default. Set a guest allowance, a default account allowance and optional per-user limits. Shared discovery storage reuses eligible public queue files across participating libraries. Each listener retains their own queue, playback history, credentials and library. Existing private files stay in place when you switch.

On Android 0.20.138 or later, open Settings → Profile → Saved music and folders → Copy saved music to jPlay. Grant saving access first. This manual action works even when automatic sync or queue preloading is off. Each batch checks the linked library for existing files before transferring missing copies from the phone. The maximum supported file size is 96 MiB. Imported files and unavailable tracks remain on the device. Retry after a network interruption to continue. A successful copy belongs to the linked library and survives removal from the queue cache.

The default preparation plan covers the whole queue. Lower preparation counts limit background work. Songs start in queue order when their sources are ready. Slow matches and retries may finish later. New downloads wait at capacity instead of evicting unheard songs. Played and skipped files become eligible for removal under storage pressure. Removing a song explicitly releases its queue copy. A separate saved file and another user's share are preserved. Expired guest sessions are still cleaned up.

On an idle Discover queue, the first confirmed cached song is displayed at the top and is the starting point for Play. The underlying synced order is preserved. The unavailable song remains a priority for matching. An explicit pick, a saved list or playback in progress keeps its place. If every source is unavailable, jPlay waits for a real file before showing a ready indicator.

A paired browser registers its preload setting when it connects, even if the library exchange is delayed. After the browser goes idle the server can finish preparing the already approved queue revision, including after a container restart. Later edits require an active device. Disabling automatic sync or preloading on that device, unlinking it, and the server-wide switch still apply.

Run `docker exec jplay node --no-warnings queue-report.cjs` to inspect counters without exporting song names. The `first` value refers to the original first row of the stored queue. `probe.firstReadyRow` is the first matched queue-cache position before the browser moves it to the front. Zero means no matching queue file was found. Saved playlist files are outside these counts.

### User logs

Open **Admin → User logs** to review all users or select an account, a guest session or a shared cache. Filter by event text and the last 10 minutes, hour or day. The JSON export uses the current filters and includes older pages. Locking Admin or rotating the administrator password revokes access to subsequent pages.

Docker stores up to 100,000 events across all users for up to 24 hours in its data volume. The server records selected HTTP outcomes and cache activity. Browsers report new playback, discovery and error events in small batches. Linked Android and Windows clients include up to 50 new events per automatic library sync. Offline devices and older apps may have incomplete coverage. A successful audio transfer alone does not confirm that sound started.

The event list uses the same installation-specific account and guest codes as Preload activity. Only the unlocked viewer looks up current account display names. Exported events omit display names, IP addresses, credentials, searches, media titles, URLs and raw messages. Clearing a device’s local log leaves the server’s retention window unchanged.

### Preload activity

Open Admin → Preload activity to see the latest 60 events, including starts, completions, compression savings, cancellations, missing files and evictions. The view refreshes every four seconds while visible. Pause it to inspect an event or export the displayed entries as text. Use Last 24 hours and Show older events for the complete rolling day across restarts. Settings → Live logs retains a separate day on each device and exports the full day. The log uses installation-specific codes in place of account names, track names, paths and URLs. Live totals reflect loaded cache workers.

Docker uses one background encoder for large, high-bitrate or lossless queue files. Under Admin → Network and storage, Queue audio offers Original, Lossless (ALAC for 16-bit and 24-bit PCM), Balanced (160 kbps AAC, the default) and Compact (128 kbps AAC). Both AAC modes are lossy. Lossless compares decoded sample hashes. Conversion requires at least 20% savings and checks duration, channels, cover art count and common tags. Busy periods, playback requests and small or efficient files skip conversion. Existing files in the permanent library stay unchanged. Guests keep their temporary cache through restarts until the session expires after 24 hours of inactivity.

### Export queue audio

Use the download button in the Now playing header to get a ZIP of up to 10,000 songs, or the button beside a song for an MP3. Docker reads files available to the current library and streams the ZIP to the browser. Missing tracks keep their place in the numbering. Wait for them to finish loading before exporting again. Export only music you have permission to copy.

### Shared YouTube discovery and personal sign-in

Open **Admin → YouTube sign-in** over HTTPS. Google sign-in works without an API key. Each self-hosted server needs a [Google web OAuth client](https://developers.google.com/identity/protocols/oauth2/web-server) once.

1. Enable [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com) and create a [Web application client](https://console.cloud.google.com/auth/clients). Add the exact authorized redirect URI shown by jPlay, such as `https://jplay.jymedia.cc/hub/youtube/return`. If your Google project is in testing, add your Google account as a test user.
2. Download the client JSON and choose **Import Google client JSON**. jPlay reads the file in your browser and saves only the client ID and secret on Docker. Keep this file private.
3. Choose **Sign in with Google** in Admin and select the Google account to use for public searches. Completing consent enables public YouTube search for everyone, including guests. If the popup is blocked, Google opens in the current tab.

### Control what a linked service teaches jPlay

In **Settings → History → Listening sources by algorithm**, turn off **Use … for recommendations** to keep the imported data and stop using it to recommend music. You can also limit a service to specific algorithms. Each choice applies to all linked accounts for that service in the current jPlay library. YouTube and YouTube Music share one control.

**Remove … data** lets you review and confirm either of two choices.

- By default, remove imported history and likes and keep playlist copies syncing, including any saved Liked Music playlist.
- Check **Also remove imported playlists** to remove those copies and edits to them from jPlay as well.

Removal disables recommendations from the service and pauses imports of the removed data. **Resume imports** and the recommendation switch work independently. Link each device and let it sync to receive the change. Your own jPlay plays, personal playlists, downloads, account connections and originals on the service are preserved. To stop Android from monitoring playback, turn off that service under **Live listening** on the phone.

### Import from YouTube Music

After an administrator sets up the Google web client once, go to **Settings → Listening history → Import from YouTube Music** in a signed-in HTTPS browser, an Android-linked browser or a paired Android app. Choose **Continue with Google** and pick your own Google account. Android opens the system browser. The client credentials stay on the server. Sign in with the same jPlay password on Android, Windows and web to use your saved YouTube and Spotify connections. Owner connections stay on Docker after sign-out. Disconnect the provider to remove access. A code-paired viewer, a code-paired phone or a phone linked before this version needs a password sign-in to use owner connections. The administrator’s catalog connection remains separate.

Compare the channel handle shown in the picker with the one under your avatar in YouTube Music. Google may offer several channels under one email. If the picker is empty, use **Switch Google account** and choose the matching channel. A completed poll can return zero songs. Docker reads the channel’s Liked Music playlist in order. If Google reports that playlist missing, it checks music-category videos from the general likes feed. Disconnecting Google leaves imported items in the linked library.

Select individual playlists, save liked music as a playlist, or use liked music for recommendations. **Select all available** combines these options. Review your selections before choosing **Import selected**. The picker lists your own playlists. Use **Add a playlist from another channel** for an accessible playlist link saved from elsewhere. Your library can hold 50 playlists with up to 500 songs each. The picker shows the limit for larger collections. Reimporting preserves existing copies.

**Keep Docker syncing while jPlay is closed.** Choose **Watch selected music**, or **Move sync to Docker** for an existing device watch. Confirm that Automatic sync says Docker is watching. Docker saves a separate selection for each Google profile in the library in its persistent data volume and rotates through the sources roughly every five minutes. Larger selections, long playlists and retries can take longer. Use **Stop Docker sync** to end polling. Linked Android, Windows and web clients receive updates through normal library sync.

**Multiple channels.** Add a label under **Settings → Sources → YouTube accounts** for each Google account. In **Import from YouTube Music**, choose the label, connect the intended Google channel, select music and start the watch. Repeat for each channel. Selecting another channel leaves existing watches running. **Personal connection** opens the original connection. **Select all available** includes the playlists visible now. Select again to include playlists created later.

**One sync owner.** Docker handles authenticated Google metadata calls. Requests for the same saved account run one at a time, including phone and web requests. Devices with an existing watch request a handoff. If Docker cannot confirm ownership they wait and retry. Offline playback, device cookies and keyless searches remain separate.

### Import from Spotify

1. Register a Web API app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard). Use the exact redirect address shown in **Admin → Spotify** on the HTTPS server. Add authorized listeners there if the Spotify app restricts access.
2. In **Admin → Spotify**, enter the public client ID. jPlay uses authorization code with PKCE. It never asks for a Spotify client secret. Keep the server data volume private, including the separate provider keys and encrypted refresh tokens.
3. Sign in to your personal jPlay library. Under **Settings → Listening history → Import from Spotify**, connect Spotify, choose Liked Songs and accessible playlists, and select **Import once** or **Sync selection**. The server reads metadata only. It checks the latest 500 saved songs, with up to 50 lists and 500 tracks per playlist. Spotify limits which playlists expose their contents.
4. To keep another account connected, enter a unique label under **Spotify accounts**, choose **Add Spotify account**, then connect and authorize the other Spotify account. Choose **Sync selection** for each account. Use the label buttons to change or stop one selection at a time.
5. Automatic updates replace linked copies in source order. A one-time copy keeps local edits. Stop the watch before starting a separate one-time import. Disconnecting removes the stored grant. Existing jPlay playlists stay in your library.

### Live listening and recommendations

On a linked Android phone, enable automatic library sync and open **Settings → Listening history → Live listening on this phone**. Choose Spotify, YouTube Music or YouTube individually and grant Android notification access. jPlay reads player metadata and playback state. It sends a title, artist, source, event ID and timestamp after 30 seconds of play. All accounts in a chosen app are included. The regular YouTube app can include videos. Pending plays retry in the background and are cleared for that source when you turn it off.

Under **Listening sources by algorithm**, leave **All algorithms** on or clear it and select individual algorithms. An empty selection keeps listening history without using it for recommendations. These choices sync across the library and apply to existing and future imports. Web and Windows clients receive the phone's events via Docker. They do not listen to other apps on the PC. For past Spotify plays, use the extended streaming history JSON import.

Google does not expose watch history through the YouTube Data API. In [Google Takeout](https://takeout.google.com/), select YouTube and YouTube Music, choose history and JSON format, and extract `watch-history.json`. Choose that file in the import dialog to add up to 2,000 recent music listens. The file is parsed on the device. Imported listens, likes and playlists participate in normal jPlay library sync.

**Search and playback recovery (0.20.164).** When direct YouTube search fails, jPlay can search the public catalog. Force refresh checks it once if direct search fails. A catalog hit confirms metadata only. Android, Windows and the included local Compose setup can send public search terms and YouTube watch links to https://jplay.jymedia.cc for recovery. The guest session is separate from your library. Set JPLAY_HOSTED_FALLBACK=0 to disable forwarding on this Docker server. Standalone images default to off. Never enable it on the hosted service itself.

In **Admin → Source status**, **Check catalog** runs an explicit search that may use a cached result. Under **YouTube sign-in**, **Test connection** and **Retry** check one account. A connection check, a search and a request for song details each count as one account request. Reconnecting resets that account’s counter. Only searches sent to YouTube count toward the server’s 90 daily searches, shared across accounts. A provider quota can also pause searches before jPlay reaches 90.

Catalog limits and playback limits are separate. Docker spaces speculative YouTube cache starts by two seconds across libraries. After a media 429, new ranges and lookups wait for the provider's retry deadline. The server remembers the pause across restarts and can still serve local files. See [YouTube request control](../discovery-demo/docs/youtube-request-control.md) for the current behavior, trade-offs and remaining linked-device work.

With **Automatic account switching** on, jPlay prefers an eligible idle account with zero requests today before sending a new public search. A new sign-in can become active without replaying past searches. An account-specific failure allows one alternate attempt. Shared limits pause searches across the pool. With **Split searches across accounts** on, jPlay favors the least busy account and rotates ties. Turn both options off to use only the selected account. Identical requests share a result. Background discovery reserves capacity for listeners.

Listeners can enable remixes, mashups and other versions under **Settings → Discovery**. The server returns only public results and caps shared searches at eight per minute and 90 per day. To pause sharing, clear **Allow public YouTube searches for everyone, including guests** and choose **Save access**. **Disconnect YouTube** removes the server's stored token. A restricted API key is still available as an alternative under **Advanced**.

To investigate slow searches, run `docker logs --since 15m --tail 300 jplay 2>&1 | grep JPLAY_YOUTUBE` on the server. Each entry shows the step (connect, refresh, search, videos or match), status and elapsed milliseconds. On a new connection, dnsMs, tlsMs and headersMs are measured from request start. Reused connections skip DNS and TLS. Logs omit search text and credentials. The worker waits for the combined refresh, search and details budget. A failed search never triggers a second quota charge through an automatic retry.

For personal matching, sign in to a jPlay account, choose **Settings → YouTube → Sign in with Google** and link Android to that same library. Keep preloading from Docker enabled in the APK. Personal connections never authorize guest searches.

When a linked APK requests cached sources, Docker checks metadata for YouTube IDs already held in the selected library. It matches by artist, title and duration, skips ambiguous matches, and sends local source references on subsequent syncs. Docker requests metadata in batches of up to 50 IDs. The queue sync continues if Google is unavailable. This feature does not authorize the Android app directly with Google or grant new media access.

Personal sign-in uses Google's read-only YouTube scope. The API key handles public metadata when no personal sign-in exists. The server stores encrypted credentials separately from sync records and keeps the key file under /data. Protect the entire data folder and backups. Disconnecting the account removes its stored token. Replacing or removing the OAuth client disconnects all Google sign-ins on this server.

## Guests and linking

Settings → Android app (Docker only) has a Download Android app button. It resolves the latest uploaded universal APK from the public GitHub release and downloads it directly; if GitHub cannot be checked the button opens the releases page.

1. Open the website and listen immediately. A guest library belongs to that browser profile. Different profiles have independent libraries. By default the server keeps separate temporary audio caches, with at most 12 active guest caches and four guest downloaders at once. An idle worker closes after about 30 minutes. Its files survive a restart and stay available while the guest session is valid, subject to the guest allowance (1 GB by default). Guest sessions expire after 24 hours of inactivity. A cleanup task removes expired or revoked guest caches.
2. On the HTTPS website choose **Settings → Generate Android code**. Guests get a private library with their current queue and cache. Add an email and password before signing out to keep access without the phone. On Android choose **Settings → Accept sync code**, check the server address, and enter the code within five minutes. The code works once. The phone remembers the link and syncs the queue without a second code. If both devices edited the same data, choose which copy to keep in Settings.
3. To start from Android instead, use **Generate sync code** to create a private library or **Show sync code** for an existing link. Enter that private code under Settings → Link to Android on the website or in Windows. Each browser gets a separate session. Linked browsers share full read and edit access to the same music library. The code remains valid until rotation, unpairing or replacement. The website keeps its session cookie for 90 days. Return to guest mode to sign out.
4. In Android Settings use View sessions to review guest and linked sessions, recent activity and browser details. Disconnect removes an individual session. A guest may open a new public session. Rotate code invalidates all linked browser sessions and the old code. Anyone retaining the current code can link again. Use `docker exec jplay node pair.cjs revoke-all` on the host for recovery after losing the phone.
5. Sync runs while jPlay is open, on return and every minute by default. Queue actions also trigger immediate updates. Listening settings sync after a short pause. Turn off **Automatically sync every minute** in Settings on a browser or device to use **Sync now** instead. Opening the website still loads the saved copy. Use **Sync now** to save pending changes before closing a linked tab. The one-minute timer also runs during discovery.

Under **Settings → Discovery**, turn off **Auto-clear the queue after 60 minutes** to keep the queue during inactivity. You can still clear it manually. Linked devices share taste feedback, mood, starred artists, playlists, saved tracks, discovery controls, queue order, playback position, automatic queue clearing, sound matching, EQ and mixing. Device-specific settings and personal credentials stay local. Review conflicts under Settings before choosing which version to keep.
6. New Android links enable **Preload upcoming music on Docker and use its cache first**. Existing links keep their selection. Playback checks the phone first and can stream a cached track from Docker in chunks while the full file downloads. Missing files fall back to the normal player. Each account shares one queue cache across its paired devices. Server operators can use `docker exec jplay node pair.cjs` for the original shared library. This replaces the previous shared Android link and linked browsers. With admin access, that shared library supports **Save playlist and album folders on Docker**. Use Download to folder on a playlist or Copy saved music to Docker. Files appear under /data/Music with an M3U8 playlist. Transfers require a supported source and an available original recording up to 96 MiB. Local-only imported files are excluded. Large libraries can take multiple passes. Folders are additive. Removing a playlist in the UI leaves stored music intact.

## Background discovery and traffic

The Unraid installer runs one jplay container. The app reads only the bond0 receive and transmit counters and speed from three read-only host files. Every second it subtracts its own bridge traffic. No host networking or Docker socket is required. Adaptive network speeds defaults to off. Enable it in Admin → Network and storage to yield to competing traffic. An explicit choice survives restarts and upgrades. Quick picks and new releases share the queue cache and alternate after the first ten queue tracks. The previous monitor is stopped after the new health check succeeds. The shared downloader defaults to ten jobs and up to eight simultaneous fragments per job for supported formats, with no fixed bandwidth cap. Administrators can adjust cache size, job count and upcoming songs under Admin. By default jPlay prepares the entire queue (up to 10,000 songs). The queue cache budget (0.25–300 GB, default 300 GB) covers the entire container. **Admin → Network and storage → Automatically allocate queue storage** divides space among libraries active in the last 30 minutes. Multiple devices in one library count once. Guest and account limits still apply. Unused portions of smaller allowances go to other libraries. Turn the option off to let libraries use available space up to their own caps. Inactive files still count. Lowering the budget keeps existing files and limits new writes. Allow extra disk space under /data for saved songs and temporary transfers. The server prioritizes the current song and upcoming tracks when making room. Each guest or linked web session may download up to ten songs at once, and the ten background slots are shared across sessions. Guests use temporary 1 GB caches. Personal caches persist under /data and remain isolated by account. Playback requests have separate priority slots. Upgrading raises the previous 100 GB default to 300 GB once. Smaller limits and saved music quotas are preserved. The existing bond0 settings select the active network card. With adaptive speeds enabled, when other activity exceeds 8 KiB/s or samples are unavailable, jPlay pauses background downloads and holds new discovery requests. In-flight metadata requests can finish. Playback takes priority. Background tasks resume after five quiet seconds. Local development Compose runs without host monitoring.

Automatic shared queue preparation defaults to on and waits for an Android library link. Private accounts and guests prepare their own tracks while open. Linked clients share the background setting and the server can work from the synced queue after clients disconnect. A guest can start standard discovery on the server. Custom searches may need the browser to stay open. Mobile browsers use direct audio by default. Background playback and advancing to another song depend on the browser and operating system.

## Local development

From the repository root build discovery-demo/web with its existing npm build script. Ensure the six local model assets listed in BUILD.md are present. Run `node docker-container/build-geo.cjs` to prepare the checksum-verified DB-IP database and local reader, then `node docker-container/build-engine.cjs` before running `docker compose -f docker-container/compose.yaml up -d --build` and open http://127.0.0.1:4546. Compose binds only to loopback. Use the optional tunnel profile only if a separately managed tunnel is unavailable. Set JPLAY_TUNNEL_FILE to a private token file and use http://jplay:4546 as the origin inside that network.

Run `node --test docker-container/network.test.cjs docker-container/state.test.cjs docker-container/accounts.test.cjs docker-container/identity.test.cjs docker-container/linked-audio.test.cjs` with a Node version supporting node:sqlite. The browser test requires Playwright and a disposable container named jplay-check-179 with tmpfs /data on 127.0.0.1:14546. It refuses to use the regular library. The disposable container uses loopback DNS to keep external catalog requests from populating guest caches during the allocation checks.

```powershell
docker run -d --rm --name jplay-check-179 --dns 127.0.0.1 -p 127.0.0.1:14546:4546 -e JPLAY_ADMIN_PASSWORD_FILE=/data/.admin-password --tmpfs /data:uid=1000,gid=1000,mode=0700 jplay:0.20.179
$env:JPLAY_SMOKE='1'
node --test docker-container/smoke.test.cjs
docker stop jplay-check-179
```
