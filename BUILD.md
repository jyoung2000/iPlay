# Building jPlay 0.20.162 for Android and 0.20.161 for Windows and Docker

The app lives in `discovery-demo/`. Both shells package the same web build. Start from the workspace root. Keep model weights, native tools, local SDK configuration and all signing material outside Git.

## Prerequisites

- Node.js 22.12+ and pnpm 10.33.0 (the root package declares the pinned package manager)
- JDK 17 and Android SDK Platform 35
- Python 3.12+ and `uv` if running the optional server tests
- `unzip` to restore model files from the release APK

## Install pinned dependencies

From the workspace root:

```sh
pnpm install --frozen-lockfile --filter . --filter '@now-playing/aqua-ui...'
npm ci --prefix discovery-demo/web
```

The `discovery-demo/web/` package is not a pnpm workspace member. The root install supplies its pinned TypeScript/Vitest/Vite tools. The filtered install includes the root toolchain and the shared UI dependency closure without installing unrelated monorepo apps.

## Restore bundled models

The release APK contains the model files that are intentionally omitted from this source archive. From the workspace root, with `jplay-0.20.162-vc220-universal.apk` beside it:

```sh
mkdir -p discovery-demo/.data/models/whisper-tiny.en
unzip -p jplay-0.20.162-vc220-universal.apk assets/web/models/model_epoch_36.onnx > discovery-demo/.data/models/model_epoch_36.onnx
unzip -p jplay-0.20.162-vc220-universal.apk assets/web/models/model_epoch_36.onnx.data > discovery-demo/.data/models/model_epoch_36.onnx.data
unzip -p jplay-0.20.162-vc220-universal.apk assets/web/models/whisper-tiny.en/encoder_model_quantized.onnx > discovery-demo/.data/models/whisper-tiny.en/encoder_model_quantized.onnx
unzip -p jplay-0.20.162-vc220-universal.apk assets/web/models/whisper-tiny.en/decoder_model_quantized.onnx > discovery-demo/.data/models/whisper-tiny.en/decoder_model_quantized.onnx
unzip -p jplay-0.20.162-vc220-universal.apk assets/web/models/whisper-tiny.en/vocab.json > discovery-demo/.data/models/whisper-tiny.en/vocab.json
unzip -p jplay-0.20.162-vc220-universal.apk assets/web/models/whisper-tiny.en/generation_config.json > discovery-demo/.data/models/whisper-tiny.en/generation_config.json
```

| Model file | SHA-256 |
|---|---|
| `model_epoch_36.onnx` | `17860403f8fc90aff8ac0632a0741eb5e58d8c0b0ad2fce5ced967274b0ea971` |
| `model_epoch_36.onnx.data` | `2a735b23c2aad7b12d9ffc85334cebcc659c07696d2ff60e2e378da28b6df657` |
| `whisper-tiny.en/encoder_model_quantized.onnx` | `8cc3c6f8563d1b3fbd2c5af9f64c2bed8b020bc593c402d1ef53b9f08fbf1b90` |
| `whisper-tiny.en/decoder_model_quantized.onnx` | `62b1761a6c23961cdabbf7caa25495525d78528a64baacf7e4283c83cb2941f1` |
| `whisper-tiny.en/vocab.json` | `f6bd25a65e4e63ca31360e9fb11c7e4f9a391a78385d640acd814092dd6eee4f` |
| `whisper-tiny.en/generation_config.json` | `132c95ba9db45f4498f2eab3fea7c1d6a174005010f8f6b7d20cfd5e9795996b` |

See `discovery-demo/docs/LICENSES.md` for model/source license information. The model files are required for the bundled Android release build and are intentionally excluded from this archive; the APK contains them.

## Verify and build

```sh
cd discovery-demo/web
node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node ../../node_modules/vitest/vitest.mjs run --root . --dir src
node ../../node_modules/vite/bin/vite.js build
cd ../..
node --test discovery-demo/windows/*.test.cjs
PYTHONPATH= uv run --project discovery-demo/server --frozen pytest -q
cd discovery-demo/android
./gradlew :app:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest :app:assembleRelease
```

## Windows packaging

Use the Windows x64 toolchain with the bundled `yt-dlp.exe`, `spotdl.exe` and `ffmpeg.exe` in `discovery-demo/.data/tools/`. The builder also needs `discovery-demo/launcher/jplay.ico` and the six model files above. On this machine Electron Builder 26.15.3 and Electron 44.1.1 were available. From the workspace root in PowerShell after the web build, run

```powershell
Set-Location discovery-demo/windows
# Only when the local builder is absent
npm.cmd install --no-save --package-lock=false electron-builder@26.15.3
node --test *.test.cjs
.\node_modules\.bin\electron-builder.cmd --config electron-builder.config.cjs --win --x64 --publish never
```

The default output is `windows/release`. Use the setup EXE for regular use. The portable EXE extracts its payload on every launch. The folder scan worker ships in `resources/app.asar.unpacked`. Check both the installer and portable signatures using `Get-AuthenticodeSignature`.

## Android packaging

Configure the Android SDK through untracked `local.properties` or `ANDROID_HOME`. Use JDK 17. From `discovery-demo/android` in PowerShell, after the web build, run

```powershell
.\gradlew.bat :app:testDebugUnitTest :app:assembleRelease
if ($LASTEXITCODE) { throw 'Universal build failed' }
Copy-Item app/build/outputs/apk/release/app-release.apk jplay-0.20.162-vc220-universal.apk
.\gradlew.bat -PjplayArm64Only=true :app:assembleRelease
if ($LASTEXITCODE) { throw 'ARM64 build failed' }
Copy-Item app/build/outputs/apk/release/app-release.apk jplay-0.20.162-vc220-arm64.apk
```

The second build reuses the output path. The universal package includes ARM64 and x86_64 for emulators. Both use `com.nowplaying.discovery`, version code 220. Use `apksigner verify --print-certs` and `aapt dump badging` to check each APK before distribution. Minification is unchanged.

## Docker and release checks

After building the web client, run these commands from the workspace root.

```sh
node docker-container/build-engine.cjs
docker compose -f docker-container/compose.yaml build jplay
node --test docker-container/*.test.cjs
```

Check [the listening rules](AGENTS.md) on each platform. Run browser and storage smoke tests against a fresh, disposable instance with an empty data volume. Use separate instances for tests that expect specific numbers of active listeners.

## Signing

The build reads `AIRWAVE_SIGNING_DIR` or defaults to `~/airwave-signing`. Android uses `keystore.properties` and Windows uses `codesign.properties`. Without credentials the builds are unsigned and the Android filename changes. Keep the previous certs for upgrades. Never include signing files or credentials in source archives.

See the [discovery checks](discovery-demo/docs/plans/2026-12-15-listener-preferences.md) for this release and the [previous playback measurements](discovery-demo/docs/plans/2026-12-14-playback.md) for 0.20.97.
