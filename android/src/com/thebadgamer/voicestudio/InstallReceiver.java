package com.thebadgamer.voicestudio;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Receives PackageInstaller status for in-app updates; launches Android's confirm screen when needed. */
public class InstallReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent i) {
        int st = i.getIntExtra("android.content.pm.extra.STATUS", -999);
        String m = i.getStringExtra("android.content.pm.extra.STATUS_MESSAGE");
        if (st == -1) { // STATUS_PENDING_USER_ACTION
            Intent x = (Intent) i.getParcelableExtra("android.intent.extra.INTENT");
            if (x != null) {
                x.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try { ctx.startActivity(x); } catch (Exception e) { MainActivity.upState = "failed"; MainActivity.upMsg = String.valueOf(e.getMessage()); return; }
            }
            MainActivity.upState = "confirm";
        } else if (st == 0) {
            MainActivity.upState = "done";
        } else {
            MainActivity.upState = "failed";
            MainActivity.upMsg = (m == null ? "install status " + st : m);
        }
    }
}
