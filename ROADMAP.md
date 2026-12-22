# Roadmap

Worked through one item at a time. Tick the box and note the version when an item ships.
Status: `[ ]` not started, `[~]` in progress, `[x]` done.

## Order of work (small and safe first)

1. [x] **Collapsible "3. Voices"** - fold the card down once voices are picked; show just the two chosen names when collapsed; remember open/closed. *Shipped in 1.1.*
2. [x] **Sticky Build button** - "Build the full podcast" pinned at the bottom of the Studio screen, just above the Studio/Library tabs, with progress shown on the button and a thin bar. *Shipped in 1.1.*
3. [x] **Output format option** - choose MP3 (default) or WAV for the saved episode. (WAV is large: about 170 MB for 30 minutes.) *Shipped in 1.1: choice is remembered, the other format can be saved on demand.*
4. [ ] **API usage tracking** - count characters sent to Google per build/preview/audition and show this month and all-time totals against the Chirp 3 HD free allowance. *Feasibility:* Google gives no usage API for a plain key, so this is a local counter for this phone only; the Google Cloud console stays the source of truth. Reset-by-month, never counts cached lines.
5. [x] **Hamburger menu** - Reload, Settings, Check for updates, Export AI prompt. Settings holds output format, defaults, key removal and app/update info. *Shipped in 1.2.*
6. [x] **Script-prompt exporter** - generates a generic prompt to hand to any AI so it writes a script in this app's format. Options: 1 or 2 presenters, audiobook style, brief informative, long deep-dive, tone, target length. The user only supplies the subject. *Shipped in 1.2: prompt page in the menu; copy, share or save as .txt.*
7. [x] **Choose save and play location** - from the Library menu, pick a folder (Android folder picker, so OneDrive/Drive/local all work via their apps) for saving episodes, and play episodes from that folder. *Shipped in 1.2 (needs real-phone proof):* two folder pickers in the Library (save to, and an extra play-from folder). Episodes saved to a folder are stored there as audio plus a small `.json`; the Library merges phone and folder episodes, and folder episodes are fetched to a temporary copy before playing or saving to Downloads. Works with anything Android's folder picker lists (including a OneDrive-synced local folder).
8. [~] **In-app updates** - check the newest GitHub Release, download the APK and hand it to Android's installer. *Built in 1.1* (checks daily and on demand, downloads, hands to Android's installer). *Still to prove:* needs a published GitHub Release with the APK attached, signed with the same key (see RELEASING.md), and the first update tested on a real phone. Updating from 1.0 is manual because 1.0 has no updater.

## Notes and decisions

- The API key is never stored in the repo or APK; it lives in the app on the phone.
- The signing keystore is kept off GitHub. Releases are built locally and attached by hand (or by a CI secret later).
- Background audio with the screen off: done in 1.9 (native player service, see below).

## 1.4
- [x] Episode files in the save folder are named "Show - Title" (was the internal ID); the info file next to it has the same name. Duplicates get " (2)". Older ID-named episodes still show up.
- [x] Script library: every script you upload or paste is saved automatically (Studio > Saved scripts) and copied to a `Scripts` subfolder of your save folder. Tap to reuse, double-tap Delete to remove.

## 1.5
- [x] HE-AAC (.m4a) output, encoded on the phone (24/32/48 kbps). Falls back to HE-AAC at 48 kHz input, then AAC-LC, if the phone's encoder refuses.
- [x] "Test: MP3 vs HE-AAC" button on Studio: same clip as WAV, MP3 and HE-AAC with sizes and MB/hour.

## 1.7
- [x] Update banner (with the Download & install button) now shows on every page, including Settings. Before, "Update available" appeared in Settings but the button was hidden on the Studio tab.

## 1.8
- [x] Fix: the updater rejected GitHub's download URL because the repo is spelled "Voice-Studio" there but the app compared against "voice-studio" ("Update URL is not from the Voice Studio GitHub releases"). The check is now case-insensitive. Apps older than 1.8 cannot self-update past this and must install 1.8 once by hand.

