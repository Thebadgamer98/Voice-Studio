package com.thebadgamer.voicestudio;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Keeps the app's process (and so the web page that renders the podcasts) running while builds are
 * going and you are in another app or the screen is off. Shows one quiet progress notification, and
 * posts "Podcast ready" notices. Swiping the app away from Recents still ends the builds.
 */
public class BuildService extends Service {
    private static final String CH_PROGRESS = "builds", CH_READY = "ready";
    private static final int NID = 31;
    static volatile boolean running = false;
    private static int readyId = 100;
    private PowerManager.WakeLock lock;

    /** count = podcasts still building or waiting; 0 ends the service. */
    static void update(Context c, int count, int percent, String text) {
        if (count <= 0 && !running) return;
        Intent i = new Intent(c, BuildService.class).putExtra("count", count).putExtra("pct", percent).putExtra("text", text);
        try {
            if (Build.VERSION.SDK_INT >= 26) Context.class.getMethod("startForegroundService", Intent.class).invoke(c, i);
            else c.startService(i);
            running = count > 0;
        } catch (Exception e) { /* not allowed to start right now: builds carry on while the app is open */ }
    }

    static void notifyReady(Context c, String title, String text) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
            channel(nm, CH_READY, "Podcast ready", 3);
            Notification.Builder b = builder(c, CH_READY);
            b.setContentTitle(title).setContentText(text).setAutoCancel(true).setContentIntent(open(c));
            nm.notify(readyId++, b.build());
        } catch (Exception e) { }
    }

    private static void channel(NotificationManager nm, String id, String name, int importance) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            Class<?> cc = Class.forName("android.app.NotificationChannel");
            Object ch = cc.getConstructor(String.class, CharSequence.class, int.class).newInstance(id, name, importance);
            nm.getClass().getMethod("createNotificationChannel", cc).invoke(nm, ch);
        } catch (Exception e) { }
    }

    private static Notification.Builder builder(Context c, String channel) {
        Notification.Builder b = new Notification.Builder(c);
        if (Build.VERSION.SDK_INT >= 26) {
            try { Notification.Builder.class.getMethod("setChannelId", String.class).invoke(b, channel); } catch (Exception e) { }
        }
        int ic = c.getResources().getIdentifier("ic_stat", "drawable", c.getPackageName());
        b.setSmallIcon(ic != 0 ? ic : android.R.drawable.stat_sys_download);
        return b;
    }

    private static PendingIntent open(Context c) {
        return PendingIntent.getActivity(c, 1, new Intent(c, MainActivity.class),
                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent in, int flags, int startId) {
        int count = in == null ? 0 : in.getIntExtra("count", 0);
        int pct = in == null ? 0 : in.getIntExtra("pct", 0);
        String text = in == null ? "" : in.getStringExtra("text");
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        channel(nm, CH_PROGRESS, "Building podcasts", 2);
        Notification.Builder b = builder(this, CH_PROGRESS);
        b.setContentTitle(count == 1 ? "Building 1 podcast" : "Building " + count + " podcasts");
        b.setContentText(text).setContentIntent(open(this)).setOngoing(true).setOnlyAlertOnce(true).setProgress(100, pct, false);
        startForeground(NID, b.build());               // always first: required after startForegroundService
        if (count <= 0) { end(); return START_NOT_STICKY; }
        if (lock == null) {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "VoiceStudio:build");
            lock.setReferenceCounted(false);
        }
        lock.acquire(30 * 60 * 1000L);                 // renewed by every progress update
        return START_NOT_STICKY;
    }

    private void end() {
        running = false;
        if (lock != null && lock.isHeld()) lock.release();
        stopForeground(true);
        stopSelf();
    }

    @Override public void onTaskRemoved(Intent root) { end(); }
    @Override public void onDestroy() { running = false; if (lock != null && lock.isHeld()) lock.release(); super.onDestroy(); }
}
