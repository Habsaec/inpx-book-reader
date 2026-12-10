import React from 'react';
import { Book, ServerConfig } from '../types';
import { downloadQueue } from '../lib/downloadQueue';
import { persistBookMetadataToDirectory, persistBookToDirectory, removeBookFromDirectory, verifyBookFileIntegrity } from '../lib/bookStorage';
import type { NativeBookDownloadResult } from '../lib/nativeDownload';
import { verifyNativeDownloadResult } from '../lib/nativeDownload';
import { computeBufferDigest } from '../lib/fileDigest';
import { cacheCoverFromServer } from '../lib/coverCache';
import { isAuthError } from '../lib/inpxClient';
import type { StorageDirectory } from '../lib/storageDirectory';
import { useSnackbar } from '../ui/Snackbar';
import { t } from '../i18n';
import { downloadFormatLabel } from '../lib/downloadFormatPreference';

function looksLikeAuthDownloadError(message: string): boolean {
  return /401|403|устарела|недостаточно прав/i.test(message);
}

export function useDownloadPipeline(opts: {
  serverConfig: ServerConfig;
  storageDirectory: StorageDirectory | null;
  canReadOnline: boolean;
  setDownloadedBooks: React.Dispatch<React.SetStateAction<Book[]>>;
  onAuthExpired?: () => void;
  onOpenSaved?: (book: Book) => void;
}) {
  const { serverConfig, storageDirectory, canReadOnline, setDownloadedBooks, onAuthExpired } = opts;
  const snackbar = useSnackbar();
  const snackbarShowRef = React.useRef(snackbar.show);
  snackbarShowRef.current = snackbar.show;
  const onAuthExpiredRef = React.useRef(onAuthExpired);
  onAuthExpiredRef.current = onAuthExpired;
  const onOpenSavedRef = React.useRef(opts.onOpenSaved);
  onOpenSavedRef.current = opts.onOpenSaved;

  const persistDownload = React.useCallback(
    async (
      book: Book,
      content: string,
      originalBuffer?: ArrayBuffer,
      native?: NativeBookDownloadResult,
    ): Promise<Book> => {
      if (!storageDirectory?.uri) {
        throw new Error(t('downloadPipeline.noFolderIsSetFor'));
      }
      if (downloadQueue.isAborted(book.id)) {
        throw new Error(t('downloadQueue.cancelled'));
      }

      const enriched = book;
      let paths: { localFileName: string; chaptersPath: string };
      let byteLength: number;
      let digest: string;

      if (native) {
        byteLength = native.byteLength;
        digest = native.digestSha256;
        if (downloadQueue.isAborted(enriched.id)) {
          throw new Error(t('downloadQueue.cancelled'));
        }
        paths = await persistBookMetadataToDirectory(storageDirectory, enriched, content);
      } else {
        if (!originalBuffer) {
          throw new Error(t('downloadPipeline.couldNotGetTheBook'));
        }
        digest = await computeBufferDigest(originalBuffer);
        byteLength = originalBuffer.byteLength;
        if (downloadQueue.isAborted(enriched.id)) {
          throw new Error(t('downloadQueue.cancelled'));
        }
        paths = await persistBookToDirectory(storageDirectory, enriched, originalBuffer, content);
      }

      try {
        if (downloadQueue.isAborted(enriched.id)) {
          await removeBookFromDirectory(storageDirectory, paths.localFileName, paths.chaptersPath);
          throw new Error(t('downloadQueue.cancelled'));
        }
        if (native) {
          await verifyNativeDownloadResult(storageDirectory, paths.localFileName, native);
        } else {
          await verifyBookFileIntegrity(storageDirectory, paths.localFileName, byteLength, digest);
        }
      } catch (err) {
        await removeBookFromDirectory(storageDirectory, paths.localFileName, paths.chaptersPath);
        throw err;
      }
      if (downloadQueue.isAborted(enriched.id)) {
        await removeBookFromDirectory(storageDirectory, paths.localFileName, paths.chaptersPath);
        throw new Error(t('downloadQueue.cancelled'));
      }
      const record: Book = {
        ...enriched,
        isFavorite: enriched.isFavorite ?? book.isFavorite ?? false,
        userRating: enriched.userRating ?? book.userRating ?? 0,
        shelves: enriched.shelves ?? book.shelves ?? [],
        storageUri: storageDirectory.uri,
        ...paths,
      };

      setDownloadedBooks((prev) => {
        const exists = prev.find((b) => b.id === enriched.id);
        if (!exists) return [...prev, record];
        return prev.map((b) => (b.id === enriched.id ? { ...b, ...record } : b));
      });

      if (canReadOnline) {
        void cacheCoverFromServer(storageDirectory, serverConfig, enriched.id).catch((e: unknown) => {
          if (isAuthError(e)) onAuthExpiredRef.current?.();
        });
      }

      return record;
    },
    [canReadOnline, serverConfig, setDownloadedBooks, storageDirectory],
  );

  const enqueueDownload = React.useCallback(
    async (book: Book, opts?: { silent?: boolean }) => {
      if (!canReadOnline) {
        throw new Error(t('common.connectToTheServerIn'));
      }
      if (!storageDirectory?.uri) {
        throw new Error(t('downloadPipeline.noFolderIsSetFor'));
      }
      downloadQueue.enqueue(book, opts);
    },
    [canReadOnline, storageDirectory],
  );

  React.useEffect(() => {
    downloadQueue.configure({
      serverConfig,
      storageDirectory,
      canDownload: canReadOnline && Boolean(storageDirectory?.uri),
      onComplete: async (book, content, buffer, native) => persistDownload(book, content, buffer, native),
      onSaved: (book, info) => {
        snackbarShowRef.current(
          info?.formatFallback
            ? t('downloadPipeline.savedOriginalFormatOff', { format: downloadFormatLabel(info.formatFallback) })
            : t('downloadPipeline.savedRead'),
          {
            label: t('common.readAction'),
            onClick: () => onOpenSavedRef.current?.(book),
          },
          'success',
        );
      },
      onError: (book, error) => {
        if (looksLikeAuthDownloadError(error)) {
          onAuthExpiredRef.current?.();
        }
        snackbarShowRef.current(
          `«${book.title || t('common.book')}»: ${error}`,
          undefined,
          'error',
        );
      },
    });
  }, [canReadOnline, persistDownload, serverConfig, storageDirectory]);

  const [queueTick, setQueueTick] = React.useState(0);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return downloadQueue.subscribe(() => {
      if (mountedRef.current) setQueueTick((n) => n + 1);
    });
  }, []);
  React.useEffect(() => () => {
    mountedRef.current = false;
  }, []);

  const downloadingId = React.useMemo(() => {
    void queueTick;
    const job = downloadQueue.getJobs().find((j) => j.status === 'downloading' || j.status === 'saving');
    return job?.id ?? null;
  }, [queueTick]);

  const queuedBookIds = React.useMemo(() => {
    void queueTick;
    // Include downloading/saving so concurrent jobs (MAX=2) are not treated as idle.
    return new Set(
      downloadQueue
        .getJobs()
        .filter((j) => j.status === 'queued' || j.status === 'downloading' || j.status === 'saving')
        .map((j) => j.id),
    );
  }, [queueTick]);

  return { enqueueDownload, downloadingId, queuedBookIds, persistDownload };
}
