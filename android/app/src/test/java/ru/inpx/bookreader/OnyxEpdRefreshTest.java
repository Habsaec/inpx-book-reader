package ru.inpx.bookreader;

import static org.junit.Assert.*;

import org.junit.Test;

import java.lang.reflect.Method;

public class OnyxEpdRefreshTest {

    private static final int GC_MODE = 0x1234;

    private enum FakeUpdateMode { GC }

    public static class InstanceTarget {
        Object repaintReceiver;
        int repaintMode = -1;
        int invalidateMode = -1;

        public void repaintEverything(int mode) {
            repaintReceiver = this;
            repaintMode = mode;
        }

        public void invalidate(int mode) {
            invalidateMode = mode;
        }
    }

    public static class StaticTarget {
        static int repaintMode = -1;

        public static void repaintEverything(int mode) {
            repaintMode = mode;
        }
    }

    public static class ThrowingRepaintTarget {
        int repaintCalls;
        int invalidateMode = -1;

        public void repaintEverything(int mode) {
            repaintCalls++;
            throw new IllegalStateException("repaint boom");
        }

        public void invalidate(int mode) {
            invalidateMode = mode;
        }
    }

    public static class ThrowingAllTarget {
        int repaintCalls;
        int invalidateCalls;
        static Object epdView;
        static Object epdMode;

        public void repaintEverything(int mode) {
            repaintCalls++;
            throw new IllegalStateException("repaint boom");
        }

        public void invalidate(int mode) {
            invalidateCalls++;
            throw new IllegalStateException("invalidate boom");
        }

        public static void epdInvalidate(Object view, Object mode) {
            epdView = view;
            epdMode = mode;
        }
    }

    public static class AlwaysFailingTarget {
        public void repaintEverything(int mode) {
            throw new IllegalStateException("repaint boom");
        }

        public void invalidate(int mode) {
            throw new IllegalStateException("invalidate boom");
        }
    }

    @Test
    public void instanceRepaintReceivesReceiverAndMode() throws Exception {
        InstanceTarget target = new InstanceTarget();
        Method repaint = InstanceTarget.class.getMethod("repaintEverything", int.class);
        Method invalidate = InstanceTarget.class.getMethod("invalidate", int.class);

        String error = OnyxEpdRefresh.executeRefresh(
            target, repaint, GC_MODE, invalidate, null, null);

        assertNull(error);
        assertSame(target, target.repaintReceiver);
        assertEquals(GC_MODE, target.repaintMode);
        assertEquals("invalidate must not run when repaint succeeds", -1, target.invalidateMode);
    }

    @Test
    public void staticRepaintWorksWithViewReceiver() throws Exception {
        StaticTarget.repaintMode = -1;
        Object viewReceiver = new Object();
        Method repaint = StaticTarget.class.getMethod("repaintEverything", int.class);

        String error = OnyxEpdRefresh.executeRefresh(
            viewReceiver, repaint, GC_MODE, null, null, null);

        assertNull(error);
        assertEquals(GC_MODE, StaticTarget.repaintMode);
    }

    @Test
    public void throwingRepaintFallsBackToInvalidateInt() throws Exception {
        ThrowingRepaintTarget target = new ThrowingRepaintTarget();
        Method repaint = ThrowingRepaintTarget.class.getMethod("repaintEverything", int.class);
        Method invalidate = ThrowingRepaintTarget.class.getMethod("invalidate", int.class);

        String error = OnyxEpdRefresh.executeRefresh(
            target, repaint, GC_MODE, invalidate, null, null);

        assertNull(error);
        assertEquals(1, target.repaintCalls);
        assertEquals(GC_MODE, target.invalidateMode);
    }

    @Test
    public void throwingRepaintAndInvalidateFallBackToEpdInvalidate() throws Exception {
        ThrowingAllTarget target = new ThrowingAllTarget();
        ThrowingAllTarget.epdView = null;
        ThrowingAllTarget.epdMode = null;
        FakeUpdateMode gc = FakeUpdateMode.GC;
        Method repaint = ThrowingAllTarget.class.getMethod("repaintEverything", int.class);
        Method invalidate = ThrowingAllTarget.class.getMethod("invalidate", int.class);
        Method epdInvalidate = ThrowingAllTarget.class.getMethod(
            "epdInvalidate", Object.class, Object.class);

        String error = OnyxEpdRefresh.executeRefresh(
            target, repaint, GC_MODE, invalidate, epdInvalidate, gc);

        assertNull(error);
        assertEquals(1, target.repaintCalls);
        assertEquals(1, target.invalidateCalls);
        assertSame(target, ThrowingAllTarget.epdView);
        assertSame(gc, ThrowingAllTarget.epdMode);
    }

    @Test
    public void allStrategiesFailingReturnsInformativeError() throws Exception {
        AlwaysFailingTarget target = new AlwaysFailingTarget();
        Method repaint = AlwaysFailingTarget.class.getMethod("repaintEverything", int.class);
        Method invalidate = AlwaysFailingTarget.class.getMethod("invalidate", int.class);

        String error = OnyxEpdRefresh.executeRefresh(
            target, repaint, GC_MODE, invalidate, null, null);

        assertNotNull(error);
        assertTrue(error, error.contains("repaintEverything"));
        assertTrue(error, error.contains("invalidate"));
        assertTrue(error, error.contains("repaint boom"));
        assertTrue(error, error.contains("invalidate boom"));
    }

    @Test
    public void missingStrategiesReturnNoRefreshMethod() {
        String error = OnyxEpdRefresh.executeRefresh(new Object(), null, -1, null, null, null);

        assertEquals("no refresh method", error);
    }
}
