import type { Book, ServerConfig } from '../types';
import { assertDownloadedBookReadable, buildChaptersJson, enrichBookForDownload, fetchBookBinary } from './bookDownload';
import { isAuthError, normalizeBaseUrl } from './inpxClient';
import type { StorageDirectory } from './storageDirectory';
import {
  checkStorageAccess,
  isStoragePermissionError,
  STORAGE_PERMISSION_REVOKED_MSG,
} from './storageDirectory';
import { get, set } from 'idb-keyval';
import { notifyDownloadProgress, notifyDownloadStart, notifyDownloadStop } from './downloadNotification';
import { assertEnoughStorage } from './storageSpace';
import { isNativeApp } from './platform';
import {
  assertDownloadedBookReadableNative,
  downloadBookToStorageNative,
  type NativeBookDownloadResult,
} from './nativeDownload';
import { bookStorageRelativePath, removeBookFromDirectory } from './bookStorage';
import { downloadFormatFallback, resolveBookDownloadFormat } from './downloadFormatPreference';
import { t } from '../i18n';

export type DownloadStatus = 'queued' | 'downloading' | 'saving' | 'saved' | 'error' | 'cancelled';

export interface DownloadJob {
  id: string;
  book: Book;
  status: DownloadStatus;
  /** Background prefetch: skips UI snackbars and system notification shade unless upgraded by an explicit download. */
  silent?: boolean;
  progress: number;
  bytesLoaded: number;
  bytesTotal: number;
  speedBps: number;
  error: string | null;
  addedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

const QUEUE_STORAGE_KEY = 'inpx_download_queue_v1';

/**
 * Identity of the library a queued job belongs to. The active URL legitimately changes between
 * home Wi-Fi / Tailscale / external address of the SAME server, and a device token may rotate;
 * neither must drop the queue. The configured local / alternate addresses are stable, and the
 * username separates accounts on one server.
 */
export function downloadQueueServerKey(
  config: Pick<ServerConfig, 'url' | 'username' | 'localUrl' | 'alternateUrls'>,
): string {
  const urls = [config.localUrl, ...(config.alternateUrls || [])]
    .map((url) => normalizeBaseUrl(url || ''))
    .filter(Boolean);
  const stable = urls.length
    ? [...new Set(urls)].sort().join(',')
    : normalizeBaseUrl(config.url);
  return `${String(config.username || '').trim().toLowerCase()}\0${stable}`;
}

interface PersistedDownloadQueue {
  serverKey: string;
  jobs: DownloadJob[];
}

/** Read a persisted queue, rejecting a legacy identity-less array or another library's jobs. */
export function readPersistedDownloadQueue(
  value: unknown,
  currentKey = '',
): PersistedDownloadQueue | null {
  if (Array.isArray(value) || !value || typeof value !== 'object') return null;
  const record = value as Partial<PersistedDownloadQueue>;
  const serverKey = String(record.serverKey || '');
  if (!serverKey || !Array.isArray(record.jobs)) return null;
  if (currentKey && serverKey !== currentKey) return null;
  return { serverKey, jobs: record.jobs };
}

/** Max simultaneous book downloads (network + disk). */
export const MAX_CONCURRENT_DOWNLOADS = 2;

/** Shown when downloads pause because server/auth became unavailable. */
export const DOWNLOAD_OFFLINE_MSG = t('downloadQueue.noConnectionToTheServer');

/** Abort when no bytes arrive for this long (stalled connection). */
const DOWNLOAD_STALL_MS = 90_000;

type Listener = () => void;

/** Keep finished jobs visible in the queue UI briefly (history). */
const FINISHED_HISTORY_MS = 60_000;

class DownloadQueueManager {
  private jobs: DownloadJob[] = [];
  private listeners = new Set<Listener>();
  /** Told about byte progress too (a few times a second); `listeners` only hear about status changes. */
  private progressListeners = new Set<Listener>();
  private activeCount = 0;
  private cancelledIds = new Set<string>();
  private abortControllers = new Map<string, AbortController>();
  /** Jobs whose fetch was aborted by pauseDownloadsForOffline, until their catch/finally runs. */
  private offlineAbortedIds = new Set<string>();
  /** Re-download requested while an abort is still unwinding. */
  private pendingEnqueue = new Map<string, { book: Book; silent?: boolean }>();
  private serverConfig: ServerConfig | null = null;
  private storageDirectory: StorageDirectory | null = null;
  private onComplete:
    | ((
        book: Book,
        content: string,
        buffer: ArrayBuffer | undefined,
        native?: NativeBookDownloadResult,
      ) => Promise<Book | void>)
    | null = null;
  /** `formatFallback`: the account's «Формат скачивания» the server did not offer — the original file was saved. */
  private onSaved: ((book: Book, info?: { formatFallback?: string | null }) => void) | null = null;
  private onError: ((book: Book, error: string) => void) | null = null;
  private canDownload = false;
  /** Hydrate once — remounting Home/widget must not reset in-flight jobs to queued. */
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private finishedCleanupTimers = new Map<string, number>();
  private lastProgressNotifyAt = 0;
  private lastPersistAt = 0;
  /** True между pauseDownloadsForOffline и resume — abort'ы из-за потери сети. */
  private offlinePaused = false;
  /** url + user + token. Смена библиотеки не должна докачивать чужие id. */
  private serverKey = '';
  /** Identity of the jobs currently in memory / loaded from IndexedDB. */
  private jobsServerKey = '';

