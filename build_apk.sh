#!/bin/bash
# Builds Voice_Studio.apk from android/ + www/ using only apt packages:
#   apt-get install -y aapt apksigner libandroid-23-java dalvik-exchange zipalign default-jdk-headless
set -euo pipefail
cd "$(dirname "$0")"
OUT=${1:-out}; rm -rf build "$OUT"; mkdir -p build/classes build/assets "$OUT"
JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
KS=${KS:-voice_studio.keystore}; KPASS=${KPASS:-voicestudio}
cp -r www build/assets/www
javac --release 8 -nowarn -cp "$JAR" -d build/classes android/src/com/thebadgamer/voicestudio/*.java
java -cp /usr/share/java/com.android.dx.jar com.android.dx.command.Main --dex --output=build/classes.dex build/classes
aapt package -f -M android/AndroidManifest.xml -S android/res -A build/assets -I "$JAR" -F build/unsigned.apk
( cd build && aapt add unsigned.apk classes.dex >/dev/null )
zipalign -f -p 4 build/unsigned.apk build/aligned.apk
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -storepass "$KPASS" -keypass "$KPASS" -alias voicestudio \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Voice Studio, O=Personal" >/dev/null 2>&1
fi
apksigner sign --ks "$KS" --ks-pass "pass:$KPASS" --key-pass "pass:$KPASS" --out "$OUT/Voice_Studio.apk" build/aligned.apk
apksigner verify --verbose "$OUT/Voice_Studio.apk" | head -6
ls -la "$OUT/Voice_Studio.apk"
