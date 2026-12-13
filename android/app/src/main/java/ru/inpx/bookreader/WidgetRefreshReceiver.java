package ru.inpx.bookreader;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * A launcher keeps the last RemoteViews after an APK update. Refresh the read-aloud remote as soon
 * as the package is replaced, so a changed layout is visible without opening the app first.
 */
public class WidgetRefreshReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        TtsRemoteWidgetProvider.refreshAll(context);
    }
}