  async hydrate(): Promise<void> {
    if (this.hydrated) return;
    if (this.hydratePromise) return this.hydratePromise;
    this.hydratePromise = this.doHydrate().finally(() => {
      this.hydrated = true;
      this.hydratePromise = null;
    });
    return this.hydratePromise;
  }

  private async doHydrate(): Promise<void> {
    // Live downloads already own memory state — never clobber them from IDB.
    if (this.abortControllers.size > 0 || this.activeCount > 0) {
      this.notify();
      this.pumpQueue();
      return;
    }
    try {
      const saved = await get(QUEUE_STORAGE_KEY) as unknown;
      const persisted = readPersistedDownloadQueue(saved, this.serverKey);
      const savedJobs = persisted?.jobs ?? [];
      /* Old arrays have no server identity; running them under whatever account is active now
         could download another library's ids. Compare before touching the jobs. */
      if (persisted && savedJobs.length) {
        // Race: a download may have started while IDB was loading.
        if (this.abortControllers.size > 0 || this.activeCount > 0) {
          this.notify();
          this.pumpQueue();
          return;
        }
        this.jobsServerKey = persisted.serverKey;
        const incoming = savedJobs
          .map((j) =>
            j.status === 'downloading' || j.status === 'saving'
              ? { ...j, status: 'queued' as const, progress: 0, startedAt: null }
              : j,
          )
          .filter((j) => {
            if (j.silent) return false;
            if (j.status === 'cancelled') return false;
            if (
              (j.status === 'saved' || j.status === 'error')
              && j.finishedAt
              && Date.now() - j.finishedAt > FINISHED_HISTORY_MS
            ) {
              return false;
            }
            return true;
          });
        // Merge, не overwrite: enqueue мог успеть добавить задачу, пока читался IDB.
        const existingIds = new Set(this.jobs.map((j) => j.id));
        this.jobs = [...this.jobs, ...incoming.filter((j) => !existingIds.has(j.id))];
        for (const j of this.jobs) {
          if (j.status === 'saved' || j.status === 'error') {
            this.scheduleFinishedRemoval(j.id);
          }
        }
      }
    } catch {
      /* ignore */
    }
    this.notify();
    this.pumpQueue();
  }

  private persist(): void {
    this.lastPersistAt = Date.now();
    this.persistNow();
    this.notify();
  }

  /**
   * Прогресс приходит на каждый чанк — IDB-запись не чаще ~3/сек. Only progress listeners are
   * told: a status change re-renders the lists, a percent only the tile that shows it.
   */
  private persistThrottled(): void {
    if (Date.now() - this.lastPersistAt < 300) return;
    this.lastPersistAt = Date.now();
    this.persistNow();
    this.progressListeners.forEach((fn) => fn());
  }

  private persistNow(): void {
    const tag = this.jobsServerKey || this.serverKey;
    const jobs = this.jobs.filter(job => !job.silent);
    void set(QUEUE_STORAGE_KEY, { serverKey: tag, jobs } satisfies PersistedDownloadQueue).catch(() => {});
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Byte progress of running downloads (and nothing else). */
  subscribeProgress(fn: Listener): () => void {
    this.progressListeners.add(fn);
    return () => this.progressListeners.delete(fn);
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn());
  }

