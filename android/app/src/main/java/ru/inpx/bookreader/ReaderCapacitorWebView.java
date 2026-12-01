package ru.inpx.bookreader;

import android.content.Context;
import android.util.AttributeSet;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuInflater;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

public class ReaderCapacitorWebView extends CapacitorWebView {

    private static volatile boolean systemTextSelectionMenuEnabled = true;
    private static ActionMode dummyActionMode;
    private boolean ttsPlaybackActive;
    private int actualWindowVisibility = View.VISIBLE;

    public ReaderCapacitorWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    /**
     * The speech queue lives in the reader iframe. A foreground service/wakelock
     * protects the app process, but Chromium still suspends an invisible WebView
     * after the screen goes off. Keep this WebView running only during playback,
     * including chapter loads; restore its real visibility on pause/stop.
     * This does not turn the screen on or hold a screen wakelock.
     */
    public void setTtsPlaybackActive(boolean active) {
        if (ttsPlaybackActive == active) return;
        ttsPlaybackActive = active;
        super.onWindowVisibilityChanged(active ? View.VISIBLE : actualWindowVisibility);
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        actualWindowVisibility = visibility;
        super.onWindowVisibilityChanged(ttsPlaybackActive ? View.VISIBLE : visibility);
    }

    public static void setSystemTextSelectionMenuEnabled(boolean enabled) {
        systemTextSelectionMenuEnabled = enabled;
    }

    public static boolean isSystemTextSelectionMenuEnabled() {
        return systemTextSelectionMenuEnabled;
    }

    private static ActionMode getDummyActionMode() {
        if (dummyActionMode != null) return dummyActionMode;
        dummyActionMode =
            new ActionMode() {
                @Override
                public void setTitle(CharSequence title) {}

                @Override
                public void setTitle(int resId) {}

                @Override
                public void setSubtitle(CharSequence subtitle) {}

                @Override
                public void setSubtitle(int resId) {}

                @Override
                public void setCustomView(View view) {}

                @Override
                public void invalidate() {}

                @Override
                public void finish() {}

                @Override
                public Menu getMenu() {
                    return null;
                }

                @Override
                public CharSequence getTitle() {
                    return null;
                }

                @Override
                public CharSequence getSubtitle() {
                    return null;
                }

                @Override
                public View getCustomView() {
                    return null;
                }

                @Override
                public MenuInflater getMenuInflater() {
                    return null;
                }
            };
        return dummyActionMode;
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback) {
        if (!systemTextSelectionMenuEnabled) {
            return getDummyActionMode();
        }
        return super.startActionMode(callback);
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        if (!systemTextSelectionMenuEnabled) {
            return getDummyActionMode();
        }
        return super.startActionMode(callback, type);
    }
}
