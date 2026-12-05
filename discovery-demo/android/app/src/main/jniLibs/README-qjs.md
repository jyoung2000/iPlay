# libqjs.so (YT-COOKIES-RUNTIME-001)

QuickJS-ng v0.18.0 `qjs`, the official static-pie release binaries (`qjs-linux-aarch64`, `qjs-linux-x86_64`) from
https://github.com/quickjs-ng/quickjs/releases/tag/v0.18.0 (MIT licence), renamed `libqjs.so` so Android unpacks them
executable into the app's native library folder (`useLegacyPackaging`). yt-dlp uses it as the JavaScript runtime for
signed-in YouTube runs (`--js-runtimes quickjs:<path>`): signed in, YouTube's stream links need a JavaScript challenge
solved. Measured 2026-12-05: runs on the owner's Galaxy S23 Ultra; with it yt-dlp got audio for an age-restricted video.