  configure(opts: {
    serverConfig: ServerConfig;
    storageDirectory: StorageDirectory | null;
    canDownload: boolean;
    onComplete: (
      book: Book,
      content: string,
      buffer: ArrayBuffer | undefined,
      native?: NativeBookDownloadResult,
    ) => Promise<Book | void>;
    onSaved?: (book: Book, info?: { formatFallback?: string | null }) => void;
    onError?: (book: Book, error: string) => void;
  }): void {
    const prevCanDownload = this.canDownload;
    const nextKey = downloadQueueServerKey(opts.serverConfig);
    const serverChanged = this.jobsServerKey !== '' && this.jobsServerKey !== nextKey;
    this.serverKey = nextKey;
    if (!this.jobsServerKey) this.jobsServerKey = nextKey;
    this.serverConfig = opts.serverConfig;
    this.storageDirectory = opts.storageDirectory;
    this.canDownload = opts.canDownload;
    this.onComplete = opts.onComplete;
    this.onSaved = opts.onSaved ?? null;
    this.onError = opts.onError ?? null;
    if (serverChanged) this.dropPendingForServerChange();
    if (prevCanDownload && !opts.canDownload) {
      this.pauseDownloadsForOffline();
    } else if (!prevCanDownload && opts.canDownload && opts.storageDirectory?.uri) {
      this.resumeDownloadsAfterReconnect();
      this.pumpQueue();
    } else if (opts.canDownload && opts.storageDirectory?.uri) {
      this.pumpQueue();
    }
  }

  cancelPrefetches(): string[] {
    const ids = new Set<string>();
    for (const [id, pending] of this.pendingEnqueue) {
      if (!pending.silent) continue;
      this.pendingEnqueue.delete(id);
      ids.add(id);
    }
    for (const job of this.jobs) {
      if (!job.silent || (job.status !== 'queued' && job.status !== 'downloading')) continue;
      ids.add(job.id);
      this.cancel(job.id);
    }
    return [...ids];
  }

  private pauseDownloadsForOffline(): void {
    this.offlinePaused = true;
    this.cancelPrefetches();
    for (const [bookId, controller] of this.abortControllers) {
      this.offlineAbortedIds.add(bookId);
      controller.abort();
    }
    for (const job of this.jobs) {
      if (job.status === 'queued') {
        job.status = 'error';
        job.error = DOWNLOAD_OFFLINE_MSG;
        job.finishedAt = Date.now();
      }
    }
    this.persist();
  }

  /** Очередь хранит id книг конкретной библиотеки. После смены сервера их нельзя качать заново. */
  private dropPendingForServerChange(): void {
    for (const controller of this.abortControllers.values()) controller.abort();
    this.pendingEnqueue.clear();
    for (const timer of this.finishedCleanupTimers.values()) window.clearTimeout(timer);
    this.finishedCleanupTimers.clear();
    this.offlinePaused = false;
    this.jobs = this.jobs.filter((job) => job.status === 'saved');
    this.jobsServerKey = this.serverKey;
    this.persist();
  }

  private resumeDownloadsAfterReconnect(): void {
    this.offlinePaused = false;
    for (const job of this.jobs) {
      if (job.status === 'error' && job.error === DOWNLOAD_OFFLINE_MSG) {
        job.status = 'queued';
        job.error = null;
        job.progress = 0;
        job.finishedAt = null;
      }
    }
    this.persist();
  }

  getJobs(): DownloadJob[] {
    return [...this.jobs];
  }

  getJob(bookId: string): DownloadJob | undefined {
    return this.jobs.find((j) => j.id === bookId);
  }

  isActive(bookId: string): boolean {
    const j = this.getJob(bookId);
    return j?.status === 'downloading' || j?.status === 'saving' || j?.status === 'queued';
  }

  /** True if cancel/remove requested for this book (including mid-save). */
  isAborted(bookId: string): boolean {
    return this.cancelledIds.has(bookId) || Boolean(this.abortControllers.get(bookId)?.signal.aborted);
  }