## 1.9 - Listening, lock screen and captions (shipped, needs real-phone proof)
- [x] **Native player service.** Library episodes play in an Android media service, not the web page, so audio keeps going with the screen off and the app closed.
- [x] **Lock-screen / notification card** with title, show, progress, play/pause, back 15 s and forward 30 s.
- [x] **Headphone buttons.** One press = play/pause. Double press (or the Next key) = play/pause by default. Triple press (or the Previous key) = back 15 s by default. Each is changeable in Settings > Listening & captions (play/pause, +30 s, -15 s, next section, previous section, nothing).
- [x] **Listening controls:** section skip, sentence skip, -15 / +30 buttons, seek bar, speed presets 0.75x-2.5x plus fine 0.05 steps, sleep timer (minutes or end of section, with fade), rewind a few seconds when resuming after a pause, remembers position per episode, pauses on unplugging headphones, ducks for other audio.
- [x] **Captions** (all new episodes): sentence-level, timed exactly from the audio, shown under the player with speaker name and the next sentence; on/off and text size.
- [x] **Transcript view:** whole script by section, current line follows playback, tap any line to jump, keep-screen-on option, save as .srt or .txt, share as text.
- [x] **Older episodes:** "Make captions" builds approximate captions from the saved script of the same title.

### Next up: captions
- [ ] Exact timing for older episodes (detect pauses between lines in the audio).
- [ ] Word-by-word highlighting.
- [ ] Captions on the lock-screen card.
- [ ] Search the transcript, and bookmarks / highlights.

### Next up: visuals
- [ ] Cover art per episode (shown on the lock screen and in the Library).
- [ ] Pictures / maps per section, changing with the audio.
- [ ] Waveform seek bar with section marks.
- [ ] Speaker avatars.
- [ ] Export an episode as a captioned video.

### Next up: audio
- [x] Queue and auto-play of the next episode. *Shipped in 1.11.*
- [ ] Configurable skip lengths.
- [ ] Loudness normalisation and optional voice boost.
- [ ] Skip silence.
- [ ] A-B repeat.
- [ ] Opus output (smaller files).
- [ ] Android Auto.

## 1.9.1
- [x] Long scripts: the paste box no longer cuts a paste off at about 20,000 characters. New "Paste from clipboard" button reads the clipboard directly, and the paste box takes the text from the paste event. A parse error near 20,000 characters now says the text was cut off and what to do.

## 1.10
- [x] **Share to Voice Studio.** Share a `.json` / `.txt` script (or plain text, even inside a ```json fence) from any app, or use "Open with", and Voice Studio opens with it loaded and saved to your script library. Share several files at once and choose "Build all" to queue them.
- [x] **Build queue.** Tap Build again while a podcast is building and it joins the queue; each one keeps its own script, voices, speed and format. Settings > Building sets how many run at once (1-3, default 2). Each has its own progress, Cancel / Remove / Try again. Requests to Google are shared (4 at a time) so extra builds do not hammer the key.
- Notes: the queue lives in the open app (closing the app stops builds; lines already rendered are kept, so Try again is quick). Saving to the Library and any HE-AAC / folder copy take turns.

## Computer version (1.10)
- [x] `VoiceStudio.html`: the whole app in one downloadable file, attached to each GitHub release. Open it in Chrome or Edge. Build, queue, captions, transcript, Library (kept in the browser), saved scripts, drag-and-drop scripts, media keys. No HE-AAC, folder picker or in-app install.

## 1.11 - Background builds, Up next, better Library (shipped, needs real-phone proof)
- [x] **Builds keep going in the background** (foreground "Building podcast" notification) and a "Podcast ready" / "Podcast failed" notification when you are elsewhere. Swiping the app away from Recents still ends a build; it is listed as Interrupted next time, with Try again (never restarted by itself, so no surprise API charges).
- [x] **Up next and auto-play.** Up next list, then the unplayed episodes below the current one in the Library's order. Runs in the player service, so it works with the screen off. Switch in Settings. Folder episodes are not auto-queued.
- [x] **Library:** search, sort (newest, oldest, title, longest), group by show, All / Unplayed / Played, mark played, rename title and show (phone episodes).

### Ideas suggested, not yet picked
- [ ] Move episodes between phone and computer.
- [ ] Script checker before building.
- [ ] Pronunciation list (place names).
