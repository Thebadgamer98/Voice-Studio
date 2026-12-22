#!/bin/bash
# Builds Voice_Studio.apk from android/ + www/ using only apt packages:
#   apt-get install -y aapt apksigner libandroid-23-java dalvik-exchange zipalign default-jdk-headless
# The signing key voice_studio.keystore MUST be the same one as every earlier release (see RELEASING.md).
set -euo pipefail
cd "$(dirname "$0")"
OUT=${1:-out}; rm -rf build "$OUT"; mkdir -p build/classes build/assets "$OUT"
JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
KS=${KS:-voice_studio.keystore}; KPASS=${KPASS:-voicestudio}
if [ ! -f "$KS" ] && [ -z "${ALLOW_NEW_KEY:-}" ]; then
  echo "ERROR: $KS not found. Releases must be signed with the original key or updates will not install." >&2
  echo "       Copy the original voice_studio.keystore here (or set ALLOW_NEW_KEY=1 for a throw-away test build)." >&2
  exit 1
fi
cp -r www build/assets/www
# aapt (android-23) cannot compile android:foregroundServiceType; use a stand-in and patch the binary (tools/patch_fgs_type.py)
if ! grep -q 'android:foregroundServiceType="mediaPlayback"' android/AndroidManifest.xml; then echo "manifest lost its foregroundServiceType" >&2; exit 1; fi
sed 's/android:foregroundServiceType="mediaPlayback"/android:priority="2"/; s/android:foregroundServiceType="dataSync"/android:priority="1"/' android/AndroidManifest.xml > build/AndroidManifest.xml
javac --release 8 -nowarn -cp "$JAR" -d build/classes android/src/com/thebadgamer/voicestudio/*.java
java -cp /usr/share/java/com.android.dx.jar com.android.dx.command.Main --dex --output=build/classes.dex build/classes
aapt package -f -M build/AndroidManifest.xml -S android/res -A build/assets -I "$JAR" -F build/unsigned.apk
( cd build && aapt add unsigned.apk classes.dex >/dev/null )
python3 tools/patch_fgs_type.py build/unsigned.apk
zipalign -f -p 4 build/unsigned.apk build/aligned.apk
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -storepass "$KPASS" -keypass "$KPASS" -alias voicestudio \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Voice Studio, O=Personal" >/dev/null 2>&1
fi
apksigner sign --ks "$KS" --ks-pass "pass:$KPASS" --key-pass "pass:$KPASS" --out "$OUT/Voice_Studio.apk" build/aligned.apk
apksigner verify --verbose "$OUT/Voice_Studio.apk" | head -6
ls -la "$OUT/Voice_Studio.apk"

# the computer version: one self-contained page made from the same web code
python3 tools/make_html.py
