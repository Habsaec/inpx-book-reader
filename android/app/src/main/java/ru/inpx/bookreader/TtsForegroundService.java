package ru.inpx.bookreader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.media.app.NotificationCompat.MediaStyle;

public class TtsForegroundService extends Service {

    public static final String CHANNEL_ID = "inpx_reader_tts";
    public static final int NOTIFICATION_ID = 1001;

    public static final String ACTION_REFRESH = "ru.inpx.bookreader.tts.REFRESH";
    public static final String ACTION_PLAY = "ru.inpx.bookreader.tts.PLAY";
    public static final String ACTION_PAUSE = "ru.inpx.bookreader.tts.PAUSE";
    public static final String ACTION_STOP = "ru.inpx.bookreader.tts.STOP";
    public static final String ACTION_PREV = "ru.inpx.bookreader.tts.PREV";
    public static final String ACTION_NEXT = "ru.inpx.bookreader.tts.NEXT";
    /** Remote widget: next sleep timer step (off → 15 → 30 → 60 → off), applied by the reader. */
    public static final String ACTION_SLEEP = "ru.inpx.bookreader.tts.SLEEP";

    private PowerManager.WakeLock wakeLock;
    private MediaSessionCompat mediaSession;
    private boolean noisyReceiverRegistered = false;
    private boolean mediaButtonsPlaying = false;
    private AudioTrack mediaButtonTrack;
    private final Handler mediaButtonHandler = new Handler(Looper.getMainLooper());
    private final Runnable releaseMediaButtonAudio = this::releaseMediaButtonTrack;

