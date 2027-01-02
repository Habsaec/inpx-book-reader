import React from 'react';
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Share } from '@capacitor/share';
import { StatusBar } from '@capacitor/status-bar';
import { restoreAppStatusBar, syncReaderStatusBar } from '../lib/androidChrome';
import { resolveStorageFileUrl } from '../lib/bookStorage';
import {
  isStoragePermissionError,
  STORAGE_PERMISSION_REVOKED_MSG,
} from '../lib/storageDirectory';
import { debugSessionLog } from '../lib/debugSessionLog';
import { isReaderNativeBridgeMethod, ReaderNative } from '../lib/readerNative';
import {
  getSafeAreaInsets,
  postSafeAreaToWindow,
  prepareReaderSafeArea,
  storeReaderSafeArea,
  type SafeAreaInsets,
} from '../lib/safeArea';
import { useBackHandler } from '../hooks/useBackHandler';
import EmptyState from '../ui/EmptyState';
import { BookOpen } from 'lucide-react';
import { applyReaderOrientationLock } from '../lib/readerOrientation';
import { APP_SETTING_KEYS, APP_SETTINGS_HYDRATED_EVENT, getAppSettingJson, getReaderUseDisplayCutout } from '../lib/appSettings';
import { applyIframeReaderStore, primeReaderLocalStorage, readOfflineReaderData } from '../lib/offlineReaderStore';
import { BOOK_OPEN_SYNC_DONE_EVENT, peekRecentBookOpenSyncDone } from '../lib/bookOpenSyncNotify';
import {
  CROSS_DEVICE_POSITION_ACCEPT,
  CROSS_DEVICE_POSITION_DECLINE,
  formatPositionProgressLabel,
  resolvePositionDisplayMeta,
} from '../lib/syncMerge';
import {
  createPositionSessionId,
  ensureOpenBookPositionSession,
  OPEN_BOOK_POSITION_POLL_MS,
  syncOpenBookPosition,
} from '../lib/openBookPositionSync';
import { useDialog } from '../ui/Dialog';
import { App as CapApp } from '@capacitor/app';
import { fetchBookRating, fetchBookReadingTimeApi, fetchReaderDictionary, isUnreachableServerError, reportReadingTimeApi, setBookRatingApi } from '../lib/inpxClient';
import type { ReaderFontFamily } from './reader/readerTypes';
import type { ServerConfig } from '../types';
import { t, getLocale } from '../i18n';

interface ReaderPrefs {
  orientationLock: 'auto' | 'portrait' | 'landscape';
}

function readReaderPrefs(): ReaderPrefs {
  const p = getAppSettingJson<Partial<{ orientationLock?: string }>>(APP_SETTING_KEYS.readerPrefs, {});
  const orientationLock =
    p.orientationLock === 'portrait' || p.orientationLock === 'landscape' ? p.orientationLock : 'auto';
  return { orientationLock };
}

/** Ignore stale capture-disable after a newer Foliate instance mounts (book switch). */
let volumeCaptureOwnerSeq = 0;
let lightSwipeOwnerSeq = 0;
let statusBarOwnerSeq = 0;

export interface LocalBookFile {
  storageUri: string;
  localFileName: string;
}

export interface FoliateReaderConfig {
  bookId: string;
  bookExt?: string;
  bookTitle?: string;
  bookAuthor?: string;
  coverUrl?: string;
  coverAuthHeader?: string;
  initialPosition?: string | null;
  localFile: LocalBookFile;
  einkActive?: boolean;
  /** True when app has no server connection — show offline strip in reader. */
  offline?: boolean;
  serverConfig?: ServerConfig | null;
  nextInSeries?: { bookId: string; title: string } | null;
  /** Read-aloud widget: a new non-zero value asks the reader to start read-aloud once the book is shown. */
  autoStartTtsToken?: number;
}

interface FoliateReaderProps extends FoliateReaderConfig {
  onClose: () => void;
  /** Вызывается после применения store из iframe (закладки/заметки/позиция). */
  onStoreSynced?: () => void;
  onOpenNextInSeries?: (bookId: string) => void;
  /** The book was closed from the finish page: the caller must not offer the series sheet again. */
  onCloseFromFinish?: () => void;
}

export function readLocalReaderPosition(bookId: string): string | null {
  const data = readOfflineReaderData(bookId);
  return data.position ? String(data.position) : null;
}

/** @deprecated use readLocalReaderPosition */
export const readOfflineReaderPosition = readLocalReaderPosition;

export function writeFoliateReaderSession(config: FoliateReaderConfig) {
  // Тема читалки (reader-settings.theme) независима от темы приложения.
  localStorage.setItem(
    'INPX_READER_CONFIG',
    JSON.stringify({
      bookId: config.bookId,
      bookExt: config.bookExt || 'fb2',
      bookTitle: config.bookTitle || '',
      bookAuthor: config.bookAuthor || '',
      coverUrl: config.coverUrl || '',
      coverAuthHeader: config.coverAuthHeader || '',
      initialPosition: config.initialPosition || null,
      storageUri: config.localFile.storageUri,
      localFileName: config.localFile.localFileName,
      einkActive: Boolean(config.einkActive),
      offline: Boolean(config.offline),
      nextInSeries: config.nextInSeries?.bookId
        ? { bookId: config.nextInSeries.bookId, title: config.nextInSeries.title || '' }
        : null,
    }),
  );
}

