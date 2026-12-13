package ru.inpx.bookreader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;

public class DownloadForegroundService extends Service {

    public static final String CHANNEL_ID = "inpx_reader_downloads";
    public static final int NOTIFICATION_ID = 1002;

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_TEXT = "text";
    public static final String EXTRA_PROGRESS = "progress";
    public static final String EXTRA_INDETERMINATE = "indeterminate";

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        publishNotification(buildNotification(
            UiLocale.str(this, R.string.download_title), UiLocale.str(this, R.string.download_preparing), 0, true
        ));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Sticky restart with null Intent would leave a ghost "Подготовка…" notification.
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }

        String title = intent.getStringExtra(EXTRA_TITLE);
        String text = intent.getStringExtra(EXTRA_TEXT);
        int progress = intent.getIntExtra(EXTRA_PROGRESS, 0);
        boolean indeterminate = intent.getBooleanExtra(EXTRA_INDETERMINATE, false);

        Notification notification = buildNotification(
            title != null ? title : UiLocale.str(this, R.string.download_title),
            text != null ? text : UiLocale.str(this, R.string.download_preparing),
            progress,
            indeterminate
        );

        publishNotification(notification);
        return START_NOT_STICKY;
    }

    private void publishNotification(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            android.util.Log.w("DownloadFgs", "startForeground rejected: " + e.getMessage());
            stopSelf();
        }
    }

    @Override
    public void onTimeout(int startId, int foregroundServiceType) {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private Notification buildNotification(String title, String text, int progress, boolean indeterminate) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pending = PendingIntent.getActivity(
            this,
            0,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentIntent(pending)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS);

        if (indeterminate) {
            builder.setProgress(0, 0, true);
        } else {
            builder.setProgress(100, Math.max(0, Math.min(progress, 100)), false);
        }
        return builder.build();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            UiLocale.str(this, R.string.download_channel),
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription(UiLocale.str(this, R.string.download_channel_description));
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.createNotificationChannel(channel);
        }
    }
}
