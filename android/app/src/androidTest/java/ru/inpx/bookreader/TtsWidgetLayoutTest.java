package ru.inpx.bookreader;

import static org.junit.Assert.*;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.view.View;
import android.widget.FrameLayout;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;

public class TtsWidgetLayoutTest {
    @Test
    public void controlsFitOverCover() {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        Context context = instrumentation.getTargetContext();
        instrumentation.runOnMainSync(() -> {
            for (int[] size : new int[][] {{355, 301}, {375, 210}, {220, 150}, {180, 130}, {200, 300}}) {
                check(context, size[0], size[1]);
            }
        });
    }

    private void check(Context context, int width, int height) {
        float density = context.getResources().getDisplayMetrics().density;
        int w = Math.round(width * density);
        int h = Math.round(height * density);
        Bitmap cover = Bitmap.createBitmap(180, 240, Bitmap.Config.ARGB_8888);
        var snap = new TtsMediaState.Snapshot("Антимаг. Вне системы. Неучтённый элемент",
            "Вайс Александр, Никл Александр", true, true, cover, System.currentTimeMillis() + 900000);
        var views = TtsRemoteWidgetProvider.buildViews(context, 0, new int[] {w, h}, snap);
        View root = views.apply(context, new FrameLayout(context));
        root.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY));
        root.layout(0, 0, w, h);
        assertEquals(w, root.findViewById(R.id.widget_cover).getWidth());
        assertEquals(h, root.findViewById(R.id.widget_cover).getHeight());
        for (int id : new int[]{R.id.widget_tts_prev, R.id.widget_tts_play, R.id.widget_tts_next,
                R.id.widget_tts_stop, R.id.widget_tts_sleep}) {
            View button = root.findViewById(id);
            if (id == R.id.widget_tts_sleep && width < 220) continue;
            assertEquals(View.VISIBLE, button.getVisibility());
            assertEquals(button.getWidth(), button.getHeight());
            Rect visible = new Rect();
            assertTrue(width + "dp", button.getGlobalVisibleRect(visible));
            assertEquals(button.getWidth(), visible.width());
            assertEquals(button.getHeight(), visible.height());
        }
    }
}
