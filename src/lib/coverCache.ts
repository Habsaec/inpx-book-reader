import { get as idbGet, set as idbSet, del as idbDel } from 'idb-keyval';
import {
  authHeader,
  coverUrl,
  fetchAuthorPortraitBlob,
  fetchCoverBlob,
  isAuthError,
  normalizeBaseUrl,
} from './inpxClient';
import { encodeBookRef, safeBookIdFileKey } from './bookRef';
import { isNativeApp } from './platform';
import { isEinkDatasetActive } from './einkMode';
import { BookStorage } from './bookStoragePlugin';
import { appCacheDisplayUrl, downloadUrlToAppCacheNative } from './nativeDownload';
import type { ServerConfig } from '../types';
import type { StorageDirectory } from './storageDirectory';

/**
 * Image cache:
 *   memory → app-private files (Android files/image-cache) → IndexedDB (browser) → network
 * SAF/Download is not used for images (unreliable MIME/hidden dirs).
 */

const IDB_COVER = 'inpx_img_cover:';
const IDB_PORTRAIT = 'inpx_img_portrait:';
const IDB_PORTRAIT_MISS = 'inpx_img_portrait_miss';
const IDB_LRU = 'inpx_img_lru';
const APP_COVER_DIR = 'covers';
const APP_PORTRAIT_DIR = 'portraits';

const MAX_MEMORY_ENTRIES = 256;
const MAX_IDB_ENTRIES = 400;
const PORTRAIT_FETCH_CONCURRENCY = 3;
const MAX_PORTRAIT_MISS_ENTRIES = 3000;
const MAX_APP_CACHE_EXISTS_ENTRIES = 400;
const memoryCache = new Map<string, string>();
const pendingBlobRevokes = new Set<string>();
const inflight = new Map<string, Promise<string | null>>();
const coverTombstones = new Set<string>();
const portraitMissCache = new Set<string>();
const appCacheExistsCache = new Map<string, boolean>();
let portraitMissLoaded = false;
let portraitMissLoadPromise: Promise<void> | null = null;
let portraitFetchActive = 0;
const portraitFetchWaiters: Array<() => void> = [];
let idbLruChain: Promise<void> = Promise.resolve();

/** Cover downloads at once: a grid of covers must not open dozens of connections (server 7z queue). */
const COVER_FETCH_CONCURRENCY = 6;
/** A book the server has no cover for is not asked again for this long. */
const COVER_MISS_TTL_MS = 10 * 60_000;
const MAX_COVER_MISS_ENTRIES = 2000;
let coverFetchActive = 0;
const coverFetchWaiters: Array<() => void> = [];
const coverMissUntil = new Map<string, number>();

async function withCoverFetchSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (coverFetchActive >= COVER_FETCH_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      coverFetchWaiters.push(resolve);
    });
  }
  coverFetchActive += 1;
  try {
    return await fn();
  } finally {
    coverFetchActive = Math.max(0, coverFetchActive - 1);
    coverFetchWaiters.shift()?.();
  }
}

function rememberCoverMiss(memKey: string): void {
  coverMissUntil.set(memKey, Date.now() + COVER_MISS_TTL_MS);
  while (coverMissUntil.size > MAX_COVER_MISS_ENTRIES) {
    const first = coverMissUntil.keys().next().value;
    if (first === undefined) break;
    coverMissUntil.delete(first);
  }
}

function isCoverMissFresh(memKey: string): boolean {
  const until = coverMissUntil.get(memKey);
  if (!until) return false;
  if (until > Date.now()) return true;
  coverMissUntil.delete(memKey);
  return false;
}

function touchCacheKey(key: string): void {
  const val = memoryCache.get(key);
  if (val === undefined) return;
  memoryCache.delete(key);
  memoryCache.set(key, val);
}

function evictMemoryIfNeeded(): void {
  while (memoryCache.size > MAX_MEMORY_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest === undefined) break;
    const url = memoryCache.get(oldest);
    memoryCache.delete(oldest);
    if (url) releaseBlobUrl(url);
  }
}

function blobUrlMounted(url: string): boolean {
  if (typeof document === 'undefined') return false;
  for (const img of Array.from(document.images)) {
    if (img.isConnected && img.src === url) return true;
  }
  return false;
}