    /**
     * Вынули наушники или отключились Bluetooth-наушники: Android рассылает
     * {@link AudioManager#ACTION_AUDIO_BECOMING_NOISY}. Обычный плеер в этот момент встаёт на
     * паузу, иначе речь продолжает звучать из динамика телефона на всю комнату. Пауза идёт тем
     * же путём, что и кнопка в уведомлении, — читалка получает `ttsMediaAction("pause")`.
     */
    private final BroadcastReceiver becomingNoisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null
                || !AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                return;
            }
            TtsPlaybackManager manager = TtsPlaybackManager.getInstance(TtsForegroundService.this);
            if (!manager.isSessionActive() || manager.isPaused()) return;
            handleAction(ACTION_PAUSE);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        registerBecomingNoisyReceiver();
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "inpx:reader-tts");
            wakeLock.setReferenceCounted(false);
        }
        mediaSession = new MediaSessionCompat(this, "inpx-reader-tts");
        mediaSession.setPlaybackToLocal(AudioManager.STREAM_MUSIC);
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                handleAction(ACTION_PLAY);
            }

            @Override
            public void onPause() {
                handleAction(ACTION_PAUSE);
            }

            @Override
            public void onStop() {
                handleAction(ACTION_STOP);
            }

            @Override
            public void onSkipToPrevious() {
                handleAction(ACTION_PREV);
            }

            @Override
            public void onSkipToNext() {
                handleAction(ACTION_NEXT);
            }

            @Override
            public void onRewind() {
                handleAction(ACTION_PREV);
            }

            @Override
            public void onFastForward() {
                handleAction(ACTION_NEXT);
            }
        });
        mediaSession.setActive(true);
        // Even a quick start → cancel must fulfil startForegroundService's
        // contract. Publish before onStartCommand can decide to stop an idle
        // session; otherwise Android can kill the entire reader on its timeout.
        // Creation itself must never mark the session active or take the WakeLock:
        // only onStartCommand (a live reader session) may do that.
        TtsMediaState.Snapshot initial = TtsMediaState.snapshot();
        publishSessionAndNotification(new TtsMediaState.Snapshot(
            initial.title, initial.artist, false, false, null, 0
        ));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Sticky restart with null Intent would force a zombie Now Playing + wakelock.
        if (intent == null) {
            releaseWakeLock();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_PLAY.equals(action)
            || ACTION_PAUSE.equals(action)
            || ACTION_STOP.equals(action)
            || ACTION_PREV.equals(action)
            || ACTION_NEXT.equals(action)
            || ACTION_SLEEP.equals(action)) {
            handleAction(action);
            return START_NOT_STICKY;
        }

        TtsMediaState.Snapshot snap = TtsMediaState.snapshot();
        // Cover refresh after stop must not resurrect Now Playing.
        // speak() may start the service before JS marks media active — keep placeholder
        // when the playback session is already live to avoid FGS without startForeground.
        if (!snap.active && ACTION_REFRESH.equals(action)
            && !TtsPlaybackManager.getInstance(this).isSessionActive()) {
            releaseWakeLock();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        // speak() may start the service before JS pushes metadata — keep a placeholder
        // notification. Only a live playback session may be marked active here: a stray
        // start from an old notification/widget must never resurrect a zombie Now Playing
        // (and its 4-hour WakeLock).
        if (!snap.active) {
            TtsPlaybackManager manager = TtsPlaybackManager.getInstance(this);
            boolean live = manager.isSessionActive();
            TtsMediaState.update(
                snap.title.isEmpty() ? UiLocale.str(this, R.string.tts_title) : snap.title,
                snap.artist,
                live && !manager.isPaused(),
                live
            );
            snap = TtsMediaState.snapshot();
        }

        publishSessionAndNotification(snap);
        return START_NOT_STICKY;
    }

    private void handleAction(String action) {
        TtsMediaState.Snapshot before = TtsMediaState.snapshot();
        if (!TtsPlaybackManager.getInstance(this).isSessionActive()) {
            // No live reader session: a stale notification/widget press must not keep
            // (or resurrect) the foreground service and its 4-hour WakeLock.
            releaseWakeLock();
            stopForeground(true);
            stopSelf();
            return;
        }
        if (ACTION_PLAY.equals(action)) {
            // Wake the WebView even if pending was cleared while paused (e.g. skip/voice change on pause),
            // so the JS controller receives ttsMediaAction("play") with the screen off.
            ReaderNativePlugin.setTtsBackgroundPlayback(true);
            TtsPlaybackManager.getInstance(this).resume();
            TtsMediaState.update(before.title, before.artist, true, true);
            ReaderNativePlugin.emitTtsMediaAction("play");
        } else if (ACTION_PAUSE.equals(action)) {
            // Emit first: pause() suspends the WebView (setTtsBackgroundPlayback(false)),
            // and the JS handler must run before Chromium stops the page.
            ReaderNativePlugin.emitTtsMediaAction("pause");
            TtsPlaybackManager.getInstance(this).pause();
            TtsMediaState.update(before.title, before.artist, false, true);
        } else if (ACTION_STOP.equals(action)) {
            // Emit first: stop() releases the background WebView visibility
            // (setTtsBackgroundPlayback(false)), so the JS handler must run while
            // Chromium still keeps the page alive (same ordering as Pause).
            ReaderNativePlugin.emitTtsMediaAction("stop");
            TtsPlaybackManager.getInstance(this).stop();
            TtsMediaState.update("", "", false, false);
            stopForeground(true);
            stopSelf();
            return;
        } else if (ACTION_PREV.equals(action)) {
            // The WebView is suspended while paused; wake it so the JS handler runs.
            ReaderNativePlugin.setTtsBackgroundPlayback(true);
            ReaderNativePlugin.emitTtsMediaAction("prev");
        } else if (ACTION_NEXT.equals(action)) {
            ReaderNativePlugin.setTtsBackgroundPlayback(true);
            ReaderNativePlugin.emitTtsMediaAction("next");
        } else if (ACTION_SLEEP.equals(action)) {
            ReaderNativePlugin.setTtsBackgroundPlayback(true);
            ReaderNativePlugin.emitTtsMediaAction("sleep");
        }

        TtsMediaState.Snapshot snap = TtsMediaState.snapshot();
        if (snap.active) {
            publishSessionAndNotification(snap);
        }
    }

    private void publishSessionAndNotification(TtsMediaState.Snapshot snap) {
        if (mediaSession == null) return;
        // Renew on each playback refresh, rather than silently losing the lock
        // four hours after the session began. A paused player needs no CPU lock.
        releaseWakeLock();
        if (snap.playing) acquireWakeLock();

        String title = snap.title != null && !snap.title.isEmpty() ? snap.title : UiLocale.str(this, R.string.tts_title);
        String artist = snap.artist != null ? snap.artist : "";
        Bitmap cover = snap.cover;

        // duration = -1 → unknown/live: SystemUI should not enable a real seek timeline.
        // (Some skins still draw an empty --:-- row; that chrome is not app-customizable.)
        MediaMetadataCompat.Builder meta = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_SUBTITLE, artist)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, -1L);
        if (cover != null && !cover.isRecycled()) {
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, cover);
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_DISPLAY_ICON, cover);
        }
        mediaSession.setMetadata(meta.build());

        // No ACTION_SEEK_TO — TTS has no timeline to scrub.
        long actions = PlaybackStateCompat.ACTION_PLAY
            | PlaybackStateCompat.ACTION_PAUSE
            | PlaybackStateCompat.ACTION_PLAY_PAUSE
            | PlaybackStateCompat.ACTION_STOP
            | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
            | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
            | PlaybackStateCompat.ACTION_REWIND
            | PlaybackStateCompat.ACTION_FAST_FORWARD;
        int state = snap.playing
            ? PlaybackStateCompat.STATE_PLAYING
            : PlaybackStateCompat.STATE_PAUSED;
        mediaSession.setPlaybackState(
            new PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(state, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1f)
                .build()
        );
        mediaSession.setActive(true);

        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentPi = PendingIntent.getActivity(
            this,
            0,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(artist.isEmpty() ? UiLocale.str(this, R.string.tts_reading_book) : artist)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(contentPi)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setStyle(
                new MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
            );

        if (cover != null && !cover.isRecycled()) {
            builder.setLargeIcon(cover);
        }

        builder.addAction(
            android.R.drawable.ic_media_previous,
            UiLocale.str(this, R.string.tts_action_prev),
            actionPendingIntent(ACTION_PREV, 5)
        );
        if (snap.playing) {
            builder.addAction(
                android.R.drawable.ic_media_pause,
                UiLocale.str(this, R.string.tts_action_pause),
                actionPendingIntent(ACTION_PAUSE, 1)
            );
        } else {
            builder.addAction(
                android.R.drawable.ic_media_play,
                UiLocale.str(this, R.string.tts_action_play),
                actionPendingIntent(ACTION_PLAY, 2)
            );
        }
        builder.addAction(
            android.R.drawable.ic_media_next,
            UiLocale.str(this, R.string.tts_action_next),
            actionPendingIntent(ACTION_NEXT, 3)
        );
        builder.addAction(
            android.R.drawable.ic_menu_close_clear_cancel,
            UiLocale.str(this, R.string.tts_action_stop),
            actionPendingIntent(ACTION_STOP, 4)
        );

        Notification notification = builder.build();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification,
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (RuntimeException error) {
            android.util.Log.w("TtsFgs", "startForeground rejected", error);
            releaseWakeLock();
            stopSelf();
            return;
        }

        boolean playing = snap.active && snap.playing;
        if (playing && !mediaButtonsPlaying) {
            registerMediaButtonPlayback();
        } else if (!playing && mediaButtonsPlaying) {
            releaseMediaButtonTrack();
        }
        mediaButtonsPlaying = playing;
    }

    /**
     * The TTS engine plays under its own UID. Android picks the headset's media session from
     * apps with recent audio playback, so report one brief silent track under the reader's UID
     * when it starts or resumes. Release it once the system has seen the playback.
     */
    private void registerMediaButtonPlayback() {
        int sampleRate = 16000;
        short[] silence = new short[sampleRate / 5];
        try {
            mediaButtonTrack = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .build())
                .setAudioFormat(new AudioFormat.Builder()
                    .setSampleRate(sampleRate)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build())
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(silence.length * Short.BYTES)
                .build();
            if (mediaButtonTrack.write(silence, 0, silence.length) != silence.length) {
                releaseMediaButtonTrack();
                return;
            }
            mediaButtonTrack.play();
            mediaButtonHandler.postDelayed(releaseMediaButtonAudio, 300);
        } catch (RuntimeException e) {
            releaseMediaButtonTrack();
            Log.w("InpxTts", "Could not register playback for media buttons", e);
        }
    }

    private void releaseMediaButtonTrack() {
        mediaButtonHandler.removeCallbacks(releaseMediaButtonAudio);
        if (mediaButtonTrack != null) {
            mediaButtonTrack.release();
            mediaButtonTrack = null;
        }
    }

    private PendingIntent actionPendingIntent(String action, int requestCode) {
        Intent intent = new Intent(this, TtsForegroundService.class);
        intent.setAction(action);
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private void registerBecomingNoisyReceiver() {
        if (noisyReceiverRegistered) return;
        try {
            // The broadcast is sent by the system, so NOT_EXPORTED still delivers it and no other
            // app can pause our playback with a hand-crafted intent.
            ContextCompat.registerReceiver(
                this,
                becomingNoisyReceiver,
                new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                ContextCompat.RECEIVER_NOT_EXPORTED
            );
            noisyReceiverRegistered = true;
        } catch (Exception e) {
            Log.w("InpxTts", "becoming-noisy receiver not registered", e);
        }
    }

    private void unregisterBecomingNoisyReceiver() {
        if (!noisyReceiverRegistered) return;
        noisyReceiverRegistered = false;
        try {
            unregisterReceiver(becomingNoisyReceiver);
        } catch (Exception ignored) { /* already gone */ }
    }

    @Override
    public void onTaskRemoved(android.content.Intent rootIntent) {
        TtsPlaybackManager.getInstance(this).stop();
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        TtsPlaybackManager.abandonAudioFocusIfCreated();
        unregisterBecomingNoisyReceiver();
        releaseMediaButtonTrack();
        releaseWakeLock();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        super.onDestroy();
    }

    /** Refresh the notification without changing playback state (used after focus loss). */
    static void requestRefresh(Context context) {
        Intent refresh = new Intent(context, TtsForegroundService.class);
        refresh.setAction(ACTION_REFRESH);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(refresh);
            } else {
                context.startService(refresh);
            }
        } catch (RuntimeException e) {
            Log.w("InpxTts", "Cannot refresh playback service", e);
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void acquireWakeLock() {
        if (wakeLock != null && !wakeLock.isHeld()) {
            wakeLock.acquire(4L * 60L * 60L * 1000L);
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            UiLocale.str(this, R.string.tts_channel),
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription(UiLocale.str(this, R.string.tts_channel_description));
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.createNotificationChannel(channel);
        }
    }
}
