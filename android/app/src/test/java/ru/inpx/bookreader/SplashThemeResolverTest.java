package ru.inpx.bookreader;

import static org.junit.Assert.*;

import org.junit.Test;

public class SplashThemeResolverTest {

    @Test
    public void autoFollowsSystemDarkMode() {
        assertTrue(SplashThemeResolver.resolveDarkMode("auto", true));
        assertFalse(SplashThemeResolver.resolveDarkMode("auto", false));
    }

    @Test
    public void explicitThemesIgnoreSystemMode() {
        assertTrue(SplashThemeResolver.resolveDarkMode("dark", false));
        assertFalse(SplashThemeResolver.resolveDarkMode("light", true));
        assertFalse(SplashThemeResolver.resolveDarkMode("sepia", true));
    }

    @Test
    public void emptyAndLegacyModesUseSystemMode() {
        assertTrue(SplashThemeResolver.resolveDarkMode(null, true));
        assertFalse(SplashThemeResolver.resolveDarkMode("", false));
        assertTrue(SplashThemeResolver.resolveDarkMode("server", true));
    }
}