/** Revoke an evicted/replaced blob URL unless a mounted <img> still displays it. */
function releaseBlobUrl(url: string): void {
  if (!url.startsWith('blob:')) return;
  pendingBlobRevokes.add(url);
  for (const pending of [...pendingBlobRevokes]) {
    if (blobUrlMounted(pending)) continue;
    pendingBlobRevokes.delete(pending);
    try {
      URL.revokeObjectURL(pending);
    } catch {
      /* ignore */
    }
  }
}

function remember(key: string, url: string): string {
  if (coverTombstones.has(key)) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    return '';
  }
  const prev = memoryCache.get(key);
  if (prev && prev !== url) releaseBlobUrl(prev);
  // Delete + set moves key to the end of Map iteration order in O(1).
  memoryCache.delete(key);
  memoryCache.set(key, url);
  evictMemoryIfNeeded();
  return url;
}

function rememberAppCacheExists(appPath: string, ok: boolean): void {
  appCacheExistsCache.set(appPath, ok);
  while (appCacheExistsCache.size > MAX_APP_CACHE_EXISTS_ENTRIES) {
    const first = appCacheExistsCache.keys().next().value;
    if (first === undefined) break;
    appCacheExistsCache.delete(first);
  }
}

/** 'thumb' follows the E-Ink switch (HD thumb, see `coverUrl`); 'thumb-sd' / 'thumb-hd' name one cache explicitly. */
type CoverKeyVariant = 'thumb' | 'full' | 'thumb-sd' | 'thumb-hd';

function coverKeyTag(variant: CoverKeyVariant): string {
  if (variant === 'full') return 'full';
  if (variant === 'thumb-hd') return 'thumbhd';
  if (variant === 'thumb-sd') return 'thumb';
  return isEinkDatasetActive() ? 'thumbhd' : 'thumb';
}

function coverMemKey(bookId: string, variant: CoverKeyVariant): string {
  return `cover:${coverKeyTag(variant)}:${bookId}`;
}

function portraitMemKey(authorName: string): string {
  return `portrait:${authorName}`;
}

function coverIdbKey(bookId: string, variant: CoverKeyVariant): string {
  return `${IDB_COVER}${coverKeyTag(variant)}:${bookId}`;
}

function portraitIdbKey(authorName: string): string {
  return `${IDB_PORTRAIT}${authorName}`;
}

function appCoverPath(bookId: string, variant: CoverKeyVariant): string {
  return `${APP_COVER_DIR}/${safeBookIdFileKey(bookId)}_${coverKeyTag(variant)}.jpg`;
}

function appPortraitPath(authorName: string): string {
  return `${APP_PORTRAIT_DIR}/${safeAuthorPortraitFileKey(authorName)}.jpg`;
}

export function peekCoverMemory(bookId: string, variant: 'thumb' | 'full' = 'thumb'): string | null {
  return memoryCache.get(coverMemKey(bookId, variant)) ?? null;
}

/** Обложка уже лежит в кэше приложения — файл книги снова читать не нужно. */
export async function hasStoredCover(bookId: string): Promise<boolean> {
  if (!bookId) return false;
  if (peekCoverMemory(bookId, 'thumb')) return true;
  const appPath = appCoverPath(bookId, 'thumb');
  if (appCacheExistsCache.get(appPath) === true) return true;
  if (!isNativeApp()) {
    try {
      const raw = await idbGet(coverIdbKey(bookId, 'thumb'));
      return raw instanceof Blob ? raw.size >= 32 : typeof raw === 'string' && raw.length > 32;
    } catch {
      return false;
    }
  }
  try {
    const exists = await BookStorage.appCacheFileExists({ path: appPath });
    const ok = Boolean(exists?.exists);
    rememberAppCacheExists(appPath, ok);
    return ok;
  } catch {
    return false;
  }
}

export function peekPortraitMemory(authorName: string): string | null {
  return memoryCache.get(portraitMemKey(authorName)) ?? null;
}

export function isPortraitMissCached(authorName: string): boolean {
  const name = String(authorName ?? '').trim();
  return name ? portraitMissCache.has(name) : false;
}

