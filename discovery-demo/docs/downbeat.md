# Downbeat audio downloads

In **Settings → Music sources → Downbeat**, paste a YouTube or YouTube Music
link and choose **Download MP3**. You can use it as a guest. The form saves
one recording. For a watch link with a playlist, only the selected video ID
is used. Move to the existing playlist controls for a saved list.

The source uses the audio path from
[Downbeat server.py](https://github.com/jyoung2000/Downbeat/blob/a06f01fee9b7f3d97167c1e17d41816d96834e9f/server.py#L53-L69).
It runs with jPlay's own yt-dlp and FFmpeg, so Android and Docker do not
need a Windows PC, a second web service, an API key or a Google account.
Only download audio you have permission to save.

- The form discards timestamps and sharing parameters. It checks for the
  same video ID under other public watch hosts in the current library.
  A missing recording starts a foreground, single-recording download with
  no YouTube cookies. An existing file can be exported during a provider pause.
- Anonymous YouTube downloads, including preloads used by Android Auto, use
  Downbeat's audio selection. The cache keeps the original codec. Regular
  downloads keep the listener's preferred format and signed-in behavior.
- The explicit MP3 export converts the finished file with FFmpeg at VBR
  quality 0. Existing MP3 files are copied. Android and Windows use their
  file pickers. Docker sends the MP3 to the current browser. A browser song
  button can also prepare an uncached YouTube track before exporting it.
- There is no new daily quota or bandwidth cap. Existing queue, storage,
  session and network controls still apply. YouTube can refuse anonymous
  access or throttle requests. The source respects pauses and never changes
  the selected recording to work around an unavailable video.

## Discover queue

Choose **Download now playing queue as ZIP** in Discover. jPlay checks the
whole visible queue, including rows beyond the preload window. Downbeat
reuses held YouTube and YouTube Music audio and prepares missing recordings
one at a time. A repeated video is fetched once and included at each of its
original positions. Other available recordings keep their positions too.
The single-song MP3 button can also fetch a missing YouTube recording.

Keep the app open until the ZIP is ready. **Stop** ends preparation without
interrupting a shared download already in progress. Expand the unavailable
songs report to see which rows need another try. During a provider pause or
storage shortage jPlay still checks for local copies. A changed account
stops the pending export. The usual cache and destination limits apply.

## Checks

The shared web tests are in `src/downbeat.test.tsx` under `discovery-demo/web`.
The Windows worker tests use controlled subprocesses. The Docker guest test
in `docker-container/queue-export.test.cjs` checks separate browser sessions.
Android has JVM tests and an offline device test that exports a generated WAV
and checks for non-silent decoded MP3 samples.

The optional Android live check requires an isolated debug build with
`-PjplayIsolatedQa=true` and instrumentation argument `-e downbeatLive 1`.
It uses a short spoken clip and checks that the file was absent at the start.
Live results depend on the device's network and YouTube availability.