  enqueue(book: Book, opts?: { silent?: boolean }): void {
    const silent = Boolean(opts?.silent);
    const activeJob = this.jobs.find(
      (j) => j.id === book.id && (j.status === 'queued' || j.status === 'downloading' || j.status === 'saving'),
    );
    if (activeJob) {
      if (activeJob.silent && !silent) {
        activeJob.silent = false;
        if (activeJob.status !== 'queued' && !this.hasOtherVisibleTransfer(activeJob)) {
          void notifyDownloadStart(activeJob.book.title);
        }
        this.persist();
      }
      return;
    }
    if (this.abortControllers.has(book.id)) {
      const prev = this.pendingEnqueue.get(book.id);
      this.pendingEnqueue.set(book.id, { book, silent: prev ? Boolean(prev.silent && silent) : silent });
      return;
    }
    // Drop finished markers so re-download works after file was removed externally
    // or local meta was cleared. Active jobs already returned above.
    const finishedTimer = this.finishedCleanupTimers.get(book.id);
    if (finishedTimer != null) {
      window.clearTimeout(finishedTimer);
      this.finishedCleanupTimers.delete(book.id);
    }
    this.jobs = this.jobs.filter(
      (j) => j.id !== book.id || (j.status !== 'saved' && j.status !== 'error' && j.status !== 'cancelled'),
    );
    this.cancelledIds.delete(book.id);
    this.pendingEnqueue.delete(book.id);
    const existing = this.jobs.find((j) => j.id === book.id);
    if (existing) {
      existing.status = 'queued';
      existing.silent = silent;
      existing.error = null;
      existing.progress = 0;
      existing.book = book;
    } else {
      this.jobs.push({
        id: book.id,
        book,
        status: 'queued',
        silent,
        progress: 0,
        bytesLoaded: 0,
        bytesTotal: 0,
        speedBps: 0,
        error: null,
        addedAt: Date.now(),
        startedAt: null,
        finishedAt: null,
      });
    }
    this.persist();
    this.pumpQueue();
  }

  cancel(bookId: string): void {
    const job = this.jobs.find((j) => j.id === bookId);
    const wasQueuedOnly = job?.status === 'queued';
    this.cancelledIds.add(bookId);
    this.abortControllers.get(bookId)?.abort();
    if (job && (job.status === 'queued' || job.status === 'downloading')) {
      job.status = 'cancelled';
      job.finishedAt = Date.now();
      // Queued jobs never enter runJob.finally — prune their history entry here.
      if (wasQueuedOnly) this.scheduleFinishedRemoval(bookId);
      this.persist();
    }
    // No in-flight runJob → clear sticky cancel so isAborted/enqueue stay correct.
    if (!this.abortControllers.has(bookId)) this.cancelledIds.delete(bookId);
  }

  retry(bookId: string): void {
    const job = this.jobs.find((j) => j.id === bookId);
    if (!job) return;
    // Don't restart while an aborted fetch is still unwinding — queue for finally.
    if (this.abortControllers.has(bookId)) {
      this.pendingEnqueue.set(bookId, { book: job.book, silent: false });
      return;
    }
    job.status = 'queued';
    job.silent = false;
    job.error = null;
    job.progress = 0;
    this.cancelledIds.delete(bookId);
    this.persist();
    this.pumpQueue();
  }

  remove(bookId: string): void {
    this.cancelledIds.add(bookId);
    this.abortControllers.get(bookId)?.abort();
    this.jobs = this.jobs.filter((j) => j.id !== bookId);
    this.persist();
    // No in-flight runJob → clear sticky cancel immediately.
    if (!this.abortControllers.has(bookId)) this.cancelledIds.delete(bookId);
  }

  clearFinished(): void {
    for (const timer of this.finishedCleanupTimers.values()) {
      window.clearTimeout(timer);
    }
    this.finishedCleanupTimers.clear();
    this.jobs = this.jobs.filter((j) => j.status === 'queued' || j.status === 'downloading' || j.status === 'saving');
    this.persist();
  }

  private pumpQueue(): void {
    if (!this.canDownload || !this.storageDirectory?.uri || !this.serverConfig || !this.onComplete) {
      return;
    }
    while (this.activeCount < MAX_CONCURRENT_DOWNLOADS) {
      const next = this.jobs.find(
        (j) => j.status === 'queued' && !this.abortControllers.has(j.id),
      );
      if (!next) break;
      this.activeCount++;
      void this.runJob(next);
    }
  }

