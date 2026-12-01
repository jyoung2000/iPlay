# Building the Android app from corresponding source

The accompanying source archive is the complete tracked workspace at the commit named in the delivery notes. It includes the root dependency lock/workspace manifests and shared UI sources, not just the nested Android project. Signing keys, installed dependencies, caches and generated outputs are not included.

## Prerequisites

- Node.js >=22.12.0 and pnpm10.33.0, as declared by the root package.json.
- Java17 and Android SDK platform35 with build tools35.0.0.
- Android SDK configured with ANDROID_HOME or a local.properties file outside version control.

## Dependencies and web app

From the archive root:

```sh
pnpm install --frozen-lockfile
npm ci --prefix discovery-demo/web
pnpm --dir discovery-demo/web build
pnpm --dir discovery-demo/web typecheck
pnpm --dir discovery-demo/web test
```

The nested web package pins its own onnxruntime-web dependency with package-lock.json; the root pnpm lock supplies the React/Vite/TypeScript/test toolchain. Shared packages/aqua-ui is read from source.

## Models

Restore the bundled model files to discovery-demo/.data/models. The matching delivered APK contains these exact assets under assets/web/models/: the two model_epoch_36.onnx files and whisper-tiny.en's encoder/decoder ONNX, vocabulary and generation configuration. Copy those entries while retaining their paths relative to assets/web/models/. The Gradle syncWebAssets task lists and validates the required files. Model origin/licensing is documented in discovery-demo/docs/LICENSES.md; the model binaries are not app signing keys.

## Android

From discovery-demo/android:

```sh
./gradlew testDebugUnitTest assembleDebug assembleRelease --no-daemon
```

On Windows bash, invoke ./gradlew.bat instead. APKs are written to app/build/outputs/apk/{debug,release}/. Release signing is optional for local reproduction; without an external keystore.properties in AIRWAVE_SIGNING_DIR or ~/airwave-signing, the release output is unsigned. Generate your own signing key for a new installation; the publisher's private key is deliberately excluded and only the original signing key can update its existing installations.

Compilation tests must pass before judging an APK. Check its package version with aapt2 and verify its signature with apksigner. Reproducible source means identical build inputs, not a promise of byte-identical signing timestamps or local build-environment metadata.
