/**
 * Обработка Android shortcut / виджетов («Продолжить», экраны приложения) и VIEW intent для fb2/epub.
 */

import React from 'react';
import { App as CapApp } from '@capacitor/app';
import { Book, ServerConfig } from '../types';
import type { LocalRecentReadingItem } from '../lib/localReadingProgress';
import { isNativeApp } from '../lib/platform';
import {
  LaunchIntent,
  findBookByLaunchUri,
  isLaunchPayload,
  type LaunchIntentPayload,
} from '../lib/launchIntent';
import type { StorageDirectory } from '../lib/storageDirectory';
import { importExternalBookFromUri, findImportedBookByUri } from '../lib/importExternalBook';
import type { AppTab } from '../components/AppShell';
import { useSnackbar } from '../ui/Snackbar';
import { bookContentUrl, displayCoverUrl } from '../lib/inpxClient';
import { t } from '../i18n';

function localRecentToBook(item: LocalRecentReadingItem, config: ServerConfig): Book {
  return {
    id: item.id,
    title: item.title,
    author: item.authorsDisplay,
    ext: item.ext,
    series: item.series,
    seriesNo: item.seriesNo,
    contentUrl: bookContentUrl(config, item.id),
    coverUrl: displayCoverUrl(config, item.id, 'thumb'),
    readProgress: item.readProgress,
    ...(item.rating && item.rating > 0 ? { rating: item.rating } : {}),
  };
}

interface UseAndroidLaunchOptions {
  ready: boolean;
  serverConfig: ServerConfig;
  storageDirectory: StorageDirectory | null;
  localRecentReading: LocalRecentReadingItem[];
  downloadedBooks: Book[];
  onContinueBook: (book: Book) => void;
  onOpenBook: (book: Book) => void;
  onRegisterImportedBook: (book: Book) => void;
  onTabChange: (tab: AppTab) => void;
  /** Widget «open» targets; closes the reader when one is open. */
  onOpenScreen: (tab: AppTab) => void;
  /** «Новое у любимых» widget: a book's page. */
  onOpenBookDetails: (book: { id: string; title: string; author: string; ext: string }) => void;
  /** Read-aloud widget: start read-aloud in this book once the reader has it open. */
  onRequestTtsAutostart: (bookId: string) => void;
}