export default function FoliateReader({
  bookId,
  bookExt = 'fb2',
  bookTitle = t('common.book'),
  bookAuthor = '',
  coverUrl = '',
  coverAuthHeader = '',
  initialPosition,
  localFile,
  einkActive = false,
  offline = false,
  serverConfig = null,
  nextInSeries = null,
  autoStartTtsToken = 0,
  onClose,
  onStoreSynced,
  onOpenNextInSeries,
  onCloseFromFinish,
}: FoliateReaderProps) {
  const dialog = useDialog();
  const dialogRef = React.useRef(dialog);
  dialogRef.current = dialog;
  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const positionSessionIdRef = React.useRef(createPositionSessionId());
  const positionPromptRef = React.useRef<string | null>(null);
  const sessionReadingSecondsRef = React.useRef(0);

  // Active reading time heartbeat (60s intervals while visible; flushes >= 15s on pause/close).
  // Tracks session seconds even when offline so the finish-card summary has a local fallback.
  React.useEffect(() => {
    if (!bookId) return;
    sessionReadingSecondsRef.current = 0;
    let pendingSec = 0;
    let lastActivity = Date.now();
    let appActive = true;
    const canReport = !offline && Boolean(serverConfig?.url);
    const onActivity = (event: MessageEvent) => {
      if (event.source === iframeRef.current?.contentWindow && event.data?.type === 'inpx-reader-activity') {
        lastActivity = Date.now();
      }
    };
    const flush = (minSec: number) => {
      if (!canReport || !serverConfig) return;
      if (pendingSec < minSec) return;
      const sec = Math.min(1800, Math.floor(pendingSec));
      pendingSec = 0;
      if (sec >= 1) void reportReadingTimeApi(serverConfig, bookId, sec);
    };
    const timer = window.setInterval(() => {
      if (!appActive || document.visibilityState !== 'visible' || Date.now() - lastActivity >= 120_000) return;
      sessionReadingSecondsRef.current += 15;
      if (canReport) {
        pendingSec += 15;
        if (pendingSec >= 60) flush(60);
      }
    }, 15_000);
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush(15);
    };
    const appState = CapApp.addListener('appStateChange', ({ isActive }) => {
      appActive = isActive;
      if (isActive) lastActivity = Date.now();
      else flush(15);
    });
    window.addEventListener('message', onActivity);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      void appState.then(listener => listener.remove()).catch(() => {});
      window.removeEventListener('message', onActivity);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
      flush(15);
    };
  }, [offline, serverConfig, bookId]);
  const positionPromptBusyRef = React.useRef(false);
  const positionPromptQueueRef = React.useRef<MessageEvent[]>([]);
  const positionPromptGenRef = React.useRef(0);
  const flushAckRef = React.useRef<{
    resolve: () => void;
    timer: number;
  } | null>(null);
  const livePushTimerRef = React.useRef<number | null>(null);
  const [iframeSrc, setIframeSrc] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState('');
  const readerPrefsRef = React.useRef(readReaderPrefs());
  const iframeOriginRef = React.useRef<string | null>(null);
  const lastHapticAtRef = React.useRef(0);
  /** Last rating shown by the reader: a failed SET posts it back so the stars roll back. */
  const lastRatingRef = React.useRef<number | null>(null);
  /** Invalidates an in-flight rating GET when the user taps a star before it answers. */
  const ratingSeqRef = React.useRef(0);
  const nativeCallGenRef = React.useRef(0);

  React.useEffect(() => {
    if (!iframeSrc) {
      iframeOriginRef.current = null;
      return;
    }
    try {
      iframeOriginRef.current = new URL(iframeSrc, window.location.href).origin;
    } catch {
      iframeOriginRef.current = window.location.origin;
    }
  }, [iframeSrc]);

  const isTrustedReaderMessage = React.useCallback((event: MessageEvent): boolean => {
    if (event.source !== iframeRef.current?.contentWindow) return false;
    const expected = iframeOriginRef.current;
    if (expected && event.origin !== expected && event.origin !== 'null') return false;
    return true;
  }, []);

  const runPositionPrompt = React.useCallback(async (event: MessageEvent) => {
    const requestId = String(event.data.requestId || '');
    const source = event.source as Window;
    const flatToc = Array.isArray(event.data.flatToc) ? event.data.flatToc : null;
    const promptGen = positionPromptGenRef.current;
    try {
      const localLine = formatPositionProgressLabel(
        Number(event.data.localFraction) || 0,
        Number(event.data.localProgress) || 0,
        resolvePositionDisplayMeta({
          fraction: Number(event.data.localFraction) || 0,
          progress: Number(event.data.localProgress) || 0,
          fb2Href: event.data.localFb2Href,
          position: event.data.localPosition,
          paginatorPage: event.data.localPaginatorPage,
          paginatorPages: event.data.localPaginatorPages,
          sectionIndex: event.data.localSectionIndex,
          textOffset: event.data.localTextOffset,
          textQuote: event.data.localTextQuote,
          textSectionLength: event.data.localTextSectionLength,
        }, flatToc),
      );
      const serverLine = formatPositionProgressLabel(
        Number(event.data.serverFraction) || 0,
        Number(event.data.serverProgress) || 0,
        resolvePositionDisplayMeta({
          fraction: Number(event.data.serverFraction) || 0,
          progress: Number(event.data.serverProgress) || 0,
          fb2Href: event.data.serverFb2Href,
          position: event.data.serverPosition,
          paginatorPage: event.data.serverPaginatorPage,
          paginatorPages: event.data.serverPaginatorPages,
          sectionIndex: event.data.serverSectionIndex,
          textOffset: event.data.serverTextOffset,
          textQuote: event.data.serverTextQuote,
          textSectionLength: event.data.serverTextSectionLength,
        }, flatToc),
      );
      const accepted = await dialog.confirm({
        title: t('foliateReader.continueFromAnotherDevice'),
        message: String(event.data.message || t('common.youHaveReadThisBook')),
        positionCompare: {
          localLabel: t('common.current'),
          localValue: localLine,
          serverLabel: t('foliateReader.onAnotherDevice'),
          serverValue: serverLine,
        },
        confirmLabel: CROSS_DEVICE_POSITION_ACCEPT,
        cancelLabel: CROSS_DEVICE_POSITION_DECLINE,
      });
      source.postMessage({
        type: 'inpx-reader-position-prompt-response',
        requestId,
        accepted,
      }, '*');
      if (positionPromptGenRef.current !== promptGen) return;
    } catch {
      // Never leave the iframe waiting for a response that will not come.
      try {
        source.postMessage({
          type: 'inpx-reader-position-prompt-response',
          requestId,
          accepted: false,
        }, '*');
      } catch {
        /* iframe is gone */
      }
    } finally {
      if (positionPromptGenRef.current !== promptGen) {
        positionPromptBusyRef.current = false;
        positionPromptRef.current = null;
        positionPromptQueueRef.current = [];
        return;
      }
      positionPromptBusyRef.current = false;
      if (positionPromptRef.current === requestId) positionPromptRef.current = null;
      const next = positionPromptQueueRef.current.shift();
      if (next) {
        const nextId = String(next.data.requestId || '');
        if (nextId) {
          positionPromptRef.current = nextId;
          positionPromptBusyRef.current = true;
          void runPositionPrompt(next);
        }
      }
    }
  }, [dialog]);

  React.useEffect(() => {
    positionPromptGenRef.current += 1;
    positionPromptQueueRef.current = [];
    positionPromptBusyRef.current = false;
    positionPromptRef.current = null;
    return () => {
      dialogRef.current.dismiss();
      positionPromptGenRef.current += 1;
      positionPromptQueueRef.current = [];
      positionPromptBusyRef.current = false;
      positionPromptRef.current = null;
    };
  }, [bookId]);

  const enqueuePositionPrompt = React.useCallback((event: MessageEvent) => {
    const requestId = String(event.data.requestId || '');
    if (!requestId || positionPromptRef.current === requestId) return;
    if (positionPromptBusyRef.current) {
      if (!positionPromptQueueRef.current.some((queued) => String(queued.data.requestId || '') === requestId)) {
        positionPromptQueueRef.current.push(event);
      }
      return;
    }
    positionPromptRef.current = requestId;
    positionPromptBusyRef.current = true;
    void runPositionPrompt(event);
  }, [runPositionPrompt]);

  React.useEffect(() => {
    void applyReaderOrientationLock(readerPrefsRef.current.orientationLock);
    return () => {
      void applyReaderOrientationLock('auto');
    };
  }, []);

  const safeAreaRef = React.useRef<SafeAreaInsets>({ top: 0, bottom: 0, left: 0, right: 0 });
  const [readerUseDisplayCutout, setReaderUseDisplayCutout] = React.useState(getReaderUseDisplayCutout);

  React.useEffect(() => {
    const syncCutout = () => setReaderUseDisplayCutout(getReaderUseDisplayCutout());
    window.addEventListener(APP_SETTINGS_HYDRATED_EVENT, syncCutout);
    return () => window.removeEventListener(APP_SETTINGS_HYDRATED_EVENT, syncCutout);
  }, []);

  React.useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
    void ReaderNative.setDisplayCutoutMode({ enabled: readerUseDisplayCutout }).catch(() => {});
    return () => {
      void ReaderNative.setDisplayCutoutMode({ enabled: false }).catch(() => {});
    };
  }, [readerUseDisplayCutout]);

  const storageUri = localFile.storageUri;
  const localFileName = localFile.localFileName;

  React.useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;

    const owner = ++volumeCaptureOwnerSeq;
    void ReaderNative.setSystemTextSelectionMenuEnabled({ enabled: false });
    void ReaderNative.setVolumeKeysCapture({ enabled: true }).catch(() => {});
    void ReaderNative.setPageKeysCapture({ enabled: true }).catch(() => {});
    return () => {
      void ReaderNative.setSystemTextSelectionMenuEnabled({ enabled: true });
      // Ignore stale disable after a newer Foliate mount claimed capture.
      if (volumeCaptureOwnerSeq === owner) {
        void ReaderNative.setVolumeKeysCapture({ enabled: false }).catch(() => {});
        void ReaderNative.setPageKeysCapture({ enabled: false }).catch(() => {});
      }
    };
  }, []);

  const immersiveRef = React.useRef(false);

  const applyImmersiveStatusBar = React.useCallback((enabled: boolean) => {
    if (Capacitor.getPlatform() !== 'android') return;
    const statusOwner = statusBarOwnerSeq;
    void (async () => {
      try {
        await StatusBar.setOverlaysWebView({ overlay: true });
        if (statusBarOwnerSeq !== statusOwner) return;
        if (enabled) {
          await StatusBar.hide();
        } else {
          await StatusBar.show();
        }
      } catch {
        // ignore
      }
    })();
  }, []);

  React.useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;

    const lightOwner = ++lightSwipeOwnerSeq;
    const statusOwner = ++statusBarOwnerSeq;
    immersiveRef.current = false;
    void (async () => {
      try {
        // Edge-to-edge: #reader-body сдвигает текст на --r-safe-top (камера/cutout).
        // overlay:false на Android 15 часто всё равно рисует под статус-баром,
        // а inset при этом = 0 → текст лезет в punch-hole.
        await StatusBar.setOverlaysWebView({ overlay: true });
        await StatusBar.show();
      } catch {
        // ignore
      }
    })();

    const reapplyIfImmersive = () => {
      if (immersiveRef.current) applyImmersiveStatusBar(true);
    };
    const onVisChange = () => {
      if (document.visibilityState === 'visible') reapplyIfImmersive();
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('focus', reapplyIfImmersive);
    const appStateHandle = CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) reapplyIfImmersive();
    });

    return () => {
      immersiveRef.current = false;
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('focus', reapplyIfImmersive);
      void appStateHandle.then((h) => h.remove()).catch(() => {});
      // Свайп подсветки перехватывает касания в dispatchTouchEvent на всё приложение,
      // поэтому вне читалки он обязан быть выключен — иначе ломает прокрутку списков.
      if (lightSwipeOwnerSeq === lightOwner) {
        void ReaderNative.setLightSwipe({ enabled: false }).catch(() => {});
      }
      void ReaderNative.setBrightness({ level: -1 }).catch(() => {});
      // Bump so in-flight immersive hide/show from the old mount is ignored.
      const lastOwner = statusBarOwnerSeq === statusOwner;
      if (lastOwner) {
        statusBarOwnerSeq += 1;
      }
      void (async () => {
        try {
          await StatusBar.show();
          await StatusBar.setOverlaysWebView({ overlay: true });
        } catch {
          // ignore
        }
        // Only the last open reader returns the bar to the app theme.
        if (lastOwner) await restoreAppStatusBar();
      })();
    };
  }, []);

  const iframeGenerationRef = React.useRef(0);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const flushReaderPositionAndWait = React.useCallback((timeoutMs = 2000): Promise<void> => {
    return new Promise((resolve) => {
      if (flushAckRef.current) {
        clearTimeout(flushAckRef.current.timer);
        flushAckRef.current.resolve();
      }
      // Нет живого iframe (книга ещё грузится) — ack не придёт, не ждём таймаут.
      if (!iframeRef.current?.contentWindow) {
        resolve();
        return;
      }
      const timer = window.setTimeout(() => {
        flushAckRef.current = null;
        resolve();
      }, timeoutMs);
      flushAckRef.current = { resolve, timer };
      iframeRef.current?.contentWindow?.postMessage({ type: 'inpx-reader-flush-position' }, '*');
    });
  }, []);

  const closingRef = React.useRef(false);
  React.useEffect(() => {
    closingRef.current = false;
    nativeCallGenRef.current += 1;
  }, [bookId]);

  const requestClose = React.useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    void flushReaderPositionAndWait().then(() => {
      try {
        const win = iframeRef.current?.contentWindow as
          | (Window & { __READER_TEARDOWN__?: () => void })
          | null
          | undefined;
        win?.__READER_TEARDOWN__?.();
      } catch {
        /* ignore */
      }
      void ReaderNative.stopTts().catch(() => {});
      void ReaderNative.setMotionWatch({ enabled: false }).catch(() => {});
      void ReaderNative.updateTtsMediaSession({ active: false, playing: false }).catch(() => {});
      onClose();
    });
  }, [flushReaderPositionAndWait, onClose]);

  const postReaderSeed = React.useCallback((win: Window | null) => {
    if (!win || !bookId) return;
    const data = readOfflineReaderData(bookId);
    win.postMessage({
      type: 'inpx-reader-seed-store',
      bookId,
      data,
    }, '*');
  }, [bookId]);

  // The reader waits until the book is shown and ignores a token it has already handled.
  const autoStartTtsRef = React.useRef(autoStartTtsToken);
  autoStartTtsRef.current = autoStartTtsToken;
  const postAutoStartTts = React.useCallback((win: Window | null) => {
    const token = autoStartTtsRef.current;
    if (!win || !token) return;
    win.postMessage({ type: 'inpx-reader-autostart-tts', token }, '*');
  }, []);

  React.useEffect(() => {
    if (autoStartTtsToken) postAutoStartTts(iframeRef.current?.contentWindow ?? null);
  }, [autoStartTtsToken, postAutoStartTts]);

  const postOpenSyncDone = React.useCallback((win: Window | null) => {
    if (!win || !bookId) return;
    win.postMessage({ type: 'inpx-reader-open-sync-done', bookId }, '*');
  }, [bookId]);

  const serverConfigRef = React.useRef(serverConfig);
  serverConfigRef.current = serverConfig;

  React.useEffect(() => {
    positionSessionIdRef.current = createPositionSessionId();
    ensureOpenBookPositionSession(bookId, positionSessionIdRef.current);
  }, [bookId]);

  const liveSyncEnabled = Boolean(!offline && serverConfig?.connectionStatus === 'connected');

  React.useEffect(() => {
    if (!liveSyncEnabled || !bookId) return;
    let cancelled = false;
    const run = async () => {
      const cfg = serverConfigRef.current;
      if (!cfg) return;
      try {
        const result = await syncOpenBookPosition(cfg, bookId, positionSessionIdRef.current);
        if (cancelled || result !== 'prompt') return;
        postReaderSeed(iframeRef.current?.contentWindow ?? null);
      } catch {
        /* auth expiry is handled by the app sync pipeline */
      }
    };
    const start = window.setTimeout(() => { void run(); }, 1500);
    const poll = window.setInterval(() => { void run(); }, OPEN_BOOK_POSITION_POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(start);
      window.clearInterval(poll);
    };
  }, [bookId, liveSyncEnabled, postReaderSeed]);

  const postReaderChromeInsets = React.useCallback((target: Window | null) => {
    postSafeAreaToWindow(target, safeAreaRef.current);
    target?.postMessage({ type: 'inpx-reader-cutout', enabled: readerUseDisplayCutout }, '*');
  }, [readerUseDisplayCutout]);

  // Keep session metadata fresh without remounting the Foliate iframe
  // (nextInSeries / offline / cover changes must not tear down the book).
  React.useEffect(() => {
    if (!iframeSrc || !localFileName || !storageUri) return;
    writeFoliateReaderSession({
      bookId,
      bookExt,
      bookTitle,
      bookAuthor,
      coverUrl,
      coverAuthHeader,
      initialPosition,
      localFile: { storageUri, localFileName },
      einkActive,
      offline,
      nextInSeries,
    });
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'inpx-reader-offline', offline: Boolean(offline) },
      '*',
    );
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'inpx-reader-eink', active: Boolean(einkActive) },
      '*',
    );
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'inpx-reader-cutout', enabled: readerUseDisplayCutout },
      '*',
    );
  }, [
    iframeSrc,
    bookId,
    bookExt,
    bookTitle,
    bookAuthor,
    coverUrl,
    coverAuthHeader,
    initialPosition,
    storageUri,
    localFileName,
    einkActive,
    readerUseDisplayCutout,
    offline,
    nextInSeries,
  ]);

  React.useEffect(() => {
    let cancelled = false;
    const generation = ++iframeGenerationRef.current;

    void (async () => {
      setLoadError('');

      if (!localFileName || !storageUri) {
        debugSessionLog('H1', 'FoliateReader:init', 'missing local file', {
          bookId,
          localFileName: Boolean(localFileName),
          storageUri: Boolean(storageUri),
        });
        if (!cancelled) setLoadError(t('foliateReader.theBookIsNotDownloaded'));
        return;
      }

      try {
        debugSessionLog('H1', 'FoliateReader:init', 'start', { bookId, bookExt, localFileName });
        safeAreaRef.current = await prepareReaderSafeArea();
        if (cancelled) return;

        writeFoliateReaderSession({
          bookId,
          bookExt,
          bookTitle,
          bookAuthor,
          coverUrl,
          coverAuthHeader,
          initialPosition,
          localFile: { storageUri, localFileName },
          einkActive,
          offline,
          nextInSeries,
        });
        if (cancelled) return;

        primeReaderLocalStorage(bookId);
        const readerData = readOfflineReaderData(bookId);
        const query = new URLSearchParams({ bookId, ext: bookExt });
        if (initialPosition) {
          query.set('pos', initialPosition);
          const ann = (readerData.annotations || []).find((item) => item.cfi && item.cfi === initialPosition);
          if (ann) query.set('ann', String(ann.id));
        } else {
          const frac = readerData.fraction != null && Number.isFinite(Number(readerData.fraction))
            ? Number(readerData.fraction)
            : (Number(readerData.progress) || 0) / 100;
          if (frac > 0.001) query.set('frac', String(frac));
          if (readerData.fb2Href) query.set('fb2', String(readerData.fb2Href));
        }
        if (einkActive) query.set('eink', '1');
        query.set('session', String(Date.now()));
        // The page is generated per interface language (scripts/generate-reader-html.mjs).
        setIframeSrc(`./inpx-reader/${getLocale() === 'en' ? 'index.en.html' : 'index.html'}?${query.toString()}`);
        debugSessionLog('H1', 'FoliateReader:init', 'iframe src set', { bookId });
      } catch (e: unknown) {
        debugSessionLog('H1', 'FoliateReader:init', 'failed', {
          msg: e instanceof Error ? e.message : String(e),
        });
        if (!cancelled) {
          setLoadError(e instanceof Error ? e.message : t('common.couldNotOpenTheBook'));
        }
      }
    })();

    return () => {
      cancelled = true;
      if (flushAckRef.current) {
        clearTimeout(flushAckRef.current.timer);
        flushAckRef.current.resolve();
        flushAckRef.current = null;
      }
      const finishTeardown = () => {
        // Never null a newer iframe that replaced this generation.
        if (iframeGenerationRef.current !== generation) return;
        try {
          const win = iframeRef.current?.contentWindow as
            | (Window & { __READER_TEARDOWN__?: () => void })
            | null
            | undefined;
          win?.__READER_TEARDOWN__?.();
        } catch {
          /* ignore */
        }
        void ReaderNative.stopTts().catch(() => {});
        void ReaderNative.setMotionWatch({ enabled: false }).catch(() => {});
        void ReaderNative.updateTtsMediaSession({ active: false, playing: false }).catch(() => {});
        if (iframeRef.current) iframeRef.current.src = 'about:blank';
        if (mountedRef.current) setIframeSrc(null);
      };
      // Close already flushed (or is flushing); blank sync so wake-lock/TTS do not linger.
      if (closingRef.current) {
        finishTeardown();
        return;
      }
      void flushReaderPositionAndWait().then(finishTeardown);
    };
    // Identity of the open book only — metadata updates go through session + postMessage.
    // Do not remount when einkActive flips after getDeviceInfo (BOOX); session effect pushes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional narrow deps
  }, [bookId, bookExt, storageUri, localFileName, flushReaderPositionAndWait]);

  React.useEffect(() => {
    let alive = true;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'inpx-reader-request-book-file') return;
      if (!isTrustedReaderMessage(event)) return;

      const target = event.source as Window;
      // Paths come from the open book in the parent — never from iframe payload.
      const fileUri = storageUri;
      const filePath = localFileName;
      const requestId = event.data.requestId;
      const forceBridge = event.data.forceBridge === true;

      if (!fileUri || !filePath) {
        target.postMessage({
          type: 'inpx-reader-book-file',
          requestId,
          error: t('foliateReader.theBookFileWasNot'),
        }, '*');
        return;
      }

      void (async () => {
        debugSessionLog('H2', 'FoliateReader:fileRequest', 'start', { filePath, bookId, forceBridge });
        try {
          // Always a fetchable file-URL (disk or streamed book-cache). Never base64
          // the whole FB2/EPUB through the Capacitor bridge — that OOMs at ~20+ MB.
          const fileUrl = await resolveStorageFileUrl(
            { uri: fileUri, label: '' },
            filePath,
            { preferCache: forceBridge },
          );
          if (!alive || event.source !== iframeRef.current?.contentWindow) return;
          if (fileUrl) {
            debugSessionLog('H2', 'FoliateReader:fileRequest', 'file-url', {
              bookId,
              filePath,
              forceBridge,
            });
            target.postMessage({ type: 'inpx-reader-book-file', requestId, url: fileUrl }, '*');
            return;
          }
          throw new Error(t('foliateReader.couldNotOpenTheBook'));
        } catch (e: unknown) {
          if (!alive || event.source !== iframeRef.current?.contentWindow) return;
          debugSessionLog('H2', 'FoliateReader:fileRequest', 'failed', {
            msg: e instanceof Error ? e.message : String(e),
            filePath,
          });
          const error = isStoragePermissionError(e)
            ? STORAGE_PERMISSION_REVOKED_MSG
            : e instanceof Error
              ? e.message
              : t('foliateReader.couldNotReadTheFile');
          if (isStoragePermissionError(e)) {
            setLoadError(STORAGE_PERMISSION_REVOKED_MSG);
          }
          target.postMessage({
            type: 'inpx-reader-book-file',
            requestId,
            error,
          }, '*');
        }
      })();
    };

    window.addEventListener('message', onMessage);
    return () => {
      alive = false;
      window.removeEventListener('message', onMessage);
    };
  }, [storageUri, localFileName, bookId, isTrustedReaderMessage]);

  React.useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const onLoad = () => {
      const win = iframe.contentWindow;
      postReaderChromeInsets(win);
      postReaderSeed(win);
      win?.postMessage({
        type: 'inpx-native-ready',
        ready: Capacitor.isNativePlatform(),
      }, '*');
      postAutoStartTts(win);
      // Open-sync may have finished before the iframe listener was ready.
      if (offline || peekRecentBookOpenSyncDone(bookId)) {
        postReaderSeed(win);
        postOpenSyncDone(win);
      }
    };

    iframe.addEventListener('load', onLoad);
    // WebView may fire load before this effect attaches.
    try {
      if (iframe.contentDocument?.readyState === 'complete') {
        onLoad();
      }
    } catch {
      /* cross-origin / not ready */
    }
    return () => iframe.removeEventListener('load', onLoad);
  }, [iframeSrc, bookId, offline, postAutoStartTts, postReaderChromeInsets, postReaderSeed, postOpenSyncDone]);

  React.useEffect(() => {
    const onSyncDone = (event: Event) => {
      const detail = (event as CustomEvent<{ bookId?: string }>).detail;
      if (String(detail?.bookId || '') !== bookId) return;
      const win = iframeRef.current?.contentWindow ?? null;
      postReaderSeed(win);
      postOpenSyncDone(win);
    };
    window.addEventListener(BOOK_OPEN_SYNC_DONE_EVENT, onSyncDone);
    return () => window.removeEventListener(BOOK_OPEN_SYNC_DONE_EVENT, onSyncDone);
  }, [bookId, postReaderSeed, postOpenSyncDone]);

  React.useEffect(() => {
    let cancelled = false;
    void getSafeAreaInsets().then((insets) => {
      if (cancelled) return;
      safeAreaRef.current = insets;
      postReaderChromeInsets(iframeRef.current?.contentWindow ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [iframeSrc, postReaderChromeInsets]);

  /** Re-post safe area after rotation — insets change while iframe stays mounted. */
  React.useEffect(() => {
    if (!iframeSrc) return;
    let cancelled = false;
    let debounceTimer: number | null = null;

    const refreshSafeArea = () => {
      void getSafeAreaInsets().then((insets) => {
        if (cancelled) return;
        safeAreaRef.current = insets;
        storeReaderSafeArea(insets);
        postReaderChromeInsets(iframeRef.current?.contentWindow ?? null);
      });
    };

    const onViewportChange = () => {
      if (debounceTimer != null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(refreshSafeArea, 150);
    };

    window.addEventListener('orientationchange', onViewportChange);
    window.addEventListener('resize', onViewportChange);

    return () => {
      cancelled = true;
      if (debounceTimer != null) window.clearTimeout(debounceTimer);
      window.removeEventListener('orientationchange', onViewportChange);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [iframeSrc, postReaderChromeInsets]);

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'inpx-debug-log') {
        debugSessionLog(
          String(event.data.hypothesisId || 'H3'),
          String(event.data.location || 'iframe'),
          String(event.data.message || ''),
          (event.data.data as Record<string, unknown>) || {},
        );
        return;
      }

      if (event.data?.type === 'inpx-reader-sync-store' && event.data.bookId === bookId) {
        if (!isTrustedReaderMessage(event)) return;
        applyIframeReaderStore(bookId, event.data.data || {});
        onStoreSynced?.();
        if (
          !offline
          && serverConfig
          && serverConfig.connectionStatus === 'connected'
        ) {
          if (livePushTimerRef.current != null) window.clearTimeout(livePushTimerRef.current);
          livePushTimerRef.current = window.setTimeout(() => {
            livePushTimerRef.current = null;
            const liveConfig = serverConfigRef.current;
            if (!liveConfig || liveConfig.connectionStatus !== 'connected') return;
            void syncOpenBookPosition(liveConfig, bookId, positionSessionIdRef.current)
              .then((result) => {
                if (result === 'prompt') {
                  postReaderSeed(iframeRef.current?.contentWindow ?? null);
                }
              })
              .catch(() => {});
          }, 2000);
        }
        if (flushAckRef.current) {
          clearTimeout(flushAckRef.current.timer);
          const { resolve } = flushAckRef.current;
          flushAckRef.current = null;
          resolve();
        }
        return;
      }

      if (
        event.data?.type === 'inpx-reader-position-prompt-request'
        && event.data?.bookId === bookId
        && isTrustedReaderMessage(event)
      ) {
        enqueuePositionPrompt(event);
        return;
      }

      if (event.data?.type === 'inpx-reader-close') {
        if (!isTrustedReaderMessage(event)) return;
        requestClose();
        return;
      }
      if (
        event.data?.type === 'inpx-reader-share'
        && isTrustedReaderMessage(event)
      ) {
        const text = String(event.data.text || '').trim();
        const title = String(event.data.title || t('foliateReader.quote'));
        if (text) {
          void (async () => {
            try {
              await Share.share({ title, text, dialogTitle: t('foliateReader.shareTheQuote') });
            } catch {
              try {
                await navigator.clipboard.writeText(text);
              } catch {
                /* ignore */
              }
            }
          })();
        }
        return;
      }

      if (
        event.data?.type === 'inpx-reader-open-next-series'
        && isTrustedReaderMessage(event)
      ) {
        const nextId = String(event.data.bookId || '').trim();
        if (!nextId) return;
        void flushReaderPositionAndWait().then(() => {
          onOpenNextInSeries?.(nextId);
        });
        return;
      }

      if (
        event.data?.type === 'inpx-reader-close-from-finish'
        && isTrustedReaderMessage(event)
      ) {
        onCloseFromFinish?.();
        requestClose();
        return;
      }

      if (event.data?.type === 'inpx-reader-dictionary' && isTrustedReaderMessage(event)) {
        const port = event.ports[0];
        if (!port) return;
        const { word, lang, target } = event.data;
        const reply = (data: unknown) => {
          port.postMessage(data);
          port.close();
        };
        if (offline || !serverConfig?.url) {
          reply({ error: 'OFFLINE' });
        } else if (typeof word === 'string' && typeof lang === 'string' && typeof target === 'string') {
          void fetchReaderDictionary(serverConfig, { word, lang, target })
            .then((entry) => reply({ entry }))
            .catch((error) => reply({ error: isUnreachableServerError(error) ? 'OFFLINE' : 'UNAVAILABLE' }));
        } else {
          reply({ error: 'UNAVAILABLE' });
        }
        return;
      }

      if (
        event.data?.type === 'inpx-reader-finish-stats-get'
        && isTrustedReaderMessage(event)
      ) {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        const localSec = sessionReadingSecondsRef.current;
        if (offline || !serverConfig?.url || !bookId) {
          win.postMessage({ type: 'inpx-reader-finish-stats-state', readingSeconds: localSec }, '*');
          return;
        }
        void fetchBookReadingTimeApi(serverConfig, bookId)
          .then((serverSec) => {
            const total = Math.max(serverSec ?? 0, sessionReadingSecondsRef.current);
            iframeRef.current?.contentWindow?.postMessage(
              { type: 'inpx-reader-finish-stats-state', readingSeconds: total },
              '*',
            );
          })
          .catch(() => {
            iframeRef.current?.contentWindow?.postMessage(
              { type: 'inpx-reader-finish-stats-state', readingSeconds: sessionReadingSecondsRef.current },
              '*',
            );
          });
        return;
      }

      if (
        event.data?.type === 'inpx-reader-rating-get'
        && isTrustedReaderMessage(event)
      ) {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        if (offline || !serverConfig?.url || !bookId) {
          lastRatingRef.current = null;
          win.postMessage({ type: 'inpx-reader-rating-state', rating: null }, '*');
          return;
        }
        const seq = ++ratingSeqRef.current;
        void fetchBookRating(serverConfig, bookId)
          .then((rating) => {
            if (seq !== ratingSeqRef.current) return;
            lastRatingRef.current = rating;
            iframeRef.current?.contentWindow?.postMessage({ type: 'inpx-reader-rating-state', rating }, '*');
          })
          .catch(() => {
            if (seq !== ratingSeqRef.current) return;
            lastRatingRef.current = null;
            iframeRef.current?.contentWindow?.postMessage({ type: 'inpx-reader-rating-state', rating: null }, '*');
          });
        return;
      }

      if (
        event.data?.type === 'inpx-reader-rating-set'
        && isTrustedReaderMessage(event)
      ) {
        if (offline || !serverConfig?.url || !bookId) return;
        const target = Math.max(0, Math.min(5, Math.floor(Number(event.data.rating) || 0)));
        // Invalidates an in-flight GET: its answer would otherwise overwrite the new rating.
        const seq = ++ratingSeqRef.current;
        void setBookRatingApi(serverConfig, bookId, target)
          .then((saved) => {
            if (seq !== ratingSeqRef.current) return;
            lastRatingRef.current = saved;
            iframeRef.current?.contentWindow?.postMessage({ type: 'inpx-reader-rating-state', rating: saved, saved: true }, '*');
          })
          .catch(() => {
            if (seq !== ratingSeqRef.current) return;
            iframeRef.current?.contentWindow?.postMessage({
              type: 'inpx-reader-rating-state',
              rating: lastRatingRef.current
            }, '*');
          });
        return;
      }

      if (
        event.data?.type === 'inpx-reader-haptic'
        && isTrustedReaderMessage(event)
        && Capacitor.isNativePlatform()
      ) {
        if (einkActive) return;
        const now = Date.now();
        // Защита от пачки relocate при открытии книги / быстром листании.
        if (now - lastHapticAtRef.current < 220) return;
        lastHapticAtRef.current = now;
        const kind = event.data.kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light;
        void Haptics.impact({ style: kind }).catch(() => {});
        return;
      }

      if (
        event.data?.type === 'inpx-reader-status-bar'
        && isTrustedReaderMessage(event)
      ) {
        if (typeof event.data.color === 'string') {
          void syncReaderStatusBar(event.data.color).then(() => {
            if (immersiveRef.current) applyImmersiveStatusBar(true);
          });
        }
        return;
      }

      if (
        event.data?.type === 'inpx-reader-immersive'
        && isTrustedReaderMessage(event)
      ) {
        const enabled = Boolean(event.data.enabled);
        immersiveRef.current = enabled;
        applyImmersiveStatusBar(enabled);
        return;
      }

      if (
        event.data?.type === 'inpx-reader-native-handshake'
        && isTrustedReaderMessage(event)
      ) {
        (event.source as Window).postMessage({
          type: 'inpx-native-ready',
          ready: Capacitor.isNativePlatform(),
        }, '*');
        return;
      }

      if (event.data?.type === 'inpx-native-call' && isTrustedReaderMessage(event)) {
        const callGen = nativeCallGenRef.current;
        void handleNativeCall(
          event.data.id,
          event.data.method,
          event.data.data,
          iframeRef.current?.contentWindow ?? null,
          () => callGen !== nativeCallGenRef.current,
        );
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (livePushTimerRef.current != null) {
        window.clearTimeout(livePushTimerRef.current);
        livePushTimerRef.current = null;
      }
    };
  }, [bookId, einkActive, enqueuePositionPrompt, flushReaderPositionAndWait, isTrustedReaderMessage, offline, onCloseFromFinish, onOpenNextInSeries, onStoreSynced, postReaderSeed, requestClose, serverConfig]);

  React.useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const ttsMediaAction = ReaderNative.addListener('ttsMediaAction', (data) => {
      iframeRef.current?.contentWindow?.postMessage({
        type: 'inpx-native-event',
        event: 'ttsMediaAction',
        data,
      }, '*');
    });
    return () => {
      void ttsMediaAction.then((h) => h.remove());
      void ReaderNative.stopTts().catch(() => {});
      void ReaderNative.setMotionWatch({ enabled: false }).catch(() => {});
      void ReaderNative.updateTtsMediaSession({ active: false, playing: false }).catch(() => {});
    };
  }, []);

  React.useEffect(() => {
    const onVolumeKey = (e: Event) => {
      const detail = (e as CustomEvent<{ direction: 'prev' | 'next' }>).detail;
      iframeRef.current?.contentWindow?.postMessage({
        type: 'reader-volume-key',
        direction: detail?.direction,
      }, '*');
    };
    window.addEventListener('reader-volume-key', onVolumeKey);
    const onPageKey = (e: Event) => {
      const detail = (e as CustomEvent<{ direction: 'prev' | 'next' }>).detail;
      iframeRef.current?.contentWindow?.postMessage({
        type: 'reader-page-key',
        direction: detail?.direction,
      }, '*');
    };
    window.addEventListener('reader-page-key', onPageKey);
    return () => {
      window.removeEventListener('reader-volume-key', onVolumeKey);
      window.removeEventListener('reader-page-key', onPageKey);
    };
  }, []);

  React.useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'inpx-reader-next-series',
        nextInSeries: nextInSeries?.bookId
          ? { bookId: nextInSeries.bookId, title: nextInSeries.title || '' }
          : null,
      },
      '*',
    );
  }, [nextInSeries, iframeSrc]);

  useBackHandler(() => {
    if (loadError || !iframeSrc || iframeRef.current?.contentDocument?.readyState === 'loading') {
      if (loadError) onClose();
      else void requestClose();
      return true;
    }
    const win = iframeRef.current?.contentWindow;
    if (!win) {
      void requestClose();
      return true;
    }
    win.postMessage({ type: 'inpx-reader-back' }, '*');
    return true;
  });

  if (loadError) {
    return (
      <div className="fixed inset-0 z-[200] flex flex-col justify-center bg-[var(--app-bg)] text-[var(--app-text)]">
        <EmptyState
          icon={BookOpen}
          tone="error"
          title={t('common.couldNotOpenTheBook')}
          description={t('foliateReader.checkTheFileOnThe')}
          actionLabel={t('common.back')}
          actionVariant="secondary"
          onAction={onClose}
        />
      </div>
    );
  }

  if (!iframeSrc) {
    return <div className="fixed inset-0 z-[200] bg-[var(--app-bg)]" />;
  }

  return (
    <div className="fixed inset-0 z-[200]">
      <iframe
        ref={iframeRef}
        title={bookTitle}
        src={iframeSrc}
        className="absolute inset-0 h-full w-full border-0 bg-[var(--app-surface)]"
        allow="fullscreen"
      />
    </div>
  );
}

async function handleNativeCall(
  id: string,
  method: string,
  data: Record<string, unknown> | undefined,
  target: Window | null,
  isStale: () => boolean,
) {
  const reply = (result?: unknown, error?: string) => {
    if (isStale()) return;
    target?.postMessage({ type: 'inpx-native-response', id, result, error }, '*');
  };

  if (!Capacitor.isNativePlatform()) {
    reply(undefined, 'Native API unavailable');
    return;
  }

  if (!isReaderNativeBridgeMethod(method)) {
    reply(undefined, `Unknown method: ${method}`);
    return;
  }

  try {
    const plugin = ReaderNative as unknown as Record<string, (opts?: Record<string, unknown>) => Promise<unknown>>;
    const fn = plugin[method];
    if (typeof fn !== 'function') {
      reply(undefined, `Unknown method: ${method}`);
      return;
    }
    const result = await fn(data);
    reply(result);
  } catch (e: unknown) {
    reply(undefined, e instanceof Error ? e.message : 'Native call failed');
  }
}
