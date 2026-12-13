/**
 * Несекретные настройки приложения: SQLite app_meta (+ in-memory cache).
 * Импорт из legacy localStorage при первом запуске после обновления.
 */
import {
  deleteAppSetting,
  getAllAppSettingKeys,
  getAppSetting,
  initLocalDb,
  setAppSetting,
} from './localDb';
import { t } from '../i18n';

export const APP_SETTING_KEYS = {
  theme: 'app_theme',
  themeColor: 'theme_color',
  catalogView: 'catalog_view',
  homeView: 'home_view',
  searchHistory: 'search_history',
  readerPrefs: 'reader_prefs',
  storageDirectory: 'storage_directory',
  readerActivitySync: 'reader_activity_sync',
  serverThemeCache: 'server_theme_cache',
  serverBackground: 'server_background',
  safeArea: 'safe_area',
  settingsMigrated: 'settings_migrated_v1',
  onboardingDone: 'onboarding_done',
  einkMode: 'eink_mode',
  appUpdateLastCheck: 'app_update_last_check',
  appUpdatePrompted: 'app_update_prompted',
  appUpdateLastResult: 'app_update_last_result',
  homeRecent: 'home_recent',
  storageNames: 'storage_names',
  libraryFolders: 'library_folders',
  seriesPrefetch: 'series_prefetch',
  readerUseDisplayCutout: 'reader_use_display_cutout',
} as const;

export type HomeRecentMode = 'on' | 'off' | 'fav';
export type StorageNameStyle = 'original' | 'translit';
export type SeriesPrefetchMode = 'wifi' | 'always' | 'off';

/** Reading progress (%) at which the reader quietly prefetches the next volume in the series. */
export const SERIES_PREFETCH_PROGRESS_THRESHOLD = 80;

export function getHomeRecentMode(): HomeRecentMode {
  const raw = getAppSettingString(APP_SETTING_KEYS.homeRecent, 'on');
  return raw === 'off' || raw === 'fav' ? raw : 'on';
}

export function getStorageNameStyle(): StorageNameStyle {
  return getAppSettingString(APP_SETTING_KEYS.storageNames, 'original') === 'translit' ? 'translit' : 'original';
}

export function getSeriesPrefetchMode(): SeriesPrefetchMode {
  const raw = getAppSettingString(APP_SETTING_KEYS.seriesPrefetch, 'wifi');
  return raw === 'always' || raw === 'off' ? raw : 'wifi';
}

export function getReaderUseDisplayCutout(): boolean {
  return getAppSettingString(APP_SETTING_KEYS.readerUseDisplayCutout, '0') === '1';
}

export function setReaderUseDisplayCutout(enabled: boolean): void {
  setAppSettingRaw(APP_SETTING_KEYS.readerUseDisplayCutout, enabled ? '1' : '0');
}

// Per-device / per-account caches never go into the settings file (launcher: `launcherHome.ts`).
const SETTINGS_BACKUP_SKIP = new Set(['server_theme_cache', 'server_background', 'launcher_last_default', 'launcher_wanted', 'stored_books_asked']);

export async function exportAppSettingsJson(): Promise<string> {
  const keys = await getAllAppSettingKeys();
  const settings: Record<string, string> = {};
  for (const key of keys) {
    if (SETTINGS_BACKUP_SKIP.has(key)) continue;
    const value = await getAppSetting(key);
    if (value != null) settings[key] = value;
  }
  return JSON.stringify({ kind: 'inpx-reader-settings', settings }, null, 2);
}

export async function importAppSettingsJson(raw: string): Promise<number> {
  const parsed = JSON.parse(raw) as { settings?: Record<string, string> };
  const settings = parsed?.settings;
  if (!settings || typeof settings !== 'object') throw new Error(t('appSettings.notAReaderSettingsFile'));
  let n = 0;
  for (const [key, value] of Object.entries(settings)) {
    if (!key || typeof value !== 'string' || SETTINGS_BACKUP_SKIP.has(key)) continue;
    setAppSettingRaw(key, value);
    n += 1;
  }
  return n;
}