async function ensurePortraitMissLoaded(): Promise<void> {
  if (portraitMissLoaded) return;
  if (!portraitMissLoadPromise) {
    portraitMissLoadPromise = (async () => {
      try {
        const raw = (await idbGet(IDB_PORTRAIT_MISS)) as string[] | null;
        if (Array.isArray(raw)) {
          for (const n of raw) {
            const s = String(n ?? '').trim();
            if (s) portraitMissCache.add(s);
          }
        }
      } catch {
        /* best-effort */
      }
      portraitMissLoaded = true;
    })();
  }
  await portraitMissLoadPromise;
}

let portraitMissFlushTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePortraitMissFlush(): void {
  if (portraitMissFlushTimer !== null) return;
  portraitMissFlushTimer = setTimeout(() => {
    portraitMissFlushTimer = null;
    void idbSet(IDB_PORTRAIT_MISS, [...portraitMissCache]).catch(() => {});
  }, 1500);
}

async function rememberPortraitMiss(authorName: string): Promise<void> {
  const name = String(authorName ?? '').trim();
  if (!name) return;
  await ensurePortraitMissLoaded();
  if (portraitMissCache.has(name)) return;
  portraitMissCache.add(name);
  if (portraitMissCache.size > MAX_PORTRAIT_MISS_ENTRIES) {
    const excess = portraitMissCache.size - MAX_PORTRAIT_MISS_ENTRIES;
    let i = 0;
    for (const k of portraitMissCache) {
      if (i++ >= excess) break;
      portraitMissCache.delete(k);
    }
  }
  schedulePortraitMissFlush();
}

function releasePortraitFetchSlot(): void {
  portraitFetchActive = Math.max(0, portraitFetchActive - 1);
  const next = portraitFetchWaiters.shift();
  if (next) next();
}

async function acquirePortraitFetchSlot(): Promise<void> {
  if (portraitFetchActive < PORTRAIT_FETCH_CONCURRENCY) {
    portraitFetchActive++;
    return;
  }
  await new Promise<void>((resolve) => {
    portraitFetchWaiters.push(resolve);
  });
  portraitFetchActive++;
}

async function withPortraitFetchSlot<T>(fn: () => Promise<T>): Promise<T> {
  await acquirePortraitFetchSlot();
  try {
    return await fn();
  } finally {
    releasePortraitFetchSlot();
  }
}

/** Legacy SAF path (tests / old installs). New writes go to app-private `covers/`. */
export function coverRelativePath(bookId: string, variant: 'thumb' | 'full'): string {
  return `.inpx-reader/covers/${safeBookIdFileKey(bookId)}_${variant === 'full' ? 'full' : 'thumb'}.jpg`;
}

export function safeAuthorPortraitFileKey(authorName: string): string {
  const name = String(authorName ?? '').trim();
  if (!name) return 'unknown';
  return `a_${encodeBookRef(name)}`.slice(0, 200);
}