  private scheduleFinishedRemoval(bookId: string): void {
    const prev = this.finishedCleanupTimers.get(bookId);
    if (prev != null) window.clearTimeout(prev);
    const timer = window.setTimeout(() => {
      this.finishedCleanupTimers.delete(bookId);
      const job = this.jobs.find((j) => j.id === bookId);
      if (!job) return;
      // Keep errors until user clears/retries; only prune successful/cancelled history.
      if (job.status === 'saved' || job.status === 'cancelled') {
        this.jobs = this.jobs.filter((j) => j.id !== bookId);
        this.persist();
      }
    }, FINISHED_HISTORY_MS);
    this.finishedCleanupTimers.set(bookId, timer);
  }

  private applyTransferProgress(job: DownloadJob, loaded: number, total: number): void {
    job.bytesLoaded = loaded;
    job.bytesTotal = total || job.book.size || loaded;
    // Leave headroom for saving (95–100); avoid a long sticky 88%.
    job.progress =
      total > 0
        ? Math.min(94, Math.max(5, Math.round((loaded / total) * 94)))
        : Math.min(40, Math.max(job.progress, 5) + 2);
    const elapsed = (Date.now() - (job.startedAt ?? Date.now())) / 1000;
    job.speedBps = elapsed > 0 ? loaded / elapsed : 0;
    const now = Date.now();
    // Persist не чаще ~3/сек (IDB + re-render); OS-уведомление — раз в 400 мс.
    this.persistThrottled();
    if (!job.silent && now - this.lastProgressNotifyAt >= 400) {
      this.lastProgressNotifyAt = now;
      void notifyDownloadProgress(job.book.title, job.progress);
    }
  }

  private hasOtherVisibleTransfer(job: DownloadJob): boolean {
    return this.jobs.some(other => other !== job && !other.silent &&
      (other.status === 'downloading' || other.status === 'saving'));
  }