export function useAndroidLaunch({
  ready,
  serverConfig,
  storageDirectory,
  localRecentReading,
  downloadedBooks,
  onContinueBook,
  onOpenBook,
  onRegisterImportedBook,
  onTabChange,
  onOpenScreen,
  onOpenBookDetails,
  onRequestTtsAutostart,
}: UseAndroidLaunchOptions) {
  const snackbar = useSnackbar();
  /** VIEW intents currently being handled (in-flight only; token lets rebind release old entries). */
  const viewInFlightRef = React.useRef(new Map<string, symbol>());
  /** Recently imported book by URI, before React has delivered downloadedBooks to this hook. */
  const recentlyImportedRef = React.useRef(new Map<string, { book: Book; at: number; wasPresent?: boolean }>());
  const mountedRef = React.useRef(true);
  const lastContinueAtRef = React.useRef(0);

  // Keep volatile data in refs so the launch listener effect does not remount
  // on every books/recent update (which used to cancel in-flight VIEW imports).
  const serverConfigRef = React.useRef(serverConfig);
  const storageDirectoryRef = React.useRef(storageDirectory);
  const localRecentReadingRef = React.useRef(localRecentReading);
  const downloadedBooksRef = React.useRef(downloadedBooks);
  const onContinueBookRef = React.useRef(onContinueBook);
  const onOpenBookRef = React.useRef(onOpenBook);
  const onRegisterImportedBookRef = React.useRef(onRegisterImportedBook);
  const onTabChangeRef = React.useRef(onTabChange);
  const onOpenScreenRef = React.useRef(onOpenScreen);
  const onOpenBookDetailsRef = React.useRef(onOpenBookDetails);
  const onRequestTtsAutostartRef = React.useRef(onRequestTtsAutostart);
  const snackbarRef = React.useRef(snackbar);

  serverConfigRef.current = serverConfig;
  storageDirectoryRef.current = storageDirectory;
  localRecentReadingRef.current = localRecentReading;
  downloadedBooksRef.current = downloadedBooks;
  onContinueBookRef.current = onContinueBook;
  onOpenBookRef.current = onOpenBook;
  onRegisterImportedBookRef.current = onRegisterImportedBook;
  onTabChangeRef.current = onTabChange;
  onOpenScreenRef.current = onOpenScreen;
  onOpenBookDetailsRef.current = onOpenBookDetails;
  onRequestTtsAutostartRef.current = onRequestTtsAutostart;
  snackbarRef.current = snackbar;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Keep the memo only while the imported book is still downloadable. An opaque content URI
  // cannot be re-found by name; a deleted book or one whose localFileName was cleared must
  // expire the memo so the next VIEW re-imports instead of reopening a stale path.
  React.useEffect(() => {
    const pending = recentlyImportedRef.current;
    if (!pending.size) return;
    for (const [uri, entry] of [...pending]) {
      const current = downloadedBooks.find((book) => book.id === entry.book.id);
      if (current) {
        entry.wasPresent = true;
        if (!current.localFileName?.trim()) { pending.delete(uri); continue; }
        entry.book = current;
      } else if (entry.wasPresent) {
        pending.delete(uri);
      }
    }
  }, [downloadedBooks]);

  const dispatch = React.useCallback(
    (payload: LaunchIntentPayload) => {

      if (payload.action === 'continue') {
        // Constant JSON key — debounce only; never permanent handled, or widget taps die after first use.
        const now = Date.now();
        if (now - lastContinueAtRef.current < 1200) return;
        lastContinueAtRef.current = now;
        const recentList = localRecentReadingRef.current;
        const wantedId = payload.bookId;
        if (wantedId) {
          const fromDownloaded = downloadedBooksRef.current.find(
            (b) => b.id === wantedId && Boolean(b.localFileName?.trim()),
          );
          if (fromDownloaded) {
            if (payload.startTts) onRequestTtsAutostartRef.current(fromDownloaded.id);
            onContinueBookRef.current(fromDownloaded);
            return;
          }
          const fromRecent = recentList.find((item) => item.id === wantedId);
          if (fromRecent) {
            // Recent metadata without a local file — don't open a broken reader.
            snackbarRef.current.show(t('androidLaunch.theBookFileIsUnavailable'));
            onTabChangeRef.current('library');
            return;
          }
          snackbarRef.current.show(t('androidLaunch.theBookFromTheWidget'));
          onTabChangeRef.current('home');
          return;
        }
        const recent = recentList[0];
        if (!recent) {
          snackbarRef.current.show(t('androidLaunch.noBookToContinueReading'));
          onTabChangeRef.current('home');
          return;
        }
        const recentOnDisk = downloadedBooksRef.current.find(
          (b) => b.id === recent.id && Boolean(b.localFileName?.trim()),
        );
        if (!recentOnDisk) {
          snackbarRef.current.show(t('androidLaunch.theBookFileIsUnavailable'));
          onTabChangeRef.current('library');
          return;
        }
        if (payload.startTts) onRequestTtsAutostartRef.current(recentOnDisk.id);
        onContinueBookRef.current(recentOnDisk);
        return;
      }

      // Widget taps fire again and again — like «continue», never remembered as handled.
      if (payload.action === 'open') {
        onOpenScreenRef.current(payload.target);
        return;
      }
      if (payload.action === 'book') {
        onOpenBookDetailsRef.current({
          id: payload.bookId,
          title: payload.title || '',
          author: payload.author || '',
          ext: payload.ext || '',
        });
        return;
      }

      if (payload.action === 'view') {
        const viewKey = payload.uri;
        if (viewInFlightRef.current.has(viewKey)) return;
        const recentImport = recentlyImportedRef.current.get(viewKey);
        if (recentImport) {
          const current = downloadedBooksRef.current.find((book) => book.id === recentImport.book.id);
          const valid = current?.localFileName?.trim()
            ? current
            : (!current && !recentImport.wasPresent && Date.now() - recentImport.at < 30_000 ? recentImport.book : null);
          if (valid) {
            onOpenBookRef.current(valid);
            return;
          }
          recentlyImportedRef.current.delete(viewKey);
        }
        const token = Symbol(viewKey);
        viewInFlightRef.current.set(viewKey, token);
        void (async () => {
          try {
            const books = downloadedBooksRef.current;
            const existing =
              findBookByLaunchUri(payload.uri, books) ??
              findImportedBookByUri(books, payload.uri);
            if (existing) {
              onOpenBookRef.current(existing);
              return;
            }
            const dir = storageDirectoryRef.current;
            if (!dir?.uri) {
              if (!mountedRef.current) return;
              // Don't remember the attempt — user may pick a folder and re-launch the same URI.
              snackbarRef.current.show(t('androidLaunch.chooseAStorageFolderIn'));
              onTabChangeRef.current('profile');
              return;
            }
            try {
              const imported = await importExternalBookFromUri(dir, payload.uri);
              recentlyImportedRef.current.set(payload.uri, { book: imported, at: Date.now() });
              // Deliver through the latest refs even if the listener was rebound mid-import.
              if (mountedRef.current) {
                onRegisterImportedBookRef.current(imported);
                onOpenBookRef.current(imported);
              }
            } catch {
              // A rebound listener dedupes its repeated VIEW on this entry, so report the one
              // failure; callbacks after unmount must stay silent.
              if (!mountedRef.current) return;
              snackbarRef.current.show(t('androidLaunch.couldNotImportTheFile'));
              onTabChangeRef.current('library');
            }
          } finally {
            if (viewInFlightRef.current.get(viewKey) === token) viewInFlightRef.current.delete(viewKey);
          }
        })();
      }
    },
    [],
  );

  React.useEffect(() => {
    if (!isNativeApp() || !ready) return;

    let cancelled = false;
    const listenerPromise = (async () => {
      try {
        const pending = await LaunchIntent.consumePending();
        if (!cancelled && isLaunchPayload(pending)) dispatch(pending);

        return await LaunchIntent.addListener('launchIntent', (payload) => {
          if (isLaunchPayload(payload)) dispatch(payload);
        });
      } catch (err: unknown) {
        console.warn('LaunchIntent unavailable:', err);
        return null;
      }
    })();

    const resume = CapApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) return;
      void LaunchIntent.consumePending()
        .then((pending) => {
        if (!cancelled && isLaunchPayload(pending)) dispatch(pending);
        })
        .catch(() => {});
    });

    return () => {
      cancelled = true;
      // Keep in-flight VIEW entries so a rebound listener dedupes on them instead of starting
      // a duplicate import; the original import still delivers through the latest refs.
      void listenerPromise.then((handle) => handle?.remove()).catch(() => {});
      void resume.then((h) => h.remove()).catch(() => {});
    };
  }, [dispatch, ready]);
}
