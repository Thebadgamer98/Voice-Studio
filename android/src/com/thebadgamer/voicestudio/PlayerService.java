package com.thebadgamer.voicestudio;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.view.KeyEvent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;

/**
 * Plays library episodes natively so they keep going with the screen off, show a
 * lock-screen / notification media card, and answer headset buttons.
 * Everything here runs on the main thread. The web page sends commands as intents
 * (see MainActivity.Bridge) and reads the s* snapshot fields below.
 */
public class PlayerService extends Service {
    static final String PFX = "com.thebadgamer.voicestudio.";
    static final String A_LOAD = PFX + "LOAD", A_PLAY = PFX + "PLAY", A_PAUSE = PFX + "PAUSE", A_TOGGLE = PFX + "TOGGLE",
            A_SEEK = PFX + "SEEK", A_SKIP = PFX + "SKIP", A_RATE = PFX + "RATE", A_SLEEP = PFX + "SLEEP",
            A_CHAPTER = PFX + "CHAPTER", A_STOP = PFX + "STOP", A_MEDIA = PFX + "MEDIA",
            A_BACK = PFX + "BACK", A_FWD = PFX + "FWD", A_NEXTCH = PFX + "NEXTCH", A_PREVCH = PFX + "PREVCH";
    private static final String CHANNEL = "playback";
    private static final int NID = 17;
    static final int BACK_MS = 15000, FWD_MS = 30000;
    private static final long TAP_MS = 280, IDLE_MS = 20 * 60 * 1000L;

    /* ---- snapshot read by the web page ---- */
    static volatile String sId = "", sErr = "";
    static volatile int sPos = 0, sDur = 0, sSeq = 0;
    static volatile boolean sPlaying = false, sReady = false, sEnded = false;
    static volatile double sRate = 1.0;
    static volatile long sSleep = -1;           // ms of listening left on the sleep timer, -1 = off

    static String stateJson() {
        return "{\"id\":" + JSONObject.quote(sId) + ",\"pos\":" + sPos + ",\"dur\":" + sDur + ",\"playing\":" + sPlaying
                + ",\"ready\":" + sReady + ",\"ended\":" + sEnded + ",\"rate\":" + sRate + ",\"sleep\":" + sSleep
                + ",\"err\":" + JSONObject.quote(sErr) + ",\"seq\":" + sSeq + "}";
    }

    /** Send a command to the service. fg = this may need to start playing (the service then goes foreground). */
    static void send(Context c, Intent i, boolean fg) {
        i.setClass(c, PlayerService.class);
        try {
            if (fg && Build.VERSION.SDK_INT >= 26) {
                Context.class.getMethod("startForegroundService", Intent.class).invoke(c, i);
            } else c.startService(i);
        } catch (Exception e) {
            try { c.startService(i); } catch (Exception e2) { sErr = "Could not start the player: " + e2; }
        }
    }

    private SharedPreferences prefs;
    private AudioManager am;
    private NotificationManager nm;
    private MediaSession session;
    private Cb cb;
    private final Handler h = new Handler(Looper.getMainLooper());
    private MediaPlayer mp;
    private Bitmap art;

    private String id = "", ext = "mp3", title = "", show = "", chJson = "[]";
    private int[] chStart = new int[0];
    private String[] chTitle = new String[0];
    private int curCh = -1;
    private boolean ready, playing, wantPlay, ended, seekingForStart, duck, resumeOnGain, focused, fg, noisyOn;
    private int startSeekMs;
    private float rate = 1f, fade = 1f;
    private long lastTick, lastSave, pausedAt;
    private int sleepMode;                       // 0 off, 1 minutes, 2 end of section
    private long sleepLeftMs;
    private int sleepEndPos;
    private int taps;

