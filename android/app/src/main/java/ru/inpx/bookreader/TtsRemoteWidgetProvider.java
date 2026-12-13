package ru.inpx.bookreader;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;
import java.io.File;

/**
 * Read-aloud remote: the same buttons as the TTS media notification ({@link TtsForegroundService})
 * plus the reader's sleep timer. While read-aloud is off it shows the current book and its play
 * button opens that book with read-aloud started.
 */
public class TtsRemoteWidgetProvider extends AppWidgetProvider {
    private static final int ACCENT = 0xFFD4AC5C;
    private static final int ON_DARK = 0xFFF2EBE0;
    // 40 + 48 + 40 + 40dp controls, three 6dp gaps and 28dp side padding.
    private static final int SLEEP_MIN_WIDTH_DP = 220;

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            updateAppWidget(context, appWidgetManager, appWidgetId);
        }
    }

    @Override
    public void onAppWidgetOptionsChanged(
        Context context,
        AppWidgetManager appWidgetManager,
        int appWidgetId,
        Bundle newOptions
    ) {
        updateAppWidget(context, appWidgetManager, appWidgetId);
    }

    public static void refreshAll(Context context) {
        /* Direct update instead of a broadcast: an existing RemoteViews survives an app upgrade
           until the provider re-inflates it, which is exactly the «old layout stays» symptom. */
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, TtsRemoteWidgetProvider.class));
        for (int id : ids) {
            updateAppWidget(context, manager, id);
        }
    }

    static void updateAppWidget(Context context, AppWidgetManager appWidgetManager, int appWidgetId) {
        int[] size = ContinueReadingWidgetProvider.portraitSizePx(context, appWidgetManager, appWidgetId);
        appWidgetManager.updateAppWidget(appWidgetId, buildViews(context, appWidgetId, size, TtsMediaState.snapshot()));
    }

    static RemoteViews buildViews(Context context, int appWidgetId, int[] size, TtsMediaState.Snapshot snap) {
        SharedPreferences prefs = context.getSharedPreferences(
            ContinueReadingWidgetProvider.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        String bookId = prefs.getString(ContinueReadingWidgetProvider.KEY_BOOK_ID, "");
        String bookTitle = prefs.getString(ContinueReadingWidgetProvider.KEY_TITLE, "");
        String bookAuthor = prefs.getString(ContinueReadingWidgetProvider.KEY_AUTHOR, "");
        String coverPath = prefs.getString(ContinueReadingWidgetProvider.KEY_COVER_PATH, "");

        float density = context.getResources().getDisplayMetrics().density;
        int widthDp = Math.round(size[0] / density);
        int heightDp = Math.round(size[1] / density);
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_tts_remote);
        // Layout descriptions follow the phone language; these follow the app's own choice.
        views.setContentDescription(R.id.widget_tts_prev, UiLocale.str(context, R.string.widget_tts_prev));
        views.setContentDescription(R.id.widget_tts_next, UiLocale.str(context, R.string.widget_tts_next));
        views.setContentDescription(R.id.widget_tts_sleep, UiLocale.str(context, R.string.widget_tts_sleep));
        views.setContentDescription(R.id.widget_tts_stop, UiLocale.str(context, R.string.widget_tts_stop));

        boolean active = snap.active;
        String title = active && !snap.title.isEmpty() ? snap.title : bookTitle;
        String author = active ? snap.artist : bookAuthor;
        boolean empty = title == null || title.trim().isEmpty();

        // The reader's cover (sent with the media session) or the current book's cached one.
        File coverFile = ContinueReadingWidgetProvider.findCoverFile(context, bookId, coverPath, true);
        if (active && snap.cover != null && !snap.cover.isRecycled()) {
            views.setImageViewBitmap(R.id.widget_cover, ContinueReadingWidgetProvider.coverFill(snap.cover, size[0], size[1], 420));
        } else {
            ContinueReadingWidgetProvider.bindCover(views, coverFile, size, false);
        }

        views.setTextViewText(R.id.widget_title, empty ? UiLocale.str(context, R.string.widget_continue_empty) : title);
        views.setTextViewText(R.id.widget_author, author != null ? author : "");
        views.setViewVisibility(R.id.widget_author, author == null || author.isEmpty() ? View.GONE : View.VISIBLE);
        views.setTextViewText(
            R.id.widget_tts_status,
            UiLocale.str(context,
                !active ? R.string.widget_tts_idle
                    : snap.playing ? R.string.widget_tts_playing
                    : R.string.widget_tts_paused
            )
        );

        int controls = active ? View.VISIBLE : View.GONE;
        views.setViewVisibility(R.id.widget_tts_prev, controls);
        views.setViewVisibility(R.id.widget_tts_next, controls);
        views.setViewVisibility(R.id.widget_tts_stop, controls);
        boolean showSleep = active && widthDp >= SLEEP_MIN_WIDTH_DP;
        views.setViewVisibility(
            R.id.widget_tts_sleep,
            showSleep ? View.VISIBLE : View.GONE
        );
        views.setViewVisibility(R.id.widget_tts_play, empty && !active ? View.GONE : View.VISIBLE);

        boolean showPause = active && snap.playing;
        views.setImageViewResource(R.id.widget_tts_play, showPause ? R.drawable.widget_ic_pause : R.drawable.widget_ic_play);
        views.setContentDescription(
            R.id.widget_tts_play,
            UiLocale.str(context, showPause ? R.string.widget_tts_pause : R.string.widget_tts_play)
        );

        bindSleep(views, active ? snap.sleepEndsAt : 0L);
        // Keep the text above the playback row, clear of the top-right stop button.
        float scale = Math.max(1f, context.getResources().getConfiguration().fontScale);
        float textSpace = (heightDp - 66) / scale;
        if (textSpace >= 130) {
            ContinueReadingWidgetProvider.bindLibrary(context, views, true);
        } else {
            views.setViewVisibility(R.id.widget_lib_row, View.GONE);
            views.setViewVisibility(R.id.widget_lib_scrim, View.GONE);
        }
        views.setInt(R.id.widget_title, "setMaxLines", textSpace >= 180 ? 3 : textSpace >= 90 ? 2 : 1);
        views.setInt(R.id.widget_author, "setMaxLines", textSpace >= 180 ? 2 : 1);
        if (textSpace < 85) views.setViewVisibility(R.id.widget_author, View.GONE);
        int inset = active && textSpace < 125 ? Math.round(38 * density) : 0;
        views.setViewPadding(R.id.widget_status_row, 0, 0, inset, 0);
        views.setViewPadding(R.id.widget_title, 0, 0, textSpace < 80 ? inset : 0, 0);

        if (active) {
            views.setOnClickPendingIntent(R.id.widget_tts_play, serviceIntent(context, showPause
                ? TtsForegroundService.ACTION_PAUSE : TtsForegroundService.ACTION_PLAY, 1));
            views.setOnClickPendingIntent(R.id.widget_tts_prev, serviceIntent(context, TtsForegroundService.ACTION_PREV, 2));
            views.setOnClickPendingIntent(R.id.widget_tts_next, serviceIntent(context, TtsForegroundService.ACTION_NEXT, 3));
            views.setOnClickPendingIntent(R.id.widget_tts_sleep, serviceIntent(context, TtsForegroundService.ACTION_SLEEP, 4));
            views.setOnClickPendingIntent(R.id.widget_tts_stop, serviceIntent(context, TtsForegroundService.ACTION_STOP, 5));
            views.setOnClickPendingIntent(R.id.widget_root, openAppIntent(context, appWidgetId));
        } else {
            views.setOnClickPendingIntent(
                R.id.widget_tts_play,
                ContinueReadingWidgetProvider.continueIntent(context, bookId, appWidgetId * 4 + 1, true)
            );
            views.setOnClickPendingIntent(
                R.id.widget_root,
                ContinueReadingWidgetProvider.continueIntent(context, bookId, appWidgetId * 4 + 2, false)
            );
        }
        if (Build.VERSION.SDK_INT >= 31) {
            views.setBoolean(R.id.widget_root, "setClipToOutline", true);
        }
        return views;
    }

    /** Sleep timer: a moon in the accent colour and a live countdown (the launcher ticks it, no updates). */
    static void bindSleep(RemoteViews views, long endsAt) {
        long left = endsAt - System.currentTimeMillis();
        boolean on = endsAt > 0 && left > 0;
        views.setInt(R.id.widget_tts_sleep, "setColorFilter", on ? ACCENT : ON_DARK);
        views.setViewVisibility(R.id.widget_tts_sleep_icon, on ? View.VISIBLE : View.GONE);
        views.setInt(R.id.widget_tts_sleep_icon, "setColorFilter", ACCENT);
        // Count-down chronometers exist from API 24; older launchers just get the moon.
        boolean countdown = on && Build.VERSION.SDK_INT >= 24;
        views.setViewVisibility(R.id.widget_tts_sleep_left, countdown ? View.VISIBLE : View.GONE);
        if (countdown) {
            views.setChronometer(R.id.widget_tts_sleep_left, SystemClock.elapsedRealtime() + left, null, true);
            views.setChronometerCountDown(R.id.widget_tts_sleep_left, true);
        } else {
            views.setChronometer(R.id.widget_tts_sleep_left, SystemClock.elapsedRealtime(), null, false);
        }
    }

    static PendingIntent serviceIntent(Context context, String action, int requestCode) {
        Intent intent = new Intent(context, TtsForegroundService.class);
        intent.setAction(action);
        // Own request codes: the media notification uses 1–4 for its actions on the same service.
        return PendingIntent.getService(
            context,
            100 + requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    static PendingIntent openAppIntent(Context context, int requestCode) {
        Intent launch = new Intent(context, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(
            context,
            10_000 + requestCode,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }
}