  private async runJob(next: DownloadJob): Promise<void> {
    const startNotification = !next.silent && !this.hasOtherVisibleTransfer(next);
    // configure() can change the default folder during metadata lookup or transfer.
    // The completion callback and cleanup already belong to this initial directory.
    const storageDirectory = this.storageDirectory!;
    const serverConfig = this.serverConfig;
    const complete = this.onComplete!;
    const controller = new AbortController();
    this.abortControllers.set(next.id, controller);
    next.status = 'downloading';
    next.startedAt = Date.now();
    next.error = null;
    this.persist();
    if (startNotification) void notifyDownloadStart(next.book.title);

    // Нативная загрузка стримит сразу в финальный путь — при сбое/отмене
    // частичный файл нужно удалить, иначе он останется мусором на диске.
    let nativeTargetPath: string | null = null;

    try {
      if (this.cancelledIds.has(next.id) || controller.signal.aborted) throw new Error(t('downloadQueue.cancelled'));

      const access = await checkStorageAccess(storageDirectory);
      if (!access.ok) throw new Error(STORAGE_PERMISSION_REVOKED_MSG);

      await assertEnoughStorage(this.estimateRequiredBytes());

      const meta = await enrichBookForDownload(serverConfig!, next.book);
      if (controller.signal.aborted) throw new Error(t('downloadQueue.cancelled'));
      // «Формат скачивания» of the account: the server converts FB2 → EPUB, the file keeps that extension.
      const fileFormat = resolveBookDownloadFormat(meta);
      const enriched = fileFormat ? { ...meta, ext: fileFormat.ext } : meta;
      const format = fileFormat?.format ?? null;
      const formatFallback = fileFormat ? null : downloadFormatFallback(meta);

      let chaptersJson = '[]';
      let nativeResult: NativeBookDownloadResult | undefined;

      if (isNativeApp()) {
        nativeTargetPath = bookStorageRelativePath(enriched);
        nativeResult = await this.fetchNative(next, controller, storageDirectory, enriched, format);
        await assertDownloadedBookReadableNative(storageDirectory, enriched, nativeResult.relativePath);
      } else {
        const buffer = await this.fetchWithProgress(next, controller, format);
        assertDownloadedBookReadable(enriched, buffer);
        chaptersJson = await buildChaptersJson(enriched, buffer);
        if (
          this.cancelledIds.has(next.id)
          || controller.signal.aborted
          || !this.jobs.some((j) => j.id === next.id)
        ) {
          throw new Error(t('downloadQueue.cancelled'));
        }
        next.status = 'saving';
        next.progress = 95;
        this.persist();

        const savedBook = await complete(enriched, chaptersJson, buffer);
        next.status = 'saved';
        next.progress = 100;
        next.finishedAt = Date.now();
        if (!next.silent) {
          try {
            const openBook =
              savedBook && typeof savedBook === 'object' && 'id' in savedBook
                ? (savedBook as Book)
                : enriched;
            this.onSaved?.(openBook, { formatFallback });
          } catch {
            /* ignore UI callback errors */
          }
        }
        return;
      }

      next.status = 'saving';
      next.progress = 95;
      this.persist();

      if (
        this.cancelledIds.has(next.id)
        || controller.signal.aborted
        || !this.jobs.some((j) => j.id === next.id)
      ) {
        throw new Error(t('downloadQueue.cancelled'));
      }

      const savedBook = await complete(enriched, chaptersJson, undefined, nativeResult);
      // File + library meta already committed — ignore late cancel so UI matches disk.

      next.status = 'saved';
      next.progress = 100;
      next.finishedAt = Date.now();
      if (!next.silent) {
        try {
          // Prefer the persisted record (has localFileName/storageUri) — React state may not
          // have flushed yet when the user taps «Открыть» on the snackbar.
          const openBook =
            savedBook && typeof savedBook === 'object' && 'id' in savedBook
              ? (savedBook as Book)
              : enriched;
          this.onSaved?.(openBook, { formatFallback });
        } catch {
          /* ignore UI callback errors */
        }
      }
    } catch (err) {
      if (nativeTargetPath) {
        // Сбой/отмена нативной загрузки — подчистить частичный файл.
        await removeBookFromDirectory(storageDirectory, nativeTargetPath).catch(() => {});
      }
      const offlineAbort = controller.signal.aborted
        && (this.offlinePaused || this.offlineAbortedIds.has(next.id));
      if (this.cancelledIds.has(next.id)) {
        next.status = 'cancelled';
      } else if (offlineAbort) {
        // Abort пришёл от pauseDownloadsForOffline — та же семантика, что у
        // queued-задач, чтобы resumeDownloadsAfterReconnect подхватил задачу.
        if (!this.offlinePaused && this.canDownload && this.jobs.some((j) => j.id === next.id)) {
          // Reconnect happened before the aborted fetch/plugin call rejected. Resume already ran
          // while this job was still downloading, so requeue it here for the finally's pump.
          next.status = 'queued';
          next.error = null;
          next.progress = 0;
          next.finishedAt = null;
        } else {
          next.status = 'error';
          next.error = DOWNLOAD_OFFLINE_MSG;
        }
      } else if (controller.signal.aborted) {
        next.status = 'error';
        next.error = t('downloadQueue.downloadInterruptedNoDataFrom');
      } else {
        next.status = 'error';
        next.error = isStoragePermissionError(err)
          ? STORAGE_PERMISSION_REVOKED_MSG
          : isAuthError(err)
            ? (err instanceof Error ? err.message : t('downloadQueue.theDeviceSessionHasExpired'))
            : err instanceof Error
              ? err.message
              : t('downloadQueue.downloadError');
        if (!next.silent) {
          try {
            this.onError?.(next.book, next.error);
          } catch {
            /* ignore UI callback errors */
          }
        }
      }
      next.finishedAt = next.status === 'queued' ? null : Date.now();
    } finally {
      if (next.silent && (next.status === 'error' || next.status === 'cancelled')) {
        this.jobs = this.jobs.filter(job => job !== next);
      }
      this.abortControllers.delete(next.id);
      this.offlineAbortedIds.delete(next.id);
      this.cancelledIds.delete(next.id);
      if (next.status === 'saved' || next.status === 'cancelled') {
        this.scheduleFinishedRemoval(next.id);
      }
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.persist();
      const pending = this.pendingEnqueue.get(next.id);
      if (pending) {
        this.pendingEnqueue.delete(next.id);
        this.enqueue(pending.book, { silent: pending.silent });
      }
      const hasPendingVisible = this.jobs.some(
        (j) => !j.silent && (j.status === 'queued' || j.status === 'downloading' || j.status === 'saving'),
      );
      if (!hasPendingVisible) void notifyDownloadStop();
      this.pumpQueue();
    }
  }

