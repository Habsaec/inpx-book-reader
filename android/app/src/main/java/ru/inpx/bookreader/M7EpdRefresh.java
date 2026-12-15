package ru.inpx.bookreader;

import android.os.Build;
import android.util.Log;
import android.view.View;

import org.lsposed.hiddenapibypass.HiddenApiBypass;

import java.lang.reflect.Method;
import java.util.Locale;

/**
 * Hardware E-Ink full refresh for Meebook / Haoqing (RK356x) devices via
 * {@code View.setHqEinkUpdateMode(int)} reflection. Safe no-op on other devices.
 */
final class M7EpdRefresh {
    private static final String TAG = "M7EpdRefresh";
    private static final int MODE_FULL = 2;

    private static boolean probed;
    private static boolean supported;
    private static Method setHqEinkUpdateMode;
    private static String lastError = "";

    private M7EpdRefresh() {}

    static String lastError() {
        return lastError;
    }

    static synchronized boolean isSupported() {
        ensureInit();
        return supported;
    }

    /** Full EPD refresh. Must be called on the UI thread. */
    static synchronized boolean fullRefresh(View view) {
        ensureInit();
        if (!supported || view == null || setHqEinkUpdateMode == null) return false;
        lastError = "";
        try {
            setHqEinkUpdateMode.invoke(view, MODE_FULL);
            view.invalidate();
            return true;
        } catch (Throwable t) {
            lastError = t.getClass().getSimpleName() + ": " + t.getMessage();
            Log.w(TAG, "fullRefresh failed", t);
            return false;
        }
    }

    private static boolean isLikelyMeebookDevice() {
        String combined = (
            Build.BRAND + " " + Build.MANUFACTURER + " " + Build.MODEL + " " + Build.PRODUCT
        ).toLowerCase(Locale.US);
        if (combined.contains("meebook") || combined.contains("haoqing") || combined.contains("boyue")) {
            return true;
        }
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            Method get = sp.getMethod("get", String.class, String.class);
            String platform = String.valueOf(get.invoke(null, "ro.board.platform", "")).toLowerCase(Locale.US);
            if (platform.startsWith("rk356")) return true;
        } catch (Throwable ignored) {
            // ignore
        }
        return false;
    }

    private static void ensureInit() {
        if (probed) return;
        probed = true;
        supported = false;
        if (!isLikelyMeebookDevice()) {
            lastError = "not meebook";
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try {
                    HiddenApiBypass.setHiddenApiExemptions("");
                } catch (Throwable ignored) {
                    HiddenApiBypass.addHiddenApiExemptions("L");
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "HiddenApiBypass", t);
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try {
                    setHqEinkUpdateMode = HiddenApiBypass.getDeclaredMethod(
                        View.class,
                        "setHqEinkUpdateMode",
                        int.class
                    );
                } catch (Throwable ignored) { /* */ }
            }
            if (setHqEinkUpdateMode == null) {
                try {
                    setHqEinkUpdateMode = View.class.getMethod("setHqEinkUpdateMode", int.class);
                } catch (Throwable ignored) { /* */ }
            }
            if (setHqEinkUpdateMode != null) {
                setHqEinkUpdateMode.setAccessible(true);
                supported = true;
            } else {
                lastError = "setHqEinkUpdateMode not found";
            }
        } catch (Throwable t) {
            lastError = t.getClass().getSimpleName() + ": " + t.getMessage();
            Log.w(TAG, "ensureInit failed", t);
        }
    }
}
