package com.thebadgamer.voicestudio;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.view.KeyEvent;

/** Headset button pressed while the player service is not running: wake it and hand the key over. */
public class MediaButtonReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent in) {
        if (in == null || !Intent.ACTION_MEDIA_BUTTON.equals(in.getAction())) return;
        KeyEvent ke = (KeyEvent) in.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
        if (ke == null || ke.getAction() != KeyEvent.ACTION_DOWN) return;
        Intent i = new Intent(PlayerService.A_MEDIA);
        i.putExtra(Intent.EXTRA_KEY_EVENT, ke);
        PlayerService.send(c, i, true);
    }
}