    @Override
    public void onCreate() {
        super.onCreate();
        prefs = getSharedPreferences("vs", 0);
        am = (AudioManager) getSystemService(AUDIO_SERVICE);
        nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        makeChannel();
        int ic = res("ic_launcher");
        if (ic != 0) { try { art = BitmapFactory.decodeResource(getResources(), ic); } catch (Exception e) { } }
        session = new MediaSession(this, "VoiceStudio");
        cb = new Cb();
        session.setCallback(cb);
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        try {
            Intent mb = new Intent(Intent.ACTION_MEDIA_BUTTON);
            mb.setClass(this, MediaButtonReceiver.class);
            // mutable: the system adds the KeyEvent to this intent
            session.setMediaButtonReceiver(PendingIntent.getBroadcast(this, 0, mb,
                    PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? 0x02000000 : 0)));
        } catch (Exception e) { }
        try { session.setSessionActivity(contentIntent()); } catch (Exception e) { }
        rate = prefs.getFloat("rate", 1f);
        sRate = rate;
    }

    @Override public IBinder onBind(Intent in) { return null; }

    @Override
    public int onStartCommand(Intent in, int flags, int startId) {
        String a = in == null ? null : in.getAction();
        if (a == null) { if (mp == null) stopSelf(); return START_NOT_STICKY; }
        try { handle(a, in); }
        catch (Exception e) { sErr = "Player error: " + e; publish(); }
        if (mp == null && !playing) stopSelfClean();
        return START_NOT_STICKY;
    }

    private void handle(String a, Intent in) {
        // Started with startForegroundService: must call startForeground quickly.
        if (a.equals(A_LOAD) || a.equals(A_PLAY) || a.equals(A_TOGGLE) || a.equals(A_MEDIA)) goForeground();
        if (a.equals(A_LOAD)) doLoad(in);
        else if (a.equals(A_MEDIA)) {
            KeyEvent ke = in.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
            if (mp == null && !restoreLast(false)) return;
            if (ke != null) cb.onMediaButtonEvent(new Intent(Intent.ACTION_MEDIA_BUTTON).putExtra(Intent.EXTRA_KEY_EVENT, ke));
        }
        else if (a.equals(A_PLAY)) startPlayOrRestore();
        else if (a.equals(A_TOGGLE)) toggle();
        else if (a.equals(A_PAUSE)) pausePlay(true);
        else if (a.equals(A_SEEK)) seekTo(in.getIntExtra("ms", 0));
        else if (a.equals(A_SKIP)) skip(in.getIntExtra("ms", 0));
        else if (a.equals(A_BACK)) skip(-BACK_MS);
        else if (a.equals(A_FWD)) skip(FWD_MS);
        else if (a.equals(A_NEXTCH)) nextChapter();
        else if (a.equals(A_PREVCH)) prevChapter();
        else if (a.equals(A_CHAPTER)) { if (in.getIntExtra("dir", 1) > 0) nextChapter(); else prevChapter(); }
        else if (a.equals(A_RATE)) setRate((float) in.getDoubleExtra("rate", 1.0));
        else if (a.equals(A_SLEEP)) setSleep(in.getIntExtra("min", 0));
        else if (a.equals(A_STOP)) {
            String only = in.getStringExtra("id");
            if (only == null || only.length() == 0 || only.equals(id)) { savePos(); stopSelfClean(); }
        }
    }

    /* ---------- loading ---------- */

    private void doLoad(Intent in) {
        String nid = in.getStringExtra("id");
        if (nid == null || !nid.matches("[A-Za-z0-9_-]{1,64}")) { sErr = "Bad episode id."; publish(); return; }
        boolean auto = in.getBooleanExtra("auto", true);
        setRateQuiet((float) in.getDoubleExtra("rate", rate));
        String chj = in.getStringExtra("chapters");
        if (nid.equals(id) && mp != null) {          // already loaded: just carry on
            if (chj != null) parseChapters(chj);
            if (ended && auto) { startSeekMs = 0; seekTo(0); }
            if (auto) startPlay(); else { publish(); notifyNow(); }
            return;
        }
        File f = audioFile(nid);
        if (f == null) { sErr = "That episode's audio file was not found on the phone."; sId = nid; sReady = false; publish(); return; }
        startLoad(nid, in.getStringExtra("ext"), in.getStringExtra("title"), in.getStringExtra("show"),
                in.getIntExtra("startMs", 0), auto, chj == null ? "[]" : chj, f);
    }

    private void startLoad(String nid, String x, String t, String s, int startMs, boolean auto, String chj, File f) {
        if (mp != null) { savePos(); releasePlayer(); }
        id = nid; ext = x == null ? "mp3" : x; title = t == null ? "" : t; show = s == null ? "" : s;
        parseChapters(chj);
        curCh = -1; ready = false; playing = false; ended = false; wantPlay = auto; seekingForStart = false;
        startSeekMs = Math.max(0, startMs); fade = 1f; duck = false; sleepMode = 0; sSleep = -1; pausedAt = 0;
        sId = id; sSeq++; sReady = false; sEnded = false; sErr = ""; sPos = startSeekMs; sDur = 0; sPlaying = false;
        rememberLast();
        try {
            mp = new MediaPlayer();
            final MediaPlayer me = mp;
            me.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            me.setAudioAttributes(new AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .setUsage(AudioAttributes.USAGE_MEDIA).build());
            me.setDataSource(f.getPath());
            me.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                public void onPrepared(MediaPlayer p) { if (p == mp) onReady(p); }
            });
            me.setOnSeekCompleteListener(new MediaPlayer.OnSeekCompleteListener() {
                public void onSeekComplete(MediaPlayer p) {
                    if (p != mp) return;
                    if (seekingForStart) { seekingForStart = false; afterReady(); }
                    else { try { sPos = p.getCurrentPosition(); } catch (Exception e) { } publishSession(); }
                }
            });
            me.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                public void onCompletion(MediaPlayer p) { if (p == mp) onEnded(); }
            });
            me.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                public boolean onError(MediaPlayer p, int what, int extra) {
                    if (p != mp) return true;
                    sErr = "Playback error (" + what + "/" + extra + "). Try opening the episode again.";
                    playing = false; ready = false; wantPlay = false; h.removeCallbacks(tick);
                    publish(); notifyNow();
                    return true;
                }
            });
            me.prepareAsync();
        } catch (Exception e) {
            sErr = "Could not open the episode: " + e;
            releasePlayer(); publish();
            return;
        }
        try { session.setActive(true); } catch (Exception e) { }
        updateMetadata(); publishSession(); notifyNow();
    }

    private void onReady(MediaPlayer p) {
        ready = true; sReady = true;
        try { sDur = p.getDuration(); } catch (Exception e) { }
        int s = startSeekMs; startSeekMs = 0;
        if (s > 1000 && s < sDur - 1000) {
            seekingForStart = true; sPos = s; seekRaw(s);
            final int sq = sSeq;
            h.postDelayed(new Runnable() {          // some phones never report the seek: do not hang
                public void run() { if (seekingForStart && sq == sSeq) { seekingForStart = false; afterReady(); } }
            }, 1500);
        } else afterReady();
    }

    private void afterReady() {
        updateMetadata();
        if (wantPlay) startPlay(); else { publish(); notifyNow(); }
    }

    /** Restore the last episode (after the service was stopped). */
    private boolean restoreLast(boolean play) {
        try {
            String j = prefs.getString("last", null);
            if (j == null) return false;
            JSONObject o = new JSONObject(j);
            String nid = o.getString("id");
            File f = audioFile(nid);
            if (f == null) { sErr = "The last episode is no longer on the phone. Open it from the Library."; return false; }
            startLoad(nid, o.optString("ext", "mp3"), o.optString("title", ""), o.optString("show", ""),
                    prefs.getInt("pos_" + nid, 0), play, o.optString("ch", "[]"), f);
            return true;
        } catch (Exception e) { return false; }
    }

    private void rememberLast() {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id); o.put("ext", ext); o.put("title", title); o.put("show", show); o.put("ch", chJson);
            prefs.edit().putString("last", o.toString()).apply();
        } catch (Exception e) { }
    }

    private File audioFile(String eid) {
        String[] xs = {"mp3", "wav", "m4a"};
        File pods = new File(getFilesDir(), "podcasts"), pd = new File(getCacheDir(), "play");
        for (String x : xs) { File f = new File(pods, eid + "." + x); if (f.isFile()) return f; }
        for (String x : xs) { File f = new File(pd, eid + "." + x); if (f.isFile()) return f; }
        return null;
    }

    private void parseChapters(String j) {
        chJson = j == null ? "[]" : j;
        try {
            JSONArray a = new JSONArray(chJson);
            chStart = new int[a.length()]; chTitle = new String[a.length()];
            for (int i = 0; i < a.length(); i++) {
                JSONArray c = a.getJSONArray(i);
                chTitle[i] = c.optString(0, ""); chStart[i] = (int) c.optLong(1, 0);
            }
        } catch (Exception e) { chStart = new int[0]; chTitle = new String[0]; }
    }

    private int chapterAt(int pos) {
        int r = chStart.length > 0 ? 0 : -1;
        for (int i = 0; i < chStart.length; i++) if (chStart[i] <= pos + 250) r = i;
        return r;
    }

    /* ---------- transport ---------- */

    private int curPos() {
        try { if (mp != null && ready) return mp.getCurrentPosition(); } catch (Exception e) { }
        return sPos;
    }

    private void startPlayOrRestore() {
        if (mp == null) { if (!restoreLast(true)) { publish(); } }
        else startPlay();
    }

    private void toggle() {
        if (mp != null && (playing || (wantPlay && !ready))) pausePlay(true);
        else startPlayOrRestore();
    }

    private void startPlay() {
        if (mp == null) return;
        wantPlay = true;
        if (!ready) { publish(); return; }
        if (!requestFocus()) { wantPlay = false; sErr = "Another app is using the audio right now."; publish(); notifyNow(); return; }
        try {
            int cur = curPos();
            if (ended || (sDur > 0 && cur >= sDur - 300)) { seekRaw(0); sPos = 0; }
            else if (pausedAt > 0 && SystemClock.elapsedRealtime() - pausedAt > 60000) {
                int back = prefs.getInt("rewind", 3) * 1000;       // back up a little after a long break
                if (back > 0 && cur > back) { seekRaw(cur - back); sPos = cur - back; }
            }
            mp.start();
        } catch (Exception e) { sErr = "Could not start playback: " + e; wantPlay = false; publish(); return; }
        playing = true; ended = false; sErr = "";
        applyRate(); applyVolume();
        registerNoisy();
        h.removeCallbacks(idleStop);
        lastTick = SystemClock.elapsedRealtime(); lastSave = lastTick;
        h.removeCallbacks(tick); h.post(tick);
        publish(); notifyNow();
    }

    private void pausePlay(boolean abandonFocus) {
        wantPlay = false;
        if (mp != null && ready) {
            try { if (mp.isPlaying()) mp.pause(); sPos = mp.getCurrentPosition(); } catch (Exception e) { }
        }
        boolean was = playing;
        playing = false;
        if (was) pausedAt = SystemClock.elapsedRealtime();
        h.removeCallbacks(tick);
        unregisterNoisy();
        if (abandonFocus && focused) { try { am.abandonAudioFocus(focusListener); } catch (Exception e) { } focused = false; }
        savePos();
        publish(); notifyNow();
        h.removeCallbacks(idleStop); h.postDelayed(idleStop, IDLE_MS);
    }

    private void onEnded() {
        playing = false; ended = true; wantPlay = false;
        h.removeCallbacks(tick); unregisterNoisy();
        if (focused) { try { am.abandonAudioFocus(focusListener); } catch (Exception e) { } focused = false; }
        sPos = sDur;
        prefs.edit().remove("pos_" + id).apply();
        synchronized (PlayerService.class) {
            String d = prefs.getString("done_ids", "");
            prefs.edit().putString("done_ids", d.length() == 0 ? id : d + "," + id).apply();
        }
        if (sleepMode == 2) { sleepMode = 0; sSleep = -1; }      // "end of section" at the last section: stop here
        else if (playNextQueued()) return;
        pausedAt = SystemClock.elapsedRealtime();
        publish(); notifyNow();
        h.removeCallbacks(idleStop); h.postDelayed(idleStop, IDLE_MS);
    }

    /** Start the next episode from the queue the page stored. Works with the screen off and the app closed. */
    private boolean playNextQueued() {
        try {
            JSONArray q = new JSONArray(prefs.getString("queue", "[]"));
            for (int i = 0; i < q.length(); i++) {
                JSONObject o = q.getJSONObject(i);
                String nid = o.getString("id");
                File f = nid.equals(id) ? null : audioFile(nid);
                if (f == null) continue;
                JSONArray rest = new JSONArray();
                for (int k = i + 1; k < q.length(); k++) rest.put(q.getJSONObject(k));
                prefs.edit().putString("queue", rest.toString()).apply();
                int mode = sleepMode; long left = sleepLeftMs;
                startLoad(nid, o.optString("ext", "mp3"), o.optString("title", ""), o.optString("show", ""),
                        prefs.getInt("pos_" + nid, 0), true, o.optString("ch", "[]"), f);
                if (mode == 1) { sleepMode = 1; sleepLeftMs = left; sSleep = left; }     // the timer carries over
                return true;
            }
        } catch (Exception e) { sErr = "Could not start the next episode: " + e; }
        return false;
    }

    private void seekRaw(int ms) {
        try {
            if (Build.VERSION.SDK_INT >= 26) { MediaPlayer.class.getMethod("seekTo", long.class, int.class).invoke(mp, (long) ms, 3); return; }
        } catch (Exception e) { }
        mp.seekTo(ms);
    }

    private void seekTo(int ms) {
        if (mp == null || !ready) { startSeekMs = Math.max(0, ms); sPos = startSeekMs; publishSession(); return; }
        ms = Math.max(0, Math.min(ms, Math.max(0, sDur - 100)));
        try { seekRaw(ms); } catch (Exception e) { return; }
        sPos = ms; ended = false; sEnded = false;
        int c = chapterAt(ms); if (c != curCh) { curCh = c; updateMetadata(); }
        publishSession();
        if (!playing) savePos();
    }

    private void skip(int delta) { seekTo(curPos() + delta); }

    private void nextChapter() {
        int pos = curPos(), c = chapterAt(pos);
        if (c >= 0 && c + 1 < chStart.length) seekTo(chStart[c + 1]);
    }

    private void prevChapter() {
        int pos = curPos(), c = chapterAt(pos);
        if (c < 0) { seekTo(0); return; }
        if (pos - chStart[c] > 3000 || c == 0) seekTo(chStart[c]); else seekTo(chStart[c - 1]);
    }

    private void setRateQuiet(float r) {
        rate = Math.max(0.5f, Math.min(3f, r)); sRate = rate;
        prefs.edit().putFloat("rate", rate).apply();
    }

    private void setRate(float r) { setRateQuiet(r); applyRate(); publishSession(); }

    private void applyRate() {
        sRate = rate;
        if (Build.VERSION.SDK_INT < 23 || mp == null || !ready || !playing) return;
        try { PlaybackParams pp = mp.getPlaybackParams(); pp.setSpeed(rate); mp.setPlaybackParams(pp); } catch (Exception e) { }
    }

    private void applyVolume() {
        if (mp == null) return;
        float v = (duck ? 0.3f : 1f) * fade;
        try { mp.setVolume(v, v); } catch (Exception e) { }
    }

    private void setSleep(int m) {
        fade = 1f; applyVolume();
        if (m == 0) { sleepMode = 0; sSleep = -1; }
        else if (m < 0) {
            sleepMode = 2;
            int c = chapterAt(curPos());
            sleepEndPos = (c >= 0 && c + 1 < chStart.length) ? chStart[c + 1] : (sDur > 0 ? sDur : Integer.MAX_VALUE);
            sSleep = (long) ((sleepEndPos - curPos()) / rate);
        } else { sleepMode = 1; sleepLeftMs = m * 60000L; sSleep = sleepLeftMs; }
    }

    private final Runnable tick = new Runnable() {
        public void run() {
            if (mp == null || !playing) return;
            long now = SystemClock.elapsedRealtime(), dt = now - lastTick;
            lastTick = now;
            int pos = curPos();
            sPos = pos;
            if (sleepMode != 0) {
                long left;
                if (sleepMode == 1) { sleepLeftMs -= dt; left = sleepLeftMs; }
                else left = (long) ((sleepEndPos - pos) / rate);
                sSleep = Math.max(0, left);
                float f = left < 8000 ? Math.max(0f, left / 8000f) : 1f;
                if (f != fade) { fade = f; applyVolume(); }
                if (left <= 0) {
                    sleepMode = 0; sSleep = -1;
                    pausePlay(true);
                    fade = 1f; applyVolume();
                    return;
                }
            }
            int c = chapterAt(pos);
            if (c != curCh) { curCh = c; updateMetadata(); notifyNow(); }
            if (now - lastSave > 5000) { lastSave = now; savePos(); }
            h.postDelayed(this, 400);
        }
    };

    private final Runnable idleStop = new Runnable() {
        public void run() { if (!playing) { savePos(); stopSelfClean(); } }
    };

    private final Runnable tapRun = new Runnable() {
        public void run() {
            int n = taps; taps = 0;
            if (n == 1) toggle();
            else if (n == 2) runMapped("hp_dbl", "toggle");
            else if (n >= 3) runMapped("hp_tri", "back15");
        }
    };

    /** Headset double-tap / triple-tap (and Next / Previous keys) do what Settings says. */
    private void runMapped(String key, String def) {
        String m = prefs.getString(key, def);
        if ("toggle".equals(m)) toggle();
        else if ("fwd30".equals(m)) skip(FWD_MS);
        else if ("back15".equals(m)) skip(-BACK_MS);
        else if ("next".equals(m)) nextChapter();
        else if ("prev".equals(m)) prevChapter();
    }

    private void savePos() {
        if (id.length() == 0 || !ready || ended) return;
        prefs.edit().putInt("pos_" + id, curPos()).apply();
    }

    private void stopSelfClean() {
        h.removeCallbacks(tick);
        releasePlayer();
        try { stopForeground(true); } catch (Exception e) { }
        fg = false;
        try { nm.cancel(NID); } catch (Exception e) { }
        stopSelf();
    }

    private void releasePlayer() {
        h.removeCallbacks(tick);
        if (mp != null) {
            try { mp.setOnPreparedListener(null); mp.setOnCompletionListener(null); mp.setOnErrorListener(null); mp.setOnSeekCompleteListener(null); } catch (Exception e) { }
            try { mp.release(); } catch (Exception e) { }
            mp = null;
        }
        ready = false; playing = false; sReady = false; sPlaying = false;
        if (focused) { try { am.abandonAudioFocus(focusListener); } catch (Exception e) { } focused = false; }
        unregisterNoisy();
    }

    @Override
    public void onDestroy() {
        savePos();
        h.removeCallbacksAndMessages(null);
        releasePlayer();
        try { session.setActive(false); session.release(); } catch (Exception e) { }
        try { nm.cancel(NID); } catch (Exception e) { }
        super.onDestroy();
    }

    /* ---------- audio focus and unplugging ---------- */

    private final AudioManager.OnAudioFocusChangeListener focusListener = new AudioManager.OnAudioFocusChangeListener() {
        public void onAudioFocusChange(int c) {
            if (c == AudioManager.AUDIOFOCUS_LOSS) { resumeOnGain = false; focused = false; if (playing) pausePlay(false); }
            else if (c == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) { if (playing) { resumeOnGain = true; pausePlay(false); } }
            else if (c == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) { duck = true; applyVolume(); }
            else if (c == AudioManager.AUDIOFOCUS_GAIN) { duck = false; applyVolume(); if (resumeOnGain) { resumeOnGain = false; startPlay(); } }
        }
    };

    private boolean requestFocus() {
        if (focused) return true;
        try { focused = am.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED; }
        catch (Exception e) { focused = true; }
        return focused;
    }

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            if (i != null && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(i.getAction()) && playing) pausePlay(true);
        }
    };

    private void registerNoisy() {
        if (noisyOn) return;
        try { registerReceiver(noisy, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)); noisyOn = true; } catch (Exception e) { }
    }

    private void unregisterNoisy() {
        if (!noisyOn) return;
        try { unregisterReceiver(noisy); } catch (Exception e) { }
        noisyOn = false;
    }

    /* ---------- lock-screen card, notification, snapshot ---------- */

    private int res(String name) { return getResources().getIdentifier(name, "drawable", getPackageName()); }

    private void makeChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            Class<?> cc = Class.forName("android.app.NotificationChannel");
            Object ch = cc.getConstructor(String.class, CharSequence.class, int.class).newInstance(CHANNEL, "Playback", 2);
            cc.getMethod("setShowBadge", boolean.class).invoke(ch, false);
            nm.getClass().getMethod("createNotificationChannel", cc).invoke(nm, ch);
        } catch (Exception e) { }
    }

    private PendingIntent contentIntent() {
        Intent i = new Intent(this, MainActivity.class);
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
    }

    private PendingIntent act(String action, boolean needsFg, int req) {
        Intent i = new Intent(action);
        i.setClass(this, PlayerService.class);
        int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        if (needsFg && Build.VERSION.SDK_INT >= 26) {
            try {
                return (PendingIntent) PendingIntent.class.getMethod("getForegroundService", Context.class, int.class, Intent.class, int.class)
                        .invoke(null, this, req, i, fl);
            } catch (Exception e) { }
        }
        return PendingIntent.getService(this, req, i, fl);
    }

    private String subtitle() {
        if (curCh >= 0 && curCh < chTitle.length && chTitle[curCh].length() > 0) return chTitle[curCh];
        return show;
    }

    private Notification buildNotification() {
        Notification.Builder b = new Notification.Builder(this);
        if (Build.VERSION.SDK_INT >= 26) {
            try { Notification.Builder.class.getMethod("setChannelId", String.class).invoke(b, CHANNEL); } catch (Exception e) { }
        }
        int small = res("ic_stat");
        b.setSmallIcon(small != 0 ? small : android.R.drawable.ic_media_play);
        b.setContentTitle(title.length() > 0 ? title : "Voice Studio");
        b.setContentText(sErr.length() > 0 && !playing ? sErr : subtitle());
        if (art != null) b.setLargeIcon(art);
        b.setContentIntent(contentIntent());
        b.setOnlyAlertOnce(true);
        b.setShowWhen(false);
        b.setOngoing(playing);
        b.setVisibility(Notification.VISIBILITY_PUBLIC);
        b.setCategory(Notification.CATEGORY_TRANSPORT);
        boolean chap = chStart.length > 1;
        int n = 0, iBack, iPlay, iFwd;
        if (chap) { b.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Previous section", act(A_PREVCH, false, 1)).build()); n++; }
        int rb = res("ic_back15"), rf = res("ic_fwd30");
        iBack = n++;
        b.addAction(new Notification.Action.Builder(rb != 0 ? rb : android.R.drawable.ic_media_rew, "Back 15 seconds", act(A_BACK, false, 2)).build());
        iPlay = n++;
        if (playing) b.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause, "Pause", act(A_PAUSE, false, 3)).build());
        else b.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_play, "Play", act(A_PLAY, true, 4)).build());
        iFwd = n++;
        b.addAction(new Notification.Action.Builder(rf != 0 ? rf : android.R.drawable.ic_media_ff, "Forward 30 seconds", act(A_FWD, false, 5)).build());
        if (chap) b.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "Next section", act(A_NEXTCH, false, 6)).build());
        b.setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(iBack, iPlay, iFwd));
        return b.build();
    }

    private void goForeground() {
        try { startForeground(NID, buildNotification()); fg = true; }
        catch (Exception e) { fg = false; sErr = "Could not start the media service: " + e; }
    }

    private void notifyNow() {
        if (id.length() == 0) return;
        if (playing || (wantPlay && !ready)) { goForeground(); return; }
        try {
            if (fg) { stopForeground(false); fg = false; }
            nm.notify(NID, buildNotification());
        } catch (Exception e) { }
    }

    private void updateMetadata() {
        try {
            MediaMetadata.Builder b = new MediaMetadata.Builder();
            String sub = subtitle();
            b.putString(MediaMetadata.METADATA_KEY_TITLE, title);
            b.putString(MediaMetadata.METADATA_KEY_ARTIST, (sub.length() > 0 && !sub.equals(show) && show.length() > 0) ? show + " \u00B7 " + sub : show);
            b.putString(MediaMetadata.METADATA_KEY_ALBUM, show);
            b.putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, sub);
            b.putLong(MediaMetadata.METADATA_KEY_DURATION, sDur);
            if (art != null) { b.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art); b.putBitmap(MediaMetadata.METADATA_KEY_ART, art); }
            session.setMetadata(b.build());
        } catch (Exception e) { }
    }

    private void publishSession() {
        try {
            int st = playing ? PlaybackState.STATE_PLAYING : ((wantPlay && !ready) ? PlaybackState.STATE_BUFFERING : PlaybackState.STATE_PAUSED);
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SEEK_TO
                    | PlaybackState.ACTION_STOP | PlaybackState.ACTION_FAST_FORWARD | PlaybackState.ACTION_REWIND;
            if (chStart.length > 1) actions |= PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS;
            PlaybackState.Builder b = new PlaybackState.Builder();
            b.setActions(actions);
            b.setState(st, sPos, playing ? rate : 0f, SystemClock.elapsedRealtime());
            int rb = res("ic_back15"), rf = res("ic_fwd30");
            if (rb != 0) b.addCustomAction(new PlaybackState.CustomAction.Builder("back15", "Back 15 seconds", rb).build());
            if (rf != 0) b.addCustomAction(new PlaybackState.CustomAction.Builder("fwd30", "Forward 30 seconds", rf).build());
            session.setPlaybackState(b.build());
        } catch (Exception e) { }
    }

    private void publish() {
        sPlaying = playing; sReady = ready; sEnded = ended; sRate = rate;
        publishSession();
    }

    /* ---------- media session callbacks (lock screen, notification, headset) ---------- */

    private class Cb extends MediaSession.Callback {
        @Override public void onPlay() { startPlayOrRestore(); }
        @Override public void onPause() { pausePlay(true); }
        @Override public void onStop() { pausePlay(true); }
        @Override public void onSeekTo(long p) { seekTo((int) p); }
        @Override public void onSkipToNext() { nextChapter(); }
        @Override public void onSkipToPrevious() { prevChapter(); }
        @Override public void onFastForward() { skip(FWD_MS); }
        @Override public void onRewind() { skip(-BACK_MS); }
        @Override public void onCustomAction(String action, android.os.Bundle extras) {
            if ("back15".equals(action)) skip(-BACK_MS); else if ("fwd30".equals(action)) skip(FWD_MS);
        }

        @Override
        public boolean onMediaButtonEvent(Intent i) {
            KeyEvent ke = i == null ? null : (KeyEvent) i.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
            if (ke == null) return false;
            boolean down = ke.getAction() == KeyEvent.ACTION_DOWN && ke.getRepeatCount() == 0;
            switch (ke.getKeyCode()) {
                case KeyEvent.KEYCODE_HEADSETHOOK:
                case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                    // one tap = play/pause; two and three taps follow the Settings choices
                    if (down) { taps++; h.removeCallbacks(tapRun); h.postDelayed(tapRun, TAP_MS); }
                    return true;
                case KeyEvent.KEYCODE_MEDIA_PLAY: if (down) startPlayOrRestore(); return true;
                case KeyEvent.KEYCODE_MEDIA_PAUSE:
                case KeyEvent.KEYCODE_MEDIA_STOP: if (down) pausePlay(true); return true;
                case KeyEvent.KEYCODE_MEDIA_NEXT: if (down) runMapped("hp_dbl", "toggle"); return true;
                case KeyEvent.KEYCODE_MEDIA_PREVIOUS: if (down) runMapped("hp_tri", "back15"); return true;
                case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: if (down) skip(FWD_MS); return true;
                case KeyEvent.KEYCODE_MEDIA_REWIND: if (down) skip(-BACK_MS); return true;
                default: return false;
            }
        }
    }
}