export function portraitRelativePath(authorName: string): string {
  return `.inpx-reader/portraits/${safeAuthorPortraitFileKey(authorName)}.jpg`;
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function blobFromBase64(b64: string): Blob | null {
  try {
    if (!b64 || b64.length < 32) return null;
    const blob = new Blob([base64ToArrayBuffer(b64)], { type: 'image/jpeg' });
    return blob.size >= 32 ? blob : null;
  } catch {
    return null;
  }
}

async function touchIdbLru(entryKey: string): Promise<void> {
  const run = async () => {
    try {
      const raw = (await idbGet(IDB_LRU)) as string[] | null;
      const list = Array.isArray(raw) ? raw.filter((k) => k !== entryKey) : [];
      list.push(entryKey);
      while (list.length > MAX_IDB_ENTRIES) {
        const oldest = list.shift();
        if (oldest) {
          try {
            await idbDel(oldest);
          } catch {
            /* ignore */
          }
        }
      }
      await idbSet(IDB_LRU, list);
    } catch {
      /* LRU best-effort */
    }
  };
  idbLruChain = idbLruChain.catch(() => {}).then(run);
  return idbLruChain;
}

async function forgetIdbLruEntries(entryKeys: string[]): Promise<void> {
  const drop = new Set(entryKeys);
  const run = async () => {
    try {
      const raw = (await idbGet(IDB_LRU)) as string[] | null;
      if (!Array.isArray(raw)) return;
      const next = raw.filter((k) => !drop.has(k));
      if (next.length !== raw.length) await idbSet(IDB_LRU, next);
    } catch {
      /* LRU best-effort */
    }
  };
  idbLruChain = idbLruChain.catch(() => {}).then(run);
  return idbLruChain;
}

async function persistBlob(entryKey: string, appPath: string, blob: Blob): Promise<void> {
  const b64 = bufferToBase64(await blob.arrayBuffer());
  if (isNativeApp()) {
    try {
      await BookStorage.writeAppCacheFile({ path: appPath, data: b64 });
      rememberAppCacheExists(appPath, true);
      return;
    } catch (e) {
      console.warn('[coverCache] app cache write failed', appPath, e);
    }
  }
  try {
    await idbSet(entryKey, b64);
    await touchIdbLru(entryKey);
  } catch (e) {
    console.warn('[coverCache] idb write failed', entryKey, e);
  }
}

async function loadPersistedDisplayUrl(appPath: string): Promise<string | null> {
  if (!isNativeApp()) return null;
  if (appCacheExistsCache.get(appPath) === false) return null;
  try {
    const exists = await BookStorage.appCacheFileExists({ path: appPath });
    const ok = Boolean(exists?.exists);
    rememberAppCacheExists(appPath, ok);
    if (!ok) return null;
    return appCacheDisplayUrl(appPath);
  } catch {
    return null;
  }
}

async function loadPersistedBlob(entryKey: string, appPath: string): Promise<Blob | null> {
  if (isNativeApp()) {
    const fileUrl = await loadPersistedDisplayUrl(appPath);
    if (fileUrl) {
      try {
        const res = await fetch(fileUrl);
        const blob = await res.blob();
        if (blob.size >= 32) return blob;
      } catch (e) {
        console.warn('[coverCache] app cache read failed', appPath, e);
      }
    }
  }
  try {
    const b64 = await idbGet(entryKey);
    if (typeof b64 === 'string') {
      const blob = blobFromBase64(b64);
      if (blob) {
        void touchIdbLru(entryKey);
        // Promote browser-cached blob into app files when available.
        if (isNativeApp()) {
          void BookStorage.writeAppCacheFile({ path: appPath, data: b64 })
            .then(() => rememberAppCacheExists(appPath, true))
            .catch(() => {});
        }
        return blob;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function deletePersisted(entryKey: string, appPath: string): Promise<void> {
  appCacheExistsCache.delete(appPath);
  if (isNativeApp()) {
    try {
      await BookStorage.deleteAppCacheFile({ path: appPath });
    } catch {
      /* ignore */
    }
  }
  try {
    await idbDel(entryKey);
  } catch {
    /* ignore */
  }
  await forgetIdbLruEntries([entryKey]);
}

function urlFromBlob(memKey: string, blob: Blob): string | null {
  const url = remember(memKey, URL.createObjectURL(blob));
  return url || null;
}

function urlFromFile(memKey: string, fileUrl: string): string | null {
  const url = remember(memKey, fileUrl);
  return url || null;
}

/** Fallback thumbnails never occupy the full-size cache entry. */
async function fallbackFullCoverToThumb(
  bookId: string,
  config: ServerConfig | null | undefined,
): Promise<string | null> {
  const memKey = coverMemKey(bookId, 'thumb');
  let thumb = await loadPersistedBlob(coverIdbKey(bookId, 'thumb'), appCoverPath(bookId, 'thumb'));
  if (!thumb && config?.url && config.connectionStatus === 'connected') {
    await resolveCoverUrl({ bookId, variant: 'thumb', config });
    thumb = await loadPersistedBlob(coverIdbKey(bookId, 'thumb'), appCoverPath(bookId, 'thumb'));
  }
  if (thumb) return urlFromBlob(memKey, thumb);
  const cachedThumb = memoryCache.get(coverMemKey(bookId, 'thumb'));
  if (!cachedThumb) return null;
  try {
    const res = await fetch(cachedThumb);
    const blob = await res.blob();
    if (blob.size >= 32) return urlFromBlob(memKey, blob);
  } catch {
    /* ignore */
  }
  return null;
}

export async function readCoverFromDirectory(
  _directory: StorageDirectory,
  bookId: string,
  variant: 'thumb' | 'full',
): Promise<string | null> {
  return resolveCoverUrl({ bookId, variant, config: null });
}

export async function saveCoverToDirectory(
  _directory: StorageDirectory,
  bookId: string,
  blob: Blob,
  variant: 'thumb' | 'full' = 'thumb',
): Promise<string | null> {
  if (blob.size < 32) return null;
  const memKey = coverMemKey(bookId, variant);
  await persistBlob(coverIdbKey(bookId, variant), appCoverPath(bookId, variant), blob);
  return urlFromBlob(memKey, blob);
}

/**
 * Resolve cover blob URL: memory → app files / IDB → network.
 * `directory` kept for API compat; images no longer depend on SAF folder.
 */
export async function resolveCoverUrl(options: {
  bookId: string;
  variant?: 'thumb' | 'full';
  directory?: StorageDirectory | null;
  config?: ServerConfig | null;
}): Promise<string | null> {
  const bookId = String(options.bookId ?? '').trim();
  if (!bookId) return null;
  const variant = options.variant ?? 'thumb';
  const memKey = coverMemKey(bookId, variant);
  const idbKey = coverIdbKey(bookId, variant);
  const appPath = appCoverPath(bookId, variant);
  coverTombstones.delete(memKey);

  const mem = memoryCache.get(memKey);
  if (mem) {
    touchCacheKey(memKey);
    return mem;
  }

  const existing = inflight.get(memKey);
  if (existing) return existing;

  const task = (async () => {
    const cachedUrl = await loadPersistedDisplayUrl(appPath);
    if (cachedUrl) return urlFromFile(memKey, cachedUrl);

    const cached = await loadPersistedBlob(idbKey, appPath);
    if (cached) return urlFromBlob(memKey, cached);

    if (variant === 'full') {
      const thumbUrl = await loadPersistedDisplayUrl(appCoverPath(bookId, 'thumb'));
      if (thumbUrl) {
        const config = options.config;
        const online = Boolean(config?.url && config.connectionStatus === 'connected');
        if (!online) return urlFromFile(coverMemKey(bookId, 'thumb'), thumbUrl);
      }
      const thumb = await loadPersistedBlob(coverIdbKey(bookId, 'thumb'), appCoverPath(bookId, 'thumb'));
      if (thumb) {
        // Show thumb immediately; still try network for full below if online.
        const config = options.config;
        const online = Boolean(config?.url && config.connectionStatus === 'connected');
        if (!online) return urlFromBlob(coverMemKey(bookId, 'thumb'), thumb);
      }
    }

    // Books from the device's own folders (`local:…`, `pending:…`) are unknown to the server:
    // their cover comes only from the file (LocalFolderBrowser), never from /api/books/:id/cover.
    if (bookId.startsWith('local:') || bookId.startsWith('pending:')) {
      if (variant === 'full') {
        const thumb = await loadPersistedBlob(coverIdbKey(bookId, 'thumb'), appCoverPath(bookId, 'thumb'));
        if (thumb) return urlFromBlob(memKey, thumb);
      }
      // Local covers may have been extracted before E-Ink switched to the HD thumb tag.
      if (variant === 'thumb' && coverKeyTag(variant) === 'thumbhd') {
        const sdPath = appCoverPath(bookId, 'thumb-sd');
        const sdUrl = await loadPersistedDisplayUrl(sdPath);
        if (sdUrl) return urlFromFile(memKey, sdUrl);
        const sd = await loadPersistedBlob(coverIdbKey(bookId, 'thumb-sd'), sdPath);
        if (sd) return urlFromBlob(memKey, sd);
      }
      return null;
    }

    const config = options.config;
    const online = Boolean(config?.url && config.connectionStatus === 'connected');
    if (!online) {
      if (variant === 'full') {
        const thumb = await loadPersistedBlob(coverIdbKey(bookId, 'thumb'), appCoverPath(bookId, 'thumb'));
        if (thumb) return urlFromBlob(memKey, thumb);
      }
      return null;
    }

    if (isCoverMissFresh(memKey)) {
      if (variant === 'full') return fallbackFullCoverToThumb(bookId, config);
      return null;
    }

    try {
      if (isNativeApp()) {
        const outcome = await withCoverFetchSlot(() => downloadUrlToAppCacheNative(
          coverUrl(config!, bookId, variant),
          appPath,
          authHeader(config!),
        ));
        if (outcome === 'miss') rememberCoverMiss(memKey);
        if (outcome === 'ok') {
          rememberAppCacheExists(appPath, true);
          const fileUrl = await appCacheDisplayUrl(appPath);
          if (fileUrl) return urlFromFile(memKey, fileUrl);
        }
        if (variant === 'full') return fallbackFullCoverToThumb(bookId, config);
        return null;
      }
      const blob = await withCoverFetchSlot(() => fetchCoverBlob(config!, bookId, variant));
      if (!blob || blob.size < 32) {
        if (variant === 'full') return fallbackFullCoverToThumb(bookId, config);
        return null;
      }
      await persistBlob(idbKey, appPath, blob);
      return urlFromBlob(memKey, blob);
    } catch (e) {
      if (isAuthError(e)) throw e;
      console.warn('[coverCache] fetch cover failed', bookId, e);
      if (variant === 'full') return fallbackFullCoverToThumb(bookId, config);
      return null;
    }
  })().finally(() => {
    inflight.delete(memKey);
  });

  inflight.set(memKey, task);
  return task;
}

export async function cacheCoverFromServer(
  directory: StorageDirectory,
  config: ServerConfig,
  bookId: string,
): Promise<void> {
  if (config.connectionStatus !== 'connected') return;
  try {
    await resolveCoverUrl({ bookId, variant: 'thumb', directory, config });
  } catch (e) {
    if (isAuthError(e)) throw e;
    /* optional cover warm */
  }
}

/** Warm persistent cover cache for on-device / visible books. */
const FILE_COVER_MISS_KEY = 'inpx_file_cover_miss_v1';

function readFileCoverMisses(): Set<string> {
  try {
    const raw = localStorage.getItem(FILE_COVER_MISS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch {
    return new Set();
  }
}

function rememberFileCoverMiss(misses: Set<string>, bookId: string): void {
  misses.add(bookId);
  try {
    localStorage.setItem(FILE_COVER_MISS_KEY, JSON.stringify([...misses].slice(-2000)));
  } catch {
    /* ignore */
  }
}

/**
 * Cover from the book file on the device (FB2 / EPUB embed one). Used when the server gave none:
 * offline, another server, or a book it no longer has. Books without an embedded cover are
 * remembered so their files are not reread on every launch.
 */
async function coverFromLocalFile(
  book: { id: string; localFileName?: string; storageUri?: string },
  directory: StorageDirectory | null | undefined,
  misses: Set<string>,
): Promise<boolean> {
  const treeUri = book.storageUri?.trim() || directory?.uri;
  const path = book.localFileName?.trim();
  if (!isNativeApp() || !treeUri || !path || misses.has(book.id)) return false;
  try {
    const { data } = await BookStorage.extractBookCover({ treeUri, path });
    const blob = data ? blobFromBase64(data) : null;
    if (!blob) {
      rememberFileCoverMiss(misses, book.id);
      return false;
    }
    await saveCoverToDirectory({ uri: treeUri, label: '' }, book.id, blob, 'thumb');
    window.dispatchEvent(new CustomEvent('inpx-local-cover', { detail: book.id }));
    return true;
  } catch {
    // Unreadable right now (folder permission, file moved): try again on the next launch.
    return false;
  }
}

export async function warmCoverCache(options: {
  bookIds: string[];
  /** Books on the device: when the server has no cover, it is taken from the file. */
  localBooks?: Array<{ id: string; localFileName?: string; storageUri?: string }>;
  directory?: StorageDirectory | null;
  config?: ServerConfig | null;
  concurrency?: number;
  shouldContinue?: () => boolean;
}): Promise<void> {
  const ids = [...new Set(options.bookIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 2, 4));
  const localById = new Map((options.localBooks ?? []).map((book) => [book.id, book]));
  const misses = readFileCoverMisses();
  let i = 0;
  async function worker() {
    while (i < ids.length) {
      if (options.shouldContinue && !options.shouldContinue()) return;
      const bookId = ids[i++]!;
      if (peekCoverMemory(bookId, 'thumb')) continue;
      const url = await resolveCoverUrl({
        bookId,
        variant: 'thumb',
        directory: options.directory,
        config: options.config,
      }).catch(() => null);
      if (url) continue;
      const local = localById.get(bookId);
      if (local) await coverFromLocalFile(local, options.directory, misses);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

export async function removeCoverFromDirectory(
  _directory: StorageDirectory,
  bookId: string,
): Promise<void> {
  for (const variant of ['thumb-sd', 'thumb-hd', 'full'] as const) {
    const memKey = coverMemKey(bookId, variant);
    coverTombstones.add(memKey);
    coverMissUntil.delete(memKey);
    const pending = inflight.get(memKey);
    if (pending) await pending.catch(() => null);
    const prev = memoryCache.get(memKey);
    if (prev?.startsWith('blob:')) URL.revokeObjectURL(prev);
    memoryCache.delete(memKey);
    await deletePersisted(coverIdbKey(bookId, variant), appCoverPath(bookId, variant));
  }
}

export async function readPortraitFromDirectory(
  _directory: StorageDirectory,
  authorName: string,
): Promise<string | null> {
  return resolveAuthorPortraitUrl({ authorName, config: null });
}

export async function savePortraitToDirectory(
  _directory: StorageDirectory,
  authorName: string,
  blob: Blob,
): Promise<string | null> {
  const name = String(authorName ?? '').trim();
  if (!name || blob.size < 32) return null;
  const memKey = portraitMemKey(name);
  await persistBlob(portraitIdbKey(name), appPortraitPath(name), blob);
  return urlFromBlob(memKey, blob);
}

export async function resolveAuthorPortraitUrl(options: {
  authorName: string;
  directory?: StorageDirectory | null;
  config?: ServerConfig | null;
  /** When false, skip network (server grouped endpoint). */
  hasPortrait?: boolean;
}): Promise<string | null> {
  const name = String(options.authorName ?? '').trim();
  if (!name) return null;
  if (options.hasPortrait === false) {
    await rememberPortraitMiss(name);
    return null;
  }
  const memKey = portraitMemKey(name);
  const idbKey = portraitIdbKey(name);
  const appPath = appPortraitPath(name);

  const mem = memoryCache.get(memKey);
  if (mem) {
    touchCacheKey(memKey);
    return mem;
  }

  const existing = inflight.get(memKey);
  if (existing) return existing;

  const task = (async () => {
    await ensurePortraitMissLoaded();
    if (portraitMissCache.has(name)) return null;

    const cachedUrl = await loadPersistedDisplayUrl(appPath);
    if (cachedUrl) return urlFromFile(memKey, cachedUrl);

    const cached = await loadPersistedBlob(idbKey, appPath);
    if (cached) return urlFromBlob(memKey, cached);

    const config = options.config;
    if (!config?.url || config.connectionStatus !== 'connected') return null;

    return withPortraitFetchSlot(async () => {
      if (portraitMissCache.has(name)) return null;

      try {
        if (isNativeApp()) {
          const portraitUrl = `${normalizeBaseUrl(config.url)}/api/authors/portrait?name=${encodeURIComponent(name)}`;
          const outcome = await downloadUrlToAppCacheNative(portraitUrl, appPath, authHeader(config));
          if (outcome === 'ok') {
            rememberAppCacheExists(appPath, true);
            const fileUrl = await appCacheDisplayUrl(appPath);
            if (fileUrl) return urlFromFile(memKey, fileUrl);
            return null;
          }
          if (outcome === 'miss') await rememberPortraitMiss(name);
          return null;
        }
        const blob = await fetchAuthorPortraitBlob(config, name);
        if (!blob || blob.size < 32) {
          await rememberPortraitMiss(name);
          return null;
        }
        await persistBlob(idbKey, appPath, blob);
        return urlFromBlob(memKey, blob);
      } catch (e) {
        if (isAuthError(e)) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        if (/\b404\b/.test(msg)) {
          await rememberPortraitMiss(name);
        } else {
          console.warn('[coverCache] fetch portrait failed', name, e);
        }
        return null;
      }
    });
  })().finally(() => {
    inflight.delete(memKey);
  });

  inflight.set(memKey, task);
  return task;
}