  private estimateRequiredBytes(): number {
    return this.jobs
      .filter((j) => j.status === 'queued' || j.status === 'downloading' || j.status === 'saving')
      .reduce((sum, j) => {
        const full = j.book.size ?? 512 * 1024;
        // У активной загрузки часть байт уже на диске — не требуем их повторно.
        // saving: файл уже на диске, место под него занято.
        const remaining = j.status === 'downloading'
          ? Math.max(0, full - j.bytesLoaded)
          : j.status === 'saving'
            ? 0
            : full;
        return sum + remaining;
      }, 0);
  }

  private async fetchWithProgress(
    job: DownloadJob,
    controller: AbortController,
    format: string | null = null,
  ): Promise<ArrayBuffer> {
    const signal = controller.signal;
    const start = Date.now();
    job.bytesLoaded = 0;
    job.bytesTotal = job.book.size ?? 0;
    job.progress = 5;
    this.persist();
    if (!job.silent) void notifyDownloadProgress(job.book.title, job.progress);

    let lastProgressAt = Date.now();
    const stallCheck = window.setInterval(() => {
      if (signal.aborted) return;
      if (Date.now() - lastProgressAt > DOWNLOAD_STALL_MS) {
        controller.abort();
      }
    }, 5000);

    try {
      const buffer = await fetchBookBinary(
        this.serverConfig!,
        job.book,
        (loaded, total) => {
          if (signal.aborted) return;
          lastProgressAt = Date.now();
          this.applyTransferProgress(job, loaded, total);
        },
        { signal, format },
      );
      job.bytesLoaded = buffer.byteLength;
      job.bytesTotal = buffer.byteLength;
      const elapsed = (Date.now() - start) / 1000;
      job.speedBps = elapsed > 0 ? buffer.byteLength / elapsed : 0;
      job.progress = 90;
      this.persist();
      if (!job.silent) void notifyDownloadProgress(job.book.title, job.progress);
      return buffer;
    } finally {
      window.clearInterval(stallCheck);
    }
  }

  private async fetchNative(
    job: DownloadJob,
    controller: AbortController,
    directory: StorageDirectory,
    book: Book = job.book,
    format: string | null = null,
  ): Promise<NativeBookDownloadResult> {
    const signal = controller.signal;
    const start = Date.now();
    job.bytesLoaded = 0;
    job.bytesTotal = job.book.size ?? 0;
    job.progress = 5;
    this.persist();
    if (!job.silent) void notifyDownloadProgress(job.book.title, job.progress);

    let lastProgressAt = Date.now();
    const stallCheck = window.setInterval(() => {
      if (signal.aborted) return;
      if (Date.now() - lastProgressAt > DOWNLOAD_STALL_MS) {
        controller.abort();
      }
    }, 5000);

    try {
      const result = await downloadBookToStorageNative(
        this.serverConfig!,
        book,
        directory,
        job.id,
        (loaded, total) => {
          if (signal.aborted) return;
          lastProgressAt = Date.now();
          this.applyTransferProgress(job, loaded, total);
        },
        signal,
        format,
      );
      job.bytesLoaded = result.byteLength;
      job.bytesTotal = result.byteLength;
      const elapsed = (Date.now() - start) / 1000;
      job.speedBps = elapsed > 0 ? result.byteLength / elapsed : 0;
      job.progress = 90;
      this.persist();
      if (!job.silent) void notifyDownloadProgress(job.book.title, job.progress);
      return result;
    } finally {
      window.clearInterval(stallCheck);
    }
  }
}

export const downloadQueue = new DownloadQueueManager();

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatSpeed(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

export function statusLabel(status: DownloadStatus): string {
  switch (status) {
    case 'queued': return t('common.queued');
    case 'downloading': return t('common.downloading');
    case 'saving': return t('downloadQueue.saving');
    case 'saved': return t('downloadQueue.saved');
    case 'error': return t('common.error');
    case 'cancelled': return t('downloadQueue.cancelled');
    default: return status;
  }
}
