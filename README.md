# Voice Studio

An Android app that turns a script into a two-host podcast using Google Cloud **Chirp 3 HD** British voices, then lets you listen to it. Built for the *Railway History Briefing* series, but it works with any script.

**Defaults:** Emma = **Leda**, George = **Enceladus**, speed 1.00 (change any time; your last choice is remembered).

## On a computer

Download `VoiceStudio.html` from the latest GitHub release and open it in Chrome or Edge. Paste your API key once. Episodes are kept in that browser; use Save for a permanent copy. It is made by `tools/make_html.py` from the same web code as the app (`build_apk.sh` runs it).

## What it does

| Tab | What you do |
|---|---|
| **Studio** | Paste your Google API key once, upload or paste a script, audition voices, tap **Build the full podcast**. |
| **Library** | Search, sort and group episodes; played / unplayed; rename; Up next and auto-play; lock-screen and headset control; captions; save to Downloads; delete. |

- Several podcasts can build at once, keep going in the background and notify you when ready. Scripts can be shared to the app from other apps.
- All 30 en-GB Chirp 3 HD voice samples are bundled, so auditioning is free and works offline.
- Builds MP3 (96 kbps mono, default) or WAV on-device; the other format can be saved on demand.
- Voices card folds away once you've picked; the green **Build** button stays pinned above the tabs.
- Hamburger menu: Settings, AI script-prompt exporter, update check, reload.
- Library can save to, and play from, folders you choose (phone, SD card, synced cloud folder).
- Checks GitHub Releases for updates and installs them from inside the app (see [RELEASING.md](RELEASING.md)).
- Long lines are split automatically to stay under Google's 5,000-byte request limit; failed builds keep the lines already rendered, so you can resume.

## Install

1. Download `Voice_Studio.apk` from the [Releases](../../releases) page (or from your own build, below).
2. Open it on the phone and allow installs from unknown sources when asked.
3. Open the app, paste your Google API key in the yellow box, tap **Save & test key**.

You need a Google Cloud project with the **Cloud Text-to-Speech API** enabled and billing on (Chirp 3 HD has a monthly free allowance). Restrict the key to that API. The key is stored only on your phone and is never part of the APK or this repo.

## Script formats

JSON:

```json
{"title":"Episode title","show":"Show name",
 "sections":[{"title":"Intro","lines":[["E","Emma says this."],["G","George replies."]]}]}
```

Plain text (`.txt` / `.md`):

```
Title: Episode title
# Introduction
Emma: Welcome to the show.
George: Thanks, Emma.
```

`E`/`G`, `Emma`/`George`, `Host 1`/`Host 2` all work. A `#` line starts a new section (longer pause). Spell numbers out so the voices read them naturally.

## Building the APK

No Android Studio or Gradle needed. On Debian/Ubuntu:

```bash
sudo apt-get install -y aapt apksigner libandroid-23-java dalvik-exchange zipalign default-jdk-headless
./build_apk.sh            # -> out/Voice_Studio.apk
```

`build_apk.sh` signs with `voice_studio.keystore` (created on first run if missing, password `voicestudio` unless `KPASS` is set). **Keep that file safe and out of git**: an update only installs over the existing app if it is signed with the same key.

## Layout

```
www/       the app UI (HTML/JS/CSS, bundled voice clips, lamejs MP3 encoder)
android/   thin WebView shell (Java), manifest, icon
tests/     headless-browser tests (phone bridge mocked)
ROADMAP.md planned work, tracked here
```

## Status

Version 1.11 (background builds, Up next, searchable Library). The web layer is tested in a headless browser; the Android shell has been built and signature-verified but is still being proven on real devices. See [ROADMAP.md](ROADMAP.md).
