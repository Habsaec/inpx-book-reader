package ru.inpx.bookreader;

import android.Manifest;
import android.content.SharedPreferences;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.ActionMode;
import android.view.KeyEvent;
import android.view.Menu;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private static final long SPLASH_MAX_MS = 15000;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 9071;

    private FrontLightSwipe lightSwipe;
    private View splashOverlay;
    private boolean splashIsDark = true;
    private final Handler splashHandler = new Handler(Looper.getMainLooper());
    private Runnable splashTimeoutRunnable;

    /** <input type="file"> из WebView (импорт заметок, фоновая картинка читалки). */
    private ValueCallback<Uri[]> pendingFileChooser;

    private final ActivityResultLauncher<Intent> fileChooserLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            ValueCallback<Uri[]> callback = pendingFileChooser;
            pendingFileChooser = null;
            if (callback == null) return;
            callback.onReceiveValue(
                WebChromeClient.FileChooserParams.parseResult(result.getResultCode(), result.getData())
            );
        });

    private final Runnable splashPollRunnable = new Runnable() {
        @Override
        public void run() {
            pollSplashHide();
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // До любого вызова Onyx DeviceController (blacklist на Android 13 / BOOX 4.2)
        OnyxFrontLight.applyHiddenApiExemptions();
        LauncherBootGuard.onStart(this);
        splashIsDark = SplashThemeResolver.useDarkSplash(this);
        setTheme(
            splashIsDark
                ? R.style.AppTheme_NoActionBarLaunch_Dark
                : R.style.AppTheme_NoActionBarLaunch_Light
        );
        registerPlugin(FolderPickerPlugin.class);
        registerPlugin(BookStoragePlugin.class);
        registerPlugin(ReaderNativePlugin.class);
        registerPlugin(SecureCredentialsPlugin.class);
        registerPlugin(DownloadNotificationPlugin.class);
        registerPlugin(LaunchIntentPlugin.class);
        registerPlugin(ContinueWidgetPlugin.class);
        registerPlugin(NetworkInfoPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(SystemThemePlugin.class);
        registerPlugin(QrScanPlugin.class);
        registerPlugin(LauncherHomePlugin.class);
        registerPlugin(SleepScreenPlugin.class);
        super.onCreate(savedInstanceState);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        lightSwipe = new FrontLightSwipe(this, lightSwipeHost);
        installWebViewFileChooser();
        installRenderProcessRecovery();
        showNativeSplashOverlay();
        splashHandler.postDelayed(notificationPromptRunnable, 1500);
        splashHandler.post(splashPollRunnable);
        splashTimeoutRunnable = this::hideNativeSplashOverlay;
        splashHandler.postDelayed(splashTimeoutRunnable, SPLASH_MAX_MS);
        handleLaunchIntent(getIntent());
    }

    // SystemUI can restart the task after APK replacement using its original VIEW
    // without the temporary file grant. This is not a new request from the user.
    private boolean isReplayedFileAfterUpdate(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())
            || !"content".equals(intent.getScheme())
            || (intent.getFlags() & Intent.FLAG_ACTIVITY_CLEAR_TASK) == 0
            || (intent.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0) return false;
        android.net.Uri referrer = getReferrer();
        return referrer != null && "com.android.systemui".equals(referrer.getHost());
    }

    /**
     * Android 13+ shows no foreground-service notification (TTS «Now Playing», download progress)
     * until POST_NOTIFICATIONS is granted. The manifest declaration alone is not enough; ask once
     * per install, then let the system settings own a repeated denial.
     */
    private final Runnable notificationPromptRunnable = this::requestNotificationsOnce;

    private void requestNotificationsOnce() {
        if (isFinishing() || isDestroyed()) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        SharedPreferences prefs = getSharedPreferences("inpx_permissions", MODE_PRIVATE);
        if (prefs.getBoolean("notifications_asked", false)) return;
        prefs.edit().putBoolean("notifications_asked", true).apply();
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION_REQUEST);
    }

    private void pollSplashHide() {
        if (splashOverlay == null) return;
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) {
            splashHandler.postDelayed(splashPollRunnable, 50);
            return;
        }
        webView.evaluateJavascript(
            "(function(){return window.__INPX_APP_READY__===true;})()",
            value -> {
                if ("true".equals(value)) {
                    LauncherBootGuard.onReady(this);
                    hideNativeSplashOverlay();
                } else if (splashOverlay != null) {
                    splashHandler.postDelayed(splashPollRunnable, 80);
                }
            }
        );
    }

    /**
     * The WebView's renderer process was killed (low memory) or crashed. Unhandled, that kills the
     * whole app — or leaves a blank screen, which for a home screen means a dead device. The activity
     * is rebuilt with a fresh WebView instead.
     */
    private void installRenderProcessRecovery() {
        if (getBridge() == null) return;
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                splashHandler.post(() -> {
                    if (!isFinishing() && !isDestroyed()) recreate();
                });
                return true;
            }
        });
    }

    /**
     * Стоковый WebView не обрабатывает <input type="file"> без onShowFileChooser —
     * иначе «Импорт заметок» и выбор фонового изображения в читалке молча мертвы в APK.
     */
    private void installWebViewFileChooser() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;
        webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
            @Override
            public boolean onShowFileChooser(
                WebView view,
                ValueCallback<Uri[]> callback,
                FileChooserParams params
            ) {
                if (pendingFileChooser != null) {
                    pendingFileChooser.onReceiveValue(null);
                }
                pendingFileChooser = callback;
                final Intent intent;
                try {
                    intent = params.createIntent();
                } catch (Exception e) {
                    pendingFileChooser = null;
                    return false;
                }
                try {
                    fileChooserLauncher.launch(intent);
                    return true;
                } catch (Exception e) {
                    pendingFileChooser = null;
                    callback.onReceiveValue(null);
                    return false;
                }
            }
        });
    }

    private void showNativeSplashOverlay() {
        if (splashOverlay != null) return;
        int splashColor = SplashThemeResolver.splashBackgroundColor(splashIsDark);
        getWindow().setBackgroundDrawable(new ColorDrawable(splashColor));
        splashOverlay = getLayoutInflater().inflate(R.layout.native_splash_overlay, null);
        View root = splashOverlay.findViewById(R.id.native_splash_root);
        if (root != null) {
            root.setBackgroundColor(splashColor);
        }
        addContentView(
            splashOverlay,
            new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );
    }

    private void hideNativeSplashOverlay() {
        splashHandler.removeCallbacks(splashPollRunnable);
        if (splashTimeoutRunnable != null) {
            splashHandler.removeCallbacks(splashTimeoutRunnable);
            splashTimeoutRunnable = null;
        }
        if (splashOverlay == null) return;
        final View overlay = splashOverlay;
        splashOverlay = null;
        overlay.animate()
            .alpha(0f)
            .setDuration(180)
            .withEndAction(() -> {
                ViewGroup parent = overlay.getParent() instanceof ViewGroup group ? group : null;
                if (parent != null) parent.removeView(overlay);
            })
            .start();
    }

    @Override
    public void onDestroy() {
        splashHandler.removeCallbacks(splashPollRunnable);
        splashHandler.removeCallbacks(notificationPromptRunnable);
        if (splashTimeoutRunnable != null) {
            splashHandler.removeCallbacks(splashTimeoutRunnable);
        }
        splashOverlay = null;
        ReaderNativePlugin.resetVolumeKeysCapture();
        ReaderNativePlugin.resetPageKeysCapture();
        FrontLightSwipe.setEnabled(false);
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleLaunchIntent(intent);
    }

    private void handleLaunchIntent(Intent intent) {
        if (isReplayedFileAfterUpdate(intent)) return;
        LaunchIntentPlugin.capture(this, intent);
        if (bridge == null) return;
        PluginHandle handle = bridge.getPlugin("LaunchIntent");
        if (handle != null && handle.getInstance() instanceof LaunchIntentPlugin plugin) {
            plugin.deliverPending();
        }
    }

    @Override
    public void onActionModeStarted(ActionMode mode) {
        if (!ReaderCapacitorWebView.isSystemTextSelectionMenuEnabled()) {
            Menu menu = mode != null ? mode.getMenu() : null;
            if (menu != null) menu.clear();
        }
        super.onActionModeStarted(mode);
    }

    private void dispatchVolumePageTurn(String direction) {
        dispatchReaderTurnKey("reader-volume-key", direction);
    }

    private void dispatchHardwarePageTurn(String direction) {
        dispatchReaderTurnKey("reader-page-key", direction);
    }

    private void dispatchReaderTurnKey(String eventName, String direction) {
        if (bridge == null || bridge.getWebView() == null) return;
        String js =
            "window.dispatchEvent(new CustomEvent('" + eventName + "',{detail:{direction:'"
                + direction
                + "'}}))";
        bridge.getWebView().evaluateJavascript(js, null);
    }

    /**
     * Подсветка свайпом у края обрабатывается здесь, до WebView: так жест не зависит
     * от JS и рендера страницы. Пока жест не «наш», события уходят в WebView как обычно.
     */
    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        FrontLightSwipe swipe = lightSwipe;
        if (swipe != null && swipe.onTouch(ev)) return true;
        return super.dispatchTouchEvent(ev);
    }

    private final FrontLightSwipe.Host lightSwipeHost = new FrontLightSwipe.Host() {
        @Override
        public void cancelWebViewTouch(MotionEvent source) {
            MotionEvent cancel = MotionEvent.obtain(source);
            cancel.setAction(MotionEvent.ACTION_CANCEL);
            try {
                MainActivity.super.dispatchTouchEvent(cancel);
            } finally {
                cancel.recycle();
            }
        }

        @Override
        public void onFrontLightState(JSObject state) {
            runOnUiThread(() -> ReaderNativePlugin.emitFrontLightState(state));
        }
    };

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int keyCode = event.getKeyCode();
        if (ReaderNativePlugin.isPageKeysCaptureEnabled()) {
            if (keyCode == KeyEvent.KEYCODE_PAGE_UP) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) dispatchHardwarePageTurn("prev");
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_PAGE_DOWN) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) dispatchHardwarePageTurn("next");
                return true;
            }
        }
        if (ReaderNativePlugin.isVolumeKeysCaptureEnabled()) {
            if (keyCode == KeyEvent.KEYCODE_VOLUME_UP) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) dispatchVolumePageTurn("next");
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) dispatchVolumePageTurn("prev");
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }
}
