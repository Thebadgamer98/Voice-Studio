# Releasing a new version

The in-app updater reads the **latest GitHub Release**: the tag (e.g. `v1.2`) is compared with the installed version, and the first `.apk` asset is downloaded.

1. Edit `android/AndroidManifest.xml`: raise `versionCode` by 1 and set `versionName` (e.g. `1.2`). The tag must match `versionName`.
2. Build with the **same keystore as every earlier release**: `./build_apk.sh`. A different key makes Android refuse the update.
3. Copy `out/Voice_Studio.apk` to `dist/Voice_Studio.apk` (the current build lives on `main` there), commit and push.
4. On GitHub: Releases > Draft a new release, tag `v1.2`, attach `out/Voice_Studio.apk`, publish.
5. The app checks once a day and shows an *Update available* banner; Studio > App > *Check for updates* checks on demand.

Notes: the repo must be public for the app to read releases without a token. The updater only downloads from `https://github.com/Thebadgamer98/voice-studio/releases/download/...`. Android asks the user to allow installs from Voice Studio the first time.


## Automatic publishing
Pushing a new `dist/Voice_Studio.apk` to `main` triggers `.github/workflows/release.yml`, which publishes release `v<versionName>` with that APK. No manual GitHub steps.