/** Legacy localStorage keys → app_meta key */
const LEGACY_LS_MAP: Record<string, string> = {
  inpx_app_theme: APP_SETTING_KEYS.theme,
  inpx_catalog_view: APP_SETTING_KEYS.catalogView,
  inpx_catalog_search_history: APP_SETTING_KEYS.searchHistory,
  inpx_reader_controls_v1: APP_SETTING_KEYS.readerPrefs,
  inpx_storage_directory: APP_SETTING_KEYS.storageDirectory,
  inpx_reader_activity_sync_v1: APP_SETTING_KEYS.readerActivitySync,
  inpx_server_ui_theme_v2: APP_SETTING_KEYS.serverThemeCache,
  INPX_SAFE_AREA: APP_SETTING_KEYS.safeArea,
};

const cache = new Map<string, string>();
let hydrated = false;
let hydratePromise: Promise<void> | null = null;

function readLegacyLocalStorage(key: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function removeLegacyLocalStorage(key: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

async function migrateLegacySettings(): Promise<void> {
  const migrated = cache.get(APP_SETTING_KEYS.settingsMigrated);
  if (migrated === '1') return;

  for (const [lsKey, metaKey] of Object.entries(LEGACY_LS_MAP)) {
    if (cache.has(metaKey)) continue;
    const raw = readLegacyLocalStorage(lsKey);
    if (raw != null) {
      cache.set(metaKey, raw);
      await setAppSetting(metaKey, raw);
      removeLegacyLocalStorage(lsKey);
    }
  }

  cache.set(APP_SETTING_KEYS.settingsMigrated, '1');
  await setAppSetting(APP_SETTING_KEYS.settingsMigrated, '1');
}

export async function hydrateAppSettings(): Promise<void> {
  if (hydrated) return hydratePromise ?? Promise.resolve();
  if (!hydratePromise) {
    hydratePromise = (async () => {
      await initLocalDb();
      const keys = await getAllAppSettingKeys();
      for (const key of keys) {
        const value = await getAppSetting(key);
        if (value != null) cache.set(key, value);
      }
      await migrateLegacySettings();
      hydrated = true;
      // The UI renders before this finishes: hooks that read settings at mount re-read on this event
      // (a list read as empty and then saved would wipe the stored one — pinned launcher apps did).
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(APP_SETTINGS_HYDRATED_EVENT));
    })().catch((err) => {
      hydratePromise = null;
      throw err;
    });
  }
  return hydratePromise;
}

export const APP_SETTINGS_HYDRATED_EVENT = 'inpx-app-settings-hydrated';

export function isAppSettingsHydrated(): boolean {
  return hydrated;
}

export function getAppSettingRaw(key: string): string | null {
  return cache.get(key) ?? readLegacyLocalStorage(legacyKeyFor(key)) ?? null;
}

function legacyKeyFor(metaKey: string): string | null {
  for (const [lsKey, mk] of Object.entries(LEGACY_LS_MAP)) {
    if (mk === metaKey) return lsKey;
  }
  return null;
}

export function getAppSettingJson<T>(key: string, fallback: T): T {
  const raw = getAppSettingRaw(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getAppSettingString(key: string, fallback = ''): string {
  return getAppSettingRaw(key) ?? fallback;
}

export function setAppSettingRaw(key: string, value: string): void {
  cache.set(key, value);
  void setAppSetting(key, value);
}

export function setAppSettingJson(key: string, value: unknown): void {
  setAppSettingRaw(key, JSON.stringify(value));
}

export function removeAppSetting(key: string): void {
  cache.delete(key);
  const legacy = legacyKeyFor(key);
  if (legacy) removeLegacyLocalStorage(legacy);
  void deleteAppSetting(key);
}

/** Сброс кэша — только для vitest. */
export async function __resetAppSettingsForTests(): Promise<void> {
  cache.clear();
  hydrated = false;
  hydratePromise = null;
}
