/**
 * INPX REST API клиент для мобильной читалки.
 *
 * 📱 Только Android:
 * - В браузере (dev) — запросы через /api/proxy (server.ts)
 * - В APK (production) — напрямую через CapacitorHttp
 *
 * @see AGENTS.md — архитектура проекта
 */

import { ServerConfig } from '../types';
import { BookStorage } from './bookStoragePlugin';
import { arrayBufferToBase64 } from './bookStorage';
import { isNativeApp } from './platform';
import { isEinkDatasetActive } from './einkMode';
import { appendHideReadParam } from './hideReadPreference';
import { normalizeDownloadFormats } from './downloadFormatPreference';
import { getDebugRequestId } from './debugSessionLog';
import {
  apiBookPath,
  downloadBookPath,
  apiBookmarkPath,
  apiReadPath,
  apiWantPath,
  apiRatingPath,
  apiSendToEreaderPath,
  apiReadingHistoryPath,
  bookIdNeedsSafeUrl,
  encodeBookRef,
  rememberReaderIndex,
  toLocalBookId,
  toServerBookId,
} from './bookRef';
import { t, getLocale, intlLocale } from '../i18n';

/** Per-account switches shared with the web UI (`GET/POST /api/preferences`). */
export interface UserPreferences {
  /** «Скрыть прочитанное»: the server leaves read books out of catalog / novinki / series / author lists. */
  hideRead: boolean;
  downloadFormat: string;
  telegramDigest: boolean;
  /** Additive: home blocks order / hidden (`src/lib/homeLayout.ts`); absent on older servers. */
  homeLayout?: unknown;
  /** Additive: formats the server offers for FB2 books now (admin can switch EPUB off); absent on older servers. */
  availableDownloadFormats?: string[];
}

export interface ReadingTimeSummary {
  totalSeconds: number;
  todaySeconds: number;
  weekSeconds: number;
  currentStreakDays: number;
  longestStreakDays: number;
  activeDays: number;
}

export interface InpxProfile {
  user: { username: string; role: string; email?: string; hideRead?: boolean; downloadFormat?: string; telegramDigest?: boolean; homeLayout?: unknown; availableDownloadFormats?: string[] };
  userStats: {
    sentCount?: number;
    downloadedCount?: number;
    readingCount: number;
    bookmarkCount: number;
    readBooksCount: number;
    favoriteAuthorsCount: number;
    favoriteSeriesCount: number;
    shelvesCount: number;
    readerBookmarksCount: number;
    readerAnnotationsCount: number;
    /** «Хочу прочитать» (additive; older servers omit it). */
    wantCount?: number;
    /** «Мои оценки» (additive). */
    ratedCount?: number;
    /** Smart shelves (additive; older servers omit it). «Полки» = shelvesCount + smartShelvesCount. */
    smartShelvesCount?: number;
    /** Reading time & streak summary (additive; older servers omit it). */
    readingTime?: ReadingTimeSummary;
    createdAt: string | null;
  };
  recentBooks: Array<{
    id: string;
    title: string;
    authors?: string;
    authorsDisplay?: string;
    ext?: string;
    series?: string;
    seriesNo?: string | number;
    lastOpenedAt?: string;
    openCount?: number;
    readProgress?: number;
    libRate?: number;
  }>;
  readerBookmarks: Array<{
    id: number;
    bookId: string;
    bookTitle: string;
    label: string;
    position: string;
    ext?: string;
  }>;
  readerAnnotations: Array<{
    id: number;
    bookId: string;
    bookTitle: string;
    text: string;
    note: string;
    cfi: string;
    color: string;
    ext?: string;
  }>;
}

export interface InpxBookItem {
  readAt?: string;
  editions?: InpxBookItem[];
  editionCount?: number;
  sentToEreader?: boolean;
  id: string;
  title: string;
  authors?: string;
  authorsDisplay?: string;
  authorsList?: string[];
  workTitles?: string[];
  genres?: string;
  genresDisplayList?: string[];
  /** Additive: English genre names (same order as `genresDisplayList`). */
  genresDisplayListEn?: string[];
  series?: string;
  seriesNo?: string | number;
  seriesList?: Array<{ name: string; displayName?: string; seriesNo?: string | number }>;
  ext?: string;
  libRate?: number;
  size?: number;
  annotation?: string;
  date?: string;
  lang?: string;
  readProgress?: number;
  /** Additive: `[{ format, label }]` in lists and `/meta`. */
  downloadFormats?: unknown;
  /** Additive cover tones: dominant color + blurred 8×12 placeholder (data URI). */
  coverColor?: string;
  coverLqip?: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  /** Recommended list may be building on the server. */
  computing?: boolean;
}

export function normalizeBaseUrl(url: string): string {
  let u = String(url || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) {
    const looksLocal = /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u);
    u = `${looksLocal ? 'http' : 'https'}://${u}`;
  }
  try {
    const parsed = new URL(u);
    // userinfo в URL ломает fetch («URL cannot include credentials») и утекает в логи/DNS.
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    u = parsed.toString();
  } catch {
    /* невалидный URL — оставляем как есть, дальше сработает валидация подключения */
  }
  return u.replace(/\/+$/, '').replace(/\/opds\/v2$/i, '');
}

export function authHeader(config: ServerConfig): Record<string, string> {
  // Явный логин/пароль важнее device token: иначе при повторном вводе пароля
  // устаревший Bearer перекрывает Basic и сервер отвечает 401 «неверный пароль».
  const username = config.username?.trim();
  if (username && config.password) {
    const credentials = `${username}:${config.password}`;
    const encoded = new TextEncoder().encode(credentials);
    const token = arrayBufferToBase64(
      encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength),
    );
    return { Authorization: `Basic ${token}` };
  }
  const deviceToken = config.deviceToken?.trim();
  if (deviceToken) {
    return { Authorization: `Bearer ${deviceToken}` };
  }
  return {};
}

/** В браузере — через Node-прокси; в APK — напрямую (CapacitorHttp). */
export async function apiFetch(
  config: ServerConfig,
  targetPath: string,
  init: RequestInit = {}
): Promise<Response> {
  const base = normalizeBaseUrl(config.url);
  const fullUrl = `${base}${targetPath.startsWith('/') ? targetPath : `/${targetPath}`}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    // Server messages, genre names etc. in the app's interface language (not only the phone's).
    'Accept-Language': getLocale(),
    'X-Request-ID': getDebugRequestId(),
    ...(targetPath === '/api/profile' || targetPath === '/api/reading-stats/time'
      ? { 'X-UTC-Offset-Minutes': String(-new Date().getTimezoneOffset()) } : {}),
    ...authHeader(config),
    ...(init.headers as Record<string, string> | undefined),
  };

  if (isNativeApp()) {
    return fetch(fullUrl, { ...init, headers });
  }

  return fetch(`/api/proxy?url=${encodeURIComponent(fullUrl)}`, {
    ...init,
    headers,
  });
}

export interface ConnectionTestResult {
  ok: boolean;
  error?: string;
  authExpired?: boolean;
  /** Wrong login/password: automatic reconnects must stop until the user edits credentials. */
  authFailed?: boolean;
}

/** Сеть недоступна или сервер не отвечает (не путать с 401/404). */
export function isUnreachableServerError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /failed to fetch|network error|networkrequestfailed|unable to resolve|could not resolve|unknown host|timeout|econnrefused|enetunreach|socket|abort|ssl|certificate|handshake/i.test(
    msg,
  );
}

export interface ServerBranding {
  siteName: string;
  logoPath: string;
  rawUi?: Record<string, unknown>;
}

const BRANDING_FALLBACK_NAME = t('common.library');
const DEFAULT_LOGO_PATH = '/logo.png';
const CONNECTION_TIMEOUT_MS = 8_000;
/** Default timeout for catalog/sync/profile JSON API calls. */
const API_TIMEOUT_MS = 20_000;

/** Макс. пауза между чанками тела при скачивании книги. */
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;

export { CONNECTION_TIMEOUT_MS, API_TIMEOUT_MS };

/** HTTP error with status — used for 401 recovery and UI messaging. */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number, readonly retryAfterMs = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** Same wording as the server's `errors.serverBusy` (503 SERVICE_UNAVAILABLE + Retry-After). */
export const SERVER_BUSY_MESSAGE = t('inpxClient.theServerIsBusyPreparing');
/** The server answers `Retry-After: 15` when its download / 7z queue is full. */
const SERVER_BUSY_RETRY_MS = 15_000;
const SERVER_BUSY_ATTEMPTS = 4;

export function isServerBusyError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 503;
}

/**
 * Book downloads: a 503 from INPX Library Server means its download queue is full for a moment
 * (e.g. «Скачать серию»), not that the book is unavailable. Wait and retry a few times, then
 * fail with the server's own message instead of «HTTP 503».
 */
export async function withServerBusyRetry<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (err) {
      if (!isServerBusyError(err)) throw err;
      if (attempt >= SERVER_BUSY_ATTEMPTS) throw new ApiError(SERVER_BUSY_MESSAGE, 503);
      // A little jitter so a queued series does not come back as one wave.
      const wait = SERVER_BUSY_RETRY_MS + Math.round(Math.random() * 3000);
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, wait);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
}

export function isAuthError(err: unknown): boolean {
  if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return true;
  // Native download / Capacitor bridge often surfaces plain "HTTP 401" strings.
  const msg = err instanceof Error ? err.message : String(err);
  return /\bHTTP\s+40[13]\b/i.test(msg);
}

async function withTimeoutSignal<T>(
  timeoutMs: number,
  callerSignal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  callerSignal?.addEventListener('abort', onCallerAbort);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // CapacitorHttp ignores AbortSignal, so a dead LAN host never rejects fetch.
  // Race a real timer or auto URL switch waits forever on the first candidate.
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(t('inpxClient.timeoutTheServerDidNot', { n: Math.round(timeoutMs / 1000) })));
    }, timeoutMs);
  });
  const task = work(controller.signal);
  task.catch(() => {});
  try {
    return await Promise.race([task, timeout]);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

async function apiFetchWithTimeout(
  config: ServerConfig,
  targetPath: string,
  init: RequestInit = {},
  timeoutMs = CONNECTION_TIMEOUT_MS,
): Promise<Response> {
  return withTimeoutSignal(timeoutMs, init.signal ?? undefined, (signal) =>
    apiFetch(config, targetPath, { ...init, signal }),
  );
}

export async function fetchServerBranding(config: ServerConfig): Promise<ServerBranding> {
  const data = await apiJson<Record<string, unknown>>(config, '/api/settings/ui');

  return {
    siteName: String(data.siteName ?? '').trim() || BRANDING_FALLBACK_NAME,
    logoPath: String(data.logoUrl ?? '') || DEFAULT_LOGO_PATH,
    rawUi: data,
  };
}

export async function fetchServerLogoBlob(config: ServerConfig, logoPath: string): Promise<Blob | null> {
  try {
    return await withTimeoutSignal(API_TIMEOUT_MS, undefined, async (signal) => {
      const res = await apiFetch(config, logoPath, {
        headers: { Accept: 'image/*' },
        signal,
      });
      if (!res.ok) return null;
      return await res.blob();
    });
  } catch {
    return null;
  }
}

export async function testConnection(config: ServerConfig): Promise<ConnectionTestResult> {
  const base = normalizeBaseUrl(config.url);
  if (!base) {
    return { ok: false, error: t('inpxClient.noServerAddress') };
  }

  if (isNativeApp() && /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(config.url.trim())) {
    return {
      ok: false,
      error: t('inpxClient.localhostDoesNotWorkOn'),
    };
  }

  if (!config.username?.trim() && !config.deviceToken?.trim()) {
    return { ok: false, error: t('inpxClient.enterTheLoginAndPassword') };
  }

  if (!config.deviceToken?.trim() && !config.password) {
    return { ok: false, error: t('inpxClient.enterTheLoginAndPassword') };
  }

  let healthAnswered = false;
  try {
    // INPX Library Server: GET /health (не /api/health!)
    const healthRes = await apiFetchWithTimeout(config, '/health');
    healthAnswered = true;
    if (!healthRes.ok) {
      return {
        ok: false,
        error: t('inpxClient.theServerDoesNotAnswer', { status: healthRes.status, base }),
      };
    }

    // Password verification precedes device token issuance. Count only the latter as a login.
    const profileRes = await apiFetchWithTimeout(config, '/api/profile', {
      headers: { 'X-INPX-Connection-Test': '1' },
    });
    if (profileRes.status === 401) {
      if (config.deviceToken?.trim() && !config.password) {
        return {
          ok: false,
          authExpired: true,
          error: t('common.theDeviceSessionHasExpired'),
        };
      }
      return { ok: false, authFailed: true, error: t('inpxClient.wrongLoginOrPassword') };
    }
    if (!profileRes.ok) {
      const hint = profileRes.status === 404
        ? t('inpxClient.updateInpxLibraryServerThe')
        : '';
      return { ok: false, error: t('inpxClient.authorizationErrorHttp', { status: profileRes.status, hint }) };
    }

    return { ok: true };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    // The server answered /health but stalled on the next call (busy indexing, heavy SQLite):
    // it is reachable, so «Нет связи» would send the user chasing the network.
    if (healthAnswered && /timeout|abort/i.test(msg)) {
      return {
        ok: false,
        error: t('inpxClient.theServerAnswersTooSlowly', { base }),
      };
    }
    if (isUnreachableServerError(e)) {
      return {
        ok: false,
        error: t('inpxClient.noConnectionToCheckThat', { base }),
      };
    }
    return { ok: false, error: msg || t('common.couldNotConnect') };
  }
}

/** Long enough for a sleeping PC or a cold Wi-Fi path. A browser waits much longer than 3.5s. */
const HEALTH_PROBE_TIMEOUT_MS = CONNECTION_TIMEOUT_MS;

/** Cheap reachability check for auto URL switching. Does not require login. */
export async function probeServerHealth(
  config: ServerConfig,
  timeoutMs = HEALTH_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const base = normalizeBaseUrl(config.url);
  if (!base) return false;
  try {
    const healthRes = await apiFetchWithTimeout(config, '/health', { cache: 'no-store' }, timeoutMs);
    return healthRes.ok;
  } catch {
    return false;
  }
}

function statusFallbackMessage(status: number): string {
  if (status === 401) return t('common.theDeviceSessionHasExpired');
  if (status === 403) return t('inpxClient.notEnoughRightsForThis');
  if (status === 404) return t('inpxClient.notFoundOnTheServer');
  if (status === 429) return t('inpxClient.tooManyRequestsWaitA');
  if (status >= 500) return t('inpxClient.serverErrorHttpTryAgain', { status });
  return `HTTP ${status}`;
}

function messageFromErrorBody(text: string, status: number): string {
  const raw = String(text || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown };
      const fromJson = parsed.error ?? parsed.message;
      if (fromJson != null && String(fromJson).trim()) return String(fromJson).trim();
    } catch {
      /* plain text body */
    }
    // Avoid dumping HTML error pages into snackbars.
    if (raw.startsWith('<') || /<!DOCTYPE/i.test(raw)) {
      return statusFallbackMessage(status);
    }
    if (!raw.startsWith('{')) {
      return raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
    }
  }
  return statusFallbackMessage(status);
}

function retryAfterMs(response: Response): number {
  if (response.status !== 503) return 0;
  const header = response.headers.get('Retry-After')?.trim() || '';
  if (/^\d+$/.test(header)) {
    const delay = Number(header) * 1000;
    if (Number.isSafeInteger(delay)) return delay;
  }
  const retryAt = Date.parse(header);
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : SERVER_BUSY_RETRY_MS;
}

async function apiJson<T>(config: ServerConfig, path: string, init: RequestInit = {}, timeout = API_TIMEOUT_MS): Promise<T> {
  return withTimeoutSignal(timeout, init.signal ?? undefined, async (signal) => {
    const res = await apiFetch(config, path, { ...init, signal });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ApiError(messageFromErrorBody(text, res.status), res.status, retryAfterMs(res));
    }
    if (res.status === 204) return undefined as T;
    try {
      return (await res.json()) as T;
    } catch {
      throw new ApiError(t('inpxClient.theServerReturnedAnInvalid'), res.status);
    }
  });
}

async function apiPostJson<T>(config: ServerConfig, path: string, body?: unknown): Promise<T> {
  return apiJson(config, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : '{}',
  });
}

async function apiPutJson<T>(config: ServerConfig, path: string, body: unknown): Promise<T> {
  return apiJson(config, path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function apiDelete(config: ServerConfig, path: string): Promise<void> {
  await apiJson(config, path, { method: 'DELETE' });
}

/** DELETE is idempotent: a retried offline operation meeting an already absent row is a success. */
async function apiDeleteIfPresent(config: ServerConfig, path: string): Promise<void> {
  try {
    await apiDelete(config, path);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return;
    throw e;
  }
}

/**
 * Server lists carry the server's book id; a book stored on the device under an older id
 * (serverBookAliases.ts) must come back under the local one, or the Home hero / «Недавно
 * читали» see two books and the server copy offers «Скачать» instead of the local file.
 */
function localizeBookIds<T extends object, K extends keyof T>(items: T[] | undefined, key: K): T[] {
  if (!Array.isArray(items)) return items as unknown as T[];
  return items.map((item) => {
    const id = item?.[key];
    if (typeof id !== 'string') return item;
    const local = toLocalBookId(id);
    return local === id ? item : { ...item, [key]: local };
  });
}

function localizePaginated<T extends object, K extends keyof T>(page: Paginated<T>, key: K): Paginated<T> {
  return page && Array.isArray(page.items) ? { ...page, items: localizeBookIds(page.items, key) } : page;
}

export async function fetchProfile(config: ServerConfig): Promise<InpxProfile> {
  const profile = await apiJson<InpxProfile>(config, '/api/profile');
  if (!profile || typeof profile !== 'object') return profile;
  return {
    ...profile,
    recentBooks: localizeBookIds(profile.recentBooks, 'id'),
    readerBookmarks: localizeBookIds(profile.readerBookmarks, 'bookId'),
    readerAnnotations: localizeBookIds(profile.readerAnnotations, 'bookId'),
  };
}

/** Email аккаунта (`users.email`); не путать с e-reader email для отправки книг. */
export async function fetchAccountEmail(config: ServerConfig): Promise<string> {
  const data = await apiJson<{ email?: string }>(config, '/api/account-email');
  return data.email ?? '';
}

/** Пустая строка очищает адрес; сервер отвечает 400 (PROFILE_INVALID_EMAIL) или 409 (PROFILE_EMAIL_TAKEN). */
export async function saveAccountEmail(config: ServerConfig, email: string): Promise<string> {
  const data = await apiPostJson<{ ok: boolean; email?: string }>(config, '/api/account-email', { email });
  return data.email ?? '';
}

export interface FavoriteAuthorItem {
  name: string;
  displayName?: string;
  bookCount?: number;
  coverBookId?: string | null;
}

export interface FavoriteSeriesItem {
  name: string;
  displayName?: string;
  bookCount?: number;
  previewBookIds?: string[];
}

function normalizePreviewBookIds(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split('|').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export async function fetchFavorites(config: ServerConfig): Promise<{
  authors: FavoriteAuthorItem[];
  series: FavoriteSeriesItem[];
  /** «Не рекомендовать» author names (server `authors.name`); null = older server without the feature. */
  notRecommendedAuthors: string[] | null;
}> {
  const data = await apiJson<{
    authors?: FavoriteAuthorItem[];
    series?: FavoriteSeriesItem[];
    notRecommendedAuthors?: Array<{ name?: string }>;
  }>(config, '/api/favorites');
  return {
    notRecommendedAuthors: Array.isArray(data.notRecommendedAuthors)
      ? data.notRecommendedAuthors.map((a) => String(a?.name ?? '')).filter(Boolean)
      : null,
    authors: (data.authors ?? []).map((a) => ({
      name: String(a.name ?? ''),
      displayName: a.displayName != null ? String(a.displayName) : undefined,
      bookCount: a.bookCount != null ? Number(a.bookCount) : undefined,
      coverBookId:
        a.coverBookId != null && String(a.coverBookId).trim() !== ''
          ? String(a.coverBookId)
          : null,
    })).filter((a) => a.name),
    series: (data.series ?? []).map((s) => ({
      name: String(s.name ?? ''),
      displayName: s.displayName != null ? String(s.displayName) : undefined,
      bookCount: s.bookCount != null ? Number(s.bookCount) : undefined,
      previewBookIds: normalizePreviewBookIds(s.previewBookIds),
    })).filter((s) => s.name),
  };
}

export async function fetchBookmarkedBooks(config: ServerConfig, page = 1, pageSize = 24): Promise<Paginated<InpxBookItem>> {
  return localizePaginated(
    await apiJson<Paginated<InpxBookItem>>(config, `/api/bookmarks?page=${page}&pageSize=${pageSize}&sort=date`),
    'id',
  );
}

export async function fetchLibraryView(
  config: ServerConfig,
  /** `want` = «Хочу прочитать», `following` = «Новое у любимых», `rated` = «Мои оценки» (newer servers; older ones answer 404). */
  view: 'recent' | 'continue' | 'read' | 'recommended' | 'want' | 'following' | 'rated',
  page = 1,
  pageSize = 24,
  opts: {
    /** Single code, CSV, or list — OR (at least one genre). */
    genre?: string | string[];
    lang?: string;
    format?: string;
    year?: number;
    /** Minimum libRate 1–5. */
    minRate?: number;
    /** `1` = in a series, `0` = standalone. */
    hasSeries?: 0 | 1 | boolean;
    sort?: string;
    order?: string;
  } = {},
): Promise<Paginated<InpxBookItem>> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  if (opts.sort) params.set('sort', opts.sort);
  if (opts.order) params.set('order', opts.order);
  if (opts.genre != null) {
    const genres = Array.isArray(opts.genre) ? opts.genre : [opts.genre];
    for (const g of genres) {
      const code = String(g || '').trim();
      if (code) params.append('genre', code);
    }
  }
  if (opts.lang) params.set('lang', opts.lang);
  if (opts.format) params.set('format', opts.format);
  if (opts.year) params.set('year', String(opts.year));
  if (opts.minRate != null && opts.minRate >= 1) params.set('minRate', String(Math.floor(opts.minRate)));
  if (opts.hasSeries === true || opts.hasSeries === 1) params.set('hasSeries', '1');
  else if (opts.hasSeries === false || opts.hasSeries === 0) params.set('hasSeries', '0');
  if (view === 'recent') appendHideReadParam(params);
  return localizePaginated(await apiJson<Paginated<InpxBookItem>>(config, `/api/library/${view}?${params}`), 'id');
}

export async function toggleBookBookmark(config: ServerConfig, bookId: string): Promise<boolean> {
  const data = await apiPostJson<{ bookmarked: boolean }>(config, apiBookmarkPath(bookId));
  return data.bookmarked;
}

/** Toggle «Хочу прочитать»; the server drops the entry itself once the book is opened or marked read. */
export async function toggleWantToReadApi(config: ServerConfig, bookId: string): Promise<boolean> {
  const data = await apiPostJson<{ want: boolean }>(config, apiWantPath(bookId));
  return Boolean(data.want);
}

export interface SeriesReadingProgress {
  /** Volumes (editions of one volume count once). */
  total: number;
  read: number;
  /** `prevRead`: the volume before it is read — only then «Читать следующую» (additive; false on older servers). */
  next: { id: string; title: string; seriesNo: string; prevRead: boolean } | null;
  /** Numbered volumes, for «Отметить прочитанными тома до N» (additive; empty on older servers). */
  numbers: number[];
  /** Some volume is in «Хочу прочитать» (additive; false on older servers). */
  want: boolean;
  /** Started, unread volume read most recently (additive; null on older servers). */
  current: { id: string; title: string; seriesNo: string; progress: number } | null;
}

function normalizeSeriesProgress(data: Partial<SeriesReadingProgress>): SeriesReadingProgress {
  return {
    total: Number(data.total) || 0,
    read: Number(data.read) || 0,
    next: data.next && data.next.id
      ? {
        id: String(data.next.id),
        title: String(data.next.title ?? ''),
        seriesNo: String(data.next.seriesNo ?? ''),
        prevRead: Boolean(data.next.prevRead),
      }
      : null,
    numbers: Array.isArray(data.numbers) ? data.numbers.map(Number).filter((n) => Number.isFinite(n)) : [],
    want: Boolean(data.want),
    current: data.current && data.current.id
      ? {
        id: String(data.current.id),
        title: String(data.current.title ?? ''),
        seriesNo: String(data.current.seriesNo ?? ''),
        progress: Number(data.current.progress) || 0,
      }
      : null,
  };
}

/** «Прочитано N из M» + the next unread volume; `null` when the server has no such route yet. */
export async function fetchSeriesProgress(config: ServerConfig, seriesName: string): Promise<SeriesReadingProgress | null> {
  try {
    const data = await apiJson<Partial<SeriesReadingProgress>>(
      config,
      `/api/series-progress?name=${encodeURIComponent(seriesName)}`,
    );
    return normalizeSeriesProgress(data);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Series page facts (`GET /api/series-info`): profile languages apply; editions of one volume count once. */
export interface SeriesInfo {
  name: string;
  displayName: string;
  bookCount: number;
  volumeCount: number;
  /** Distinct authors; `authors` holds at most 24 (most books first). */
  authorCount: number;
  authors: Array<{ name: string; displayName: string; bookCount: number }>;
  genres: Array<{ name: string; displayName: string; displayNameEn?: string; bookCount: number }>;
  languages: Array<{ code: string; bookCount: number }>;
  /** Range of INPX catalog dates (years); null when no book is dated. */
  yearFrom: number | null;
  yearTo: number | null;
  /** Plain text supplied by a library administrator. Older servers omit it. */
  description?: string;
  /** Fallback when no description is available. */
  firstBookId?: string | null;
}

/** Authors, genres, languages, years of a series; `null` on older servers (no route) or an empty series. */
export async function fetchSeriesInfo(config: ServerConfig, seriesName: string): Promise<SeriesInfo | null> {
  try {
    const data = await apiJson<Partial<SeriesInfo>>(
      config,
      `/api/series-info?name=${encodeURIComponent(seriesName)}`,
    );
    const bookCount = Number(data.bookCount) || 0;
    if (!bookCount) return null;
    const year = (v: unknown) => (Number.isFinite(Number(v)) && v != null ? Number(v) : null);
    const authors = Array.isArray(data.authors)
      ? data.authors.filter((a) => a && a.name).map((a) => ({
        name: String(a.name),
        displayName: String(a.displayName || a.name),
        bookCount: Number(a.bookCount) || 0,
      }))
      : [];
    return {
      name: String(data.name || seriesName),
      displayName: String(data.displayName || data.name || seriesName),
      bookCount,
      volumeCount: Number(data.volumeCount) || bookCount,
      authorCount: Math.max(Number(data.authorCount) || 0, authors.length),
      authors,
      genres: localizeGenreRows(Array.isArray(data.genres)
        ? data.genres.filter((g) => g && g.name).map((g) => ({
          name: String(g.name),
          displayName: String(g.displayName || g.name),
          displayNameEn: g.displayNameEn ? String(g.displayNameEn) : undefined,
          bookCount: Number(g.bookCount) || 0,
        }))
        : []),
      languages: Array.isArray(data.languages)
        ? data.languages.filter((l) => l && l.code).map((l) => ({ code: String(l.code), bookCount: Number(l.bookCount) || 0 }))
        : [],
      yearFrom: year(data.yearFrom),
      yearTo: year(data.yearTo),
      description: typeof data.description === 'string' ? data.description.trim() : undefined,
      firstBookId: data.firstBookId ? String(data.firstBookId) : null,
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Series «Хочу прочитать»: adds one edition of every unread volume, or removes the series when some volume is listed. */
export async function toggleSeriesWantApi(
  config: ServerConfig,
  seriesName: string,
): Promise<{ want: boolean; added: number; removed: number }> {
  const data = await apiPostJson<{ want?: boolean; added?: number; removed?: number }>(
    config,
    '/api/want/series',
    { name: seriesName },
  );
  return { want: Boolean(data.want), added: Number(data.added) || 0, removed: Number(data.removed) || 0 };
}

/** Series «Прочитано» toggle (same as the web series page): fully read → unmark all, otherwise mark all. */
export async function toggleSeriesReadApi(
  config: ServerConfig,
  seriesName: string,
): Promise<{ read: boolean; added: number; removed: number }> {
  const data = await apiPostJson<{ action?: string; added?: number; removed?: number }>(
    config,
    '/api/read/batch',
    { facet: 'series', value: seriesName },
  );
  return { read: data.action !== 'removed', added: Number(data.added) || 0, removed: Number(data.removed) || 0 };
}

/** «На полку» for a whole series; the server resolves the books. → number of added shelf entries. */
export async function addSeriesToShelfApi(config: ServerConfig, shelfId: number, seriesName: string): Promise<number> {
  const data = await apiPostJson<{ added?: number }>(
    config,
    '/api/shelves/batch-add-books',
    { shelfIds: [shelfId], series: seriesName },
  );
  return Number(data.added) || 0;
}

/** Server limit of `POST /api/shelves/batch-add-books` (BATCH_DOWNLOAD_MAX). */
const SHELF_BATCH_MAX = 20;

/** Several books onto one shelf in a few requests instead of one per book. → added shelf entries. */
export async function addBooksToServerShelf(config: ServerConfig, shelfId: number, bookIds: string[]): Promise<number> {
  const ids = [...new Set(bookIds.map((id) => toServerBookId(id)).filter(Boolean))];
  let added = 0;
  for (let i = 0; i < ids.length; i += SHELF_BATCH_MAX) {
    const data = await apiPostJson<{ added?: number }>(
      config,
      '/api/shelves/batch-add-books',
      { shelfIds: [shelfId], bookIds: ids.slice(i, i + SHELF_BATCH_MAX) },
    );
    added += Number(data.added) || 0;
  }
  return added;
}

/** Report active reading seconds for a book (`POST /api/books/:id/reading-time`; ignores 404 on older servers). */
export async function reportReadingTimeApi(
  config: ServerConfig,
  bookId: string,
  seconds: number,
): Promise<void> {
  const sec = Math.min(1800, Math.floor(Number(seconds) || 0));
  if (!config?.url || !bookId || sec < 1) return;
  try {
    await apiPostJson(config, apiBookPath(bookId, 'reading-time'), { seconds: sec, utcOffsetMinutes: -new Date().getTimezoneOffset() });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return;
    // Non-critical telemetry: ignore transient failures silently
  }
}

/** Per-book reading time in seconds (`GET /api/books/:id/reading-time`; returns `null` on 404/error). */
export async function fetchBookReadingTimeApi(
  config: ServerConfig,
  bookId: string,
): Promise<number | null> {
  if (!config?.url || !bookId) return null;
  try {
    const data = await apiJson<{ totalSeconds?: number }>(config, apiBookPath(bookId, 'reading-time'));
    const sec = Math.floor(Number(data?.totalSeconds) || 0);
    return sec >= 0 ? sec : null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    return null;
  }
}

/** Personal rating 1–5, 0 = none; `null` when the server has no rating API yet. */
export async function fetchBookRating(config: ServerConfig, bookId: string): Promise<number | null> {
  try {
    const data = await apiJson<{ rating?: number }>(config, apiRatingPath(bookId));
    return Math.max(0, Math.min(5, Math.floor(Number(data.rating) || 0)));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** 1–5 sets the rating, 0 clears it. */
export async function setBookRatingApi(config: ServerConfig, bookId: string, rating: number): Promise<number> {
  if (rating >= 1 && rating <= 5) {
    const data = await apiPostJson<{ rating: number }>(config, apiRatingPath(bookId), { rating });
    return Number(data.rating) || 0;
  }
  await apiDelete(config, apiRatingPath(bookId));
  return 0;
}

export async function fetchUserPreferences(config: ServerConfig): Promise<UserPreferences | null> {
  try {
    const data = await apiJson<Partial<UserPreferences>>(config, '/api/preferences');
    return {
      hideRead: Boolean(data.hideRead),
      downloadFormat: String(data.downloadFormat ?? ''),
      telegramDigest: Boolean(data.telegramDigest),
      availableDownloadFormats: Array.isArray(data.availableDownloadFormats) ? data.availableDownloadFormats.map(String) : undefined,
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export async function saveUserPreferences(config: ServerConfig, patch: Partial<UserPreferences>): Promise<UserPreferences> {
  const data = await apiPostJson<Partial<UserPreferences>>(config, '/api/preferences', patch);
  return {
    hideRead: Boolean(data.hideRead),
    downloadFormat: String(data.downloadFormat ?? ''),
    telegramDigest: Boolean(data.telegramDigest),
    homeLayout: data.homeLayout,
    availableDownloadFormats: Array.isArray(data.availableDownloadFormats) ? data.availableDownloadFormats.map(String) : undefined,
  };
}

export interface ReadingStats {
  year: number;
  /** Books per year; 0 = no goal. */
  goal: number;
  readThisYear: number;
  /** 12 numbers, January first. */
  byMonth: number[];
  readByYear: Array<{ year: string; count: number }>;
  topAuthors: Array<{ name: string; displayName?: string; count: number }>;
  topGenres: Array<{ name: string; count: number }>;
}

function normalizeReadingStats(data: Partial<ReadingStats>): ReadingStats {
  const byMonth = Array.isArray(data.byMonth) ? data.byMonth.map((n) => Number(n) || 0) : [];
  return {
    year: Number(data.year) || new Date().getFullYear(),
    goal: Number(data.goal) || 0,
    readThisYear: Number(data.readThisYear) || 0,
    byMonth: byMonth.length === 12 ? byMonth : Array.from({ length: 12 }, (_, i) => byMonth[i] || 0),
    readByYear: Array.isArray(data.readByYear) ? data.readByYear : [],
    topAuthors: Array.isArray(data.topAuthors) ? data.topAuthors : [],
    topGenres: Array.isArray(data.topGenres) ? data.topGenres : [],
  };
}

/** Reading statistics + yearly goal; `null` on servers without the route. */
export async function fetchReadingStats(config: ServerConfig): Promise<ReadingStats | null> {
  try {
    return normalizeReadingStats(await apiJson<Partial<ReadingStats>>(config, '/api/reading-stats'));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export type EreaderOptions = { email: string; configured?: boolean; sentAt?: string; formats?: string[] };

export function fetchEreaderOptions(config: ServerConfig, id: string) {
  return apiJson<EreaderOptions>(config, `/api/ereader-email?bookId=${encodeURIComponent(toServerBookId(id))}`);
}

export function saveEreaderEmail(config: ServerConfig, email: string) {
  return apiPostJson<{email: string}>(config, '/api/ereader-email', { email });
}

export function sendToEreader(config: ServerConfig, id: string, format: string) {
  return apiJson<{ok: boolean; message: string}>(config, apiSendToEreaderPath(id), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format }),
  }, 150_000);
}

export interface YearReviewBook {
  series?: string;
  seriesNo?: string | number;
  id: string;
  title: string;
  authors: string;
  coverColor?: string;
  coverLqip?: string;
}

/** One sent/downloaded history row: display snapshot plus additive catalog ext. */
export type YearReviewHistoryBook = YearReviewBook & {
  /** Delivery format for sent rows; source extension for downloaded rows. Display only. */
  format: string;
  /** Human snapshot; sent rows can be «Серия · 1», not a catalog lookup key. */
  series: string;
  /** Source catalog file extension (additive; absent on older servers). */
  ext?: string;
};

/** «Итоги года»: `GET /api/reading-stats/year?year=` (server with cover tones). */
export interface YearReview {
  sent?: { count: number; pages: number; page: number; items: (YearReviewHistoryBook & { sentAt: string })[] };
  downloaded?: { count: number; pages: number; page: number; items: (YearReviewHistoryBook & { downloadedAt: string })[] };
  /** A year, or 'all' for every year (then `byYear` instead of `byMonth`). */
  year: number | 'all';
  allTime: boolean;
  total: number;
  goal: number;
  byMonth: number[];
  busiestMonth: number | null;
  byYear: Array<{ year: number; count: number }>;
  busiestYear: number | null;
  first: YearReviewBook | null;
  last: YearReviewBook | null;
  favorite: YearReviewBook | null;
  covers: YearReviewBook[];
  topAuthors: Array<{ name: string; displayName?: string; count: number }>;
  topGenres: Array<{ name: string; displayName?: string; displayNameEn?: string; count: number }>;
  topSeries: Array<{ name: string; displayName?: string; count: number }>;
  ratedCount: number;
  averageRating: number | null;
  years: number[];
}

function normalizeYearReviewBook(raw: unknown): YearReviewBook | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!o.id) return null;
  return {
    id: toLocalBookId(String(o.id)),
    title: String(o.title ?? ''),
    authors: String(o.authors ?? ''),
    ...(o.series ? { series: String(o.series), seriesNo: String(o.seriesNo ?? '') } : {}),
    ...coverTonesFromItem(o as Pick<InpxBookItem, 'coverColor' | 'coverLqip'>),
  };
}

/** `null` on servers without the route (older than the year review). */
function normalizeSentHistory(value: unknown): YearReview['sent'] {
  const sent = value as YearReview['sent'];
  if (!sent || !Array.isArray(sent.items)) return undefined;
  return {
    ...sent,
    // Sent `format` is the delivery format (epub2, fb2zip, …), not the catalog file ext.
    // Keep it for display only; ext comes solely from the additive catalog field.
    items: localizeBookIds(sent.items, 'id'),
  };
}

function normalizeDownloadedHistory(value: unknown): YearReview['downloaded'] {
  const downloaded = value as YearReview['downloaded'];
  if (!downloaded || !Array.isArray(downloaded.items)) return undefined;
  return {
    ...downloaded,
    // Downloaded rows return the catalog `ext` as `format` as well; prefer the additive ext.
    items: localizeBookIds(downloaded.items, 'id').map((item) => ({ ...item, ext: item.ext ?? item.format })),
  };
}

export async function fetchSentBooks(config: ServerConfig, page: number) {
  const data = await apiJson<YearReview>(config, `/api/reading-stats/year?year=all&sentOnly=1&sentPage=${page}`);
  return normalizeSentHistory(data.sent);
}

export async function fetchDownloadedBooks(config: ServerConfig, page: number) {
  const data = await apiJson<YearReview>(config, `/api/reading-stats/year?year=all&downloadedOnly=1&downloadedPage=${page}`);
  return normalizeDownloadedHistory(data.downloaded);
}

export async function fetchYearReview(config: ServerConfig, year?: number | 'all'): Promise<YearReview | null> {
  let data: Record<string, unknown>;
  try {
    data = await apiJson<Record<string, unknown>>(config, `/api/reading-stats/year${year ? `?year=${encodeURIComponent(String(year))}` : ''}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
  const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const byMonth = list<number>(data.byMonth).map((n) => Number(n) || 0);
  const allTime = data.allTime === true || data.year === 'all';
  return {
    sent: normalizeSentHistory(data.sent),
    downloaded: normalizeDownloadedHistory(data.downloaded),
    year: allTime ? 'all' : (Number(data.year) || new Date().getFullYear()),
    allTime,
    total: Number(data.total) || 0,
    goal: Number(data.goal) || 0,
    byMonth: byMonth.length === 12 ? byMonth : Array.from({ length: 12 }, (_, i) => byMonth[i] || 0),
    busiestMonth: Number(data.busiestMonth) || null,
    byYear: list<{ year: unknown; count: unknown }>(data.byYear).map((r) => ({ year: Number(r.year) || 0, count: Number(r.count) || 0 })).filter((r) => r.year),
    busiestYear: Number(data.busiestYear) || null,
    first: normalizeYearReviewBook(data.first),
    last: normalizeYearReviewBook(data.last),
    favorite: normalizeYearReviewBook(data.favorite),
    covers: list<unknown>(data.covers).map(normalizeYearReviewBook).filter((b): b is YearReviewBook => Boolean(b)),
    topAuthors: list(data.topAuthors),
    topGenres: list(data.topGenres),
    topSeries: list(data.topSeries),
    ratedCount: Number(data.ratedCount) || 0,
    averageRating: data.averageRating == null ? null : Number(data.averageRating),
    years: list<number>(data.years).map(Number).filter(Boolean),
  };
}

/** goal ≤ 0 removes it. */
export async function saveReadingGoal(config: ServerConfig, goal: number, year?: number): Promise<ReadingStats> {
  return normalizeReadingStats(await apiPostJson<Partial<ReadingStats>>(config, '/api/reading-goal', { goal, year }));
}

export async function toggleBookRead(config: ServerConfig, bookId: string): Promise<boolean> {
  const data = await apiPostJson<{ read: boolean }>(config, apiReadPath(bookId));
  return data.read;
}

/** Idempotent desired read state — avoids stranded toggle_read queue ops. */
export async function ensureBookReadState(
  config: ServerConfig,
  bookId: string,
  markRead: boolean,
): Promise<void> {
  if (markRead) {
    await apiPostJson(config, '/api/read/batch', { ids: [toServerBookId(bookId)] });
    return;
  }
  await apiDelete(config, apiReadPath(bookId));
}

export async function toggleFavoriteAuthorApi(config: ServerConfig, name: string): Promise<boolean> {
  const data = await apiPostJson<{ favorite: boolean }>(config, '/api/favorites/authors', { name });
  return data.favorite;
}

/** «Не рекомендовать» автора: `on` sets the state; returns it (the author's books leave the recommendations). */
export async function setAuthorNotRecommendedApi(config: ServerConfig, name: string, on: boolean): Promise<boolean> {
  const data = await apiPostJson<{ excluded: boolean }>(config, '/api/recommendations/excluded-authors', { name, on });
  return Boolean(data.excluded);
}

export async function toggleFavoriteSeriesApi(config: ServerConfig, name: string): Promise<boolean> {
  const data = await apiPostJson<{ favorite: boolean }>(config, '/api/favorites/series', { name });
  return data.favorite;
}

export interface ServerShelf {
  id: number;
  name: string;
  description?: string;
  bookCount?: number;
  previewBookIds?: string[];
  /** Pinned to the home page (`on_home`, web and app). */
  onHome?: boolean;
  isShared?: boolean;
  owner?: string;
}

/** Shelf row for library UI — server numeric id or local string id. */
export type UiShelf = {
  id: number | string;
  name: string;
  /** Smart shelves share the numeric id space with ordinary shelves. */
  kind?: 'shelf' | 'smart';
  bookCount?: number;
  previewBookIds?: string[];
  onHome?: boolean;
  isShared?: boolean;
  owner?: string;
};

export function shelfKey(shelf: { id: number | string; kind?: 'shelf' | 'smart' }): string {
  return `${shelf.kind === 'smart' ? 'smart' : 'shelf'}:${shelf.id}`;
}

export async function fetchShelves(config: ServerConfig): Promise<ServerShelf[]> {
  const rows = await apiJson<ServerShelf[]>(config, '/api/shelves');
  return (Array.isArray(rows) ? rows : []).map((s) => ({
    ...s,
    id: Number(s.id),
    name: String(s.name ?? ''),
    bookCount: s.bookCount != null ? Number(s.bookCount) : undefined,
    previewBookIds: normalizePreviewBookIds(s.previewBookIds).slice(0, 4),
    onHome: Number(s.onHome) === 1,
    isShared: Number(s.isShared) === 1,
  })).filter((s) => s.name && Number.isFinite(s.id));
}

/** Shelves shared by other users on this server (`GET /api/shelves/shared`; 404 on older servers → `[]`). */
export async function fetchSharedShelves(config: ServerConfig): Promise<ServerShelf[]> {
  try {
    const rows = await apiJson<ServerShelf[]>(config, '/api/shelves/shared');
    return (Array.isArray(rows) ? rows : []).map((s) => ({
      ...s,
      id: Number(s.id),
      name: String(s.name ?? ''),
      owner: s.owner != null ? String(s.owner) : undefined,
      bookCount: s.bookCount != null ? Number(s.bookCount) : undefined,
      previewBookIds: normalizePreviewBookIds(s.previewBookIds).slice(0, 4),
      isShared: true,
    })).filter((s) => s.name && Number.isFinite(s.id));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return [];
    throw err;
  }
}

/** Share / unshare a shelf with all server users (`POST /api/shelves/:id/shared`). */
export async function setShelfSharedApi(
  config: ServerConfig,
  shelfId: number,
  on: boolean,
): Promise<boolean> {
  const data = await apiPostJson<{ isShared?: number }>(config, `/api/shelves/${shelfId}/shared`, { on });
  return Number(data.isShared) === 1;
}

export async function createServerShelf(config: ServerConfig, name: string, description = ''): Promise<number> {
  const data = await apiPostJson<{ id: number }>(config, '/api/shelves', { name, description });
  return data.id;
}

export async function deleteServerShelf(config: ServerConfig, shelfId: number): Promise<void> {
  await apiDeleteIfPresent(config, `/api/shelves/${shelfId}`);
}

export interface ServerSmartShelf {
  id: number;
  name: string;
  query?: string;
  catalogUrl?: string;
  bookCount?: number;
  previewBookIds?: string[];
  onHome?: boolean;
}

/** Saved catalog filters. `preview=1` adds `bookCount` and `previewBookIds`, same as the web shelves page. */
export async function fetchSmartShelves(config: ServerConfig): Promise<ServerSmartShelf[]> {
  const rows = await apiJson<ServerSmartShelf[]>(config, '/api/smart-shelves?preview=1');
  return (Array.isArray(rows) ? rows : []).map((s) => ({
    id: Number(s.id),
    name: String(s.name ?? ''),
    query: s.query != null ? String(s.query) : undefined,
    catalogUrl: s.catalogUrl != null ? String(s.catalogUrl) : undefined,
    bookCount: s.bookCount != null ? Number(s.bookCount) : undefined,
    previewBookIds: normalizePreviewBookIds(s.previewBookIds).slice(0, 4),
    onHome: Number(s.onHome) === 1,
  })).filter((s) => s.name && Number.isFinite(s.id));
}

/** Pin / unpin a shelf on the home page (`POST /api/shelves/:id/home`, `/api/smart-shelves/:id/home`). */
export async function setShelfOnHomeApi(
  config: ServerConfig,
  kind: 'shelf' | 'smart',
  shelfId: number,
  on: boolean,
): Promise<boolean> {
  const base = kind === 'smart' ? '/api/smart-shelves' : '/api/shelves';
  const data = await apiPostJson<{ onHome?: number }>(config, `${base}/${shelfId}/home`, { on });
  return Number(data.onHome) === 1;
}

/** Catalog filter of a smart shelf (server `parseSmartShelfFilter`): at least one of q / genre / lang / format / year / minRate / hasSeries. */
export interface SmartShelfQuery {
  q?: string;
  genre?: string[];
  lang?: string;
  format?: string;
  year?: number;
  minRate?: number;
  hasSeries?: 0 | 1;
  sort?: string;
}

/** «Сохранить как умную полку» (same as the web catalog filter panel) → new shelf id. */
export async function createSmartShelf(config: ServerConfig, name: string, query: SmartShelfQuery): Promise<number> {
  const data = await apiPostJson<{ id: number }>(config, '/api/smart-shelves', { name, query });
  return Number(data.id);
}

export async function deleteSmartShelf(config: ServerConfig, shelfId: number): Promise<void> {
  await apiDeleteIfPresent(config, `/api/smart-shelves/${shelfId}`);
}

export async function fetchShelfBooks(config: ServerConfig, shelfId: number): Promise<InpxBookItem[]> {
  return apiJson(config, `/api/shelves/${shelfId}/books`);
}

/** Stream directly to Android storage, including archives larger than the JS heap. */
export async function fetchShelfInpxExport(config: ServerConfig, shelfId: number, name: string, treeUri: string): Promise<string | null> {
  const safeName = Array.from(name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim()).slice(0, 48).join('') || 'shelf';
  const path = safeName + '-' + Date.now() + '.inpx.zip';
  try {
    const result = await BookStorage.downloadUrlToStorage({
      url: normalizeBaseUrl(config.url) + '/api/shelves/' + shelfId + '/export-inpx',
      headers: authHeader(config),
      treeUri,
      path,
    });
    if (!result.bytesWritten) throw new Error(t('shelves.exportInpxFailed'));
    return path;
  } catch (error) {
    if (/\bHTTP 422\b/.test(String(error))) throw new Error(t('shelves.exportInpxEmpty'));
    if (/\bHTTP 404\b/.test(String(error))) return null;
    throw error;
  }
}

/** Полка, закреплённая на главной (`on_home`): обычная, умная или подборка, как на веб-главной. */
export interface HomeShelf {
  id: number;
  kind: 'shelf' | 'smart' | 'collection';
  /** Only for `kind: 'collection'` (open it with `fetchCollection(slug)`). */
  slug?: string;
  title: string;
  href: string;
  items: InpxBookItem[];
}

const HOME_SHELF_KINDS = new Set(['shelf', 'smart', 'collection']);

export async function fetchHomeShelves(config: ServerConfig): Promise<HomeShelf[]> {
  // `collections=1`: pinned collections too (server 2.13+). Without it the server leaves them out,
  // because older app builds took every non-smart item for a regular shelf id.
  const data = await apiJson<{ items?: HomeShelf[] }>(config, '/api/home/shelves?collections=1');
  return Array.isArray(data?.items)
    ? data.items.filter((shelf) => HOME_SHELF_KINDS.has(shelf.kind)
      && (shelf.kind !== 'collection' || Boolean(shelf.slug))
      && Array.isArray(shelf.items) && shelf.items.length > 0)
    : [];
}

export async function fetchSmartShelfBooks(
  config: ServerConfig,
  shelfId: number,
  page = 1,
  pageSize = 24,
): Promise<Paginated<InpxBookItem>> {
  // Older servers ignore pageSize and answer with 24: callers page by the returned `pageSize`.
  return apiJson(config, `/api/smart-shelves/${shelfId}/books?page=${page}&pageSize=${pageSize}`);
}

export async function addBookToServerShelf(config: ServerConfig, shelfId: number, bookId: string): Promise<void> {
  await apiPostJson(config, `/api/shelves/${shelfId}/books`, { bookId: toServerBookId(bookId) });
}

export async function removeBookFromServerShelf(config: ServerConfig, shelfId: number, bookId: string): Promise<void> {
  const id = toServerBookId(bookId);
  const path = bookIdNeedsSafeUrl(id)
    ? `/api/shelves/${shelfId}/books/b64/${encodeBookRef(id)}`
    : `/api/shelves/${shelfId}/books/${encodeURIComponent(id)}`;
  await apiDelete(config, path);
}

export interface ServerReadingPosition {
  position: string;
  progress: number;
  fraction?: number | null;
  fb2Href?: string | null;
  sectionIndex?: number | null;
  textOffset?: number | null;
  textQuote?: string | null;
  textSectionLength?: number | null;
  sectionPageFraction?: number | null;
  paginatorPage?: number | null;
  paginatorPages?: number | null;
  layoutMode?: string | null;
  updatedAt?: string | null;
  positionVersion?: number;
  revision?: number;
  sessionId?: string | null;
  lastUserActivityAt?: string | null;
  sessionStatus?: 'active' | 'idle' | null;
}

export class ReadingPositionConflictError extends Error {
  readonly current: ServerReadingPosition;

  constructor(current: ServerReadingPosition) {
    super('Reading position revision conflict');
    this.name = 'ReadingPositionConflictError';
    this.current = current;
  }
}

export class ReadingPositionProtocolError extends Error {
  constructor() {
    super('Reading position protocol upgrade required');
    this.name = 'ReadingPositionProtocolError';
  }
}

export type ReadingPositionAnchors = Pick<
  ServerReadingPosition,
  | 'sectionIndex'
  | 'textOffset'
  | 'textQuote'
  | 'textSectionLength'
  | 'sectionPageFraction'
  | 'paginatorPage'
  | 'paginatorPages'
  | 'layoutMode'
>;

function appendReadingPositionAnchors(
  body: Record<string, unknown>,
  anchors?: ReadingPositionAnchors | null,
): void {
  if (!anchors) return;
  if (anchors.sectionIndex != null && Number.isFinite(Number(anchors.sectionIndex))) {
    body.sectionIndex = Number(anchors.sectionIndex);
  }
  if (anchors.textOffset != null && Number.isFinite(Number(anchors.textOffset))) {
    body.textOffset = Number(anchors.textOffset);
  }
  if (typeof anchors.textQuote === 'string') body.textQuote = anchors.textQuote.slice(0, 256);
  if (anchors.textSectionLength != null && Number.isFinite(Number(anchors.textSectionLength))) {
    body.textSectionLength = Number(anchors.textSectionLength);
  }
  if (Number.isFinite(Number(anchors.sectionPageFraction))) {
    body.sectionPageFraction = Number(anchors.sectionPageFraction);
  }
  if (Number.isFinite(Number(anchors.paginatorPage))) body.paginatorPage = Number(anchors.paginatorPage);
  if (Number.isFinite(Number(anchors.paginatorPages))) body.paginatorPages = Number(anchors.paginatorPages);
  if (typeof anchors.layoutMode === 'string' && anchors.layoutMode.trim()) {
    body.layoutMode = anchors.layoutMode.trim();
  }
}

export async function fetchReadingPosition(config: ServerConfig, bookId: string): Promise<ServerReadingPosition> {
  return apiJson(config, apiBookPath(bookId, 'position'));
}

export interface ReaderBookSyncMeta {
  bookmarksRev: string;
  annotationsRev: string;
  positionUpdatedAt: string | null;
  positionProgress?: number;
  /** Integer CAS revision from reading_positions (0 if none). */
  positionRevision?: number;
  bookmarkCount: number;
  annotationCount: number;
}

export interface ReaderDictionaryEntry {
  word: string;
  lang: string;
  target: string;
  language: string | null;
  definitions: string[];
  source: string | null;
  sourceUrl: string | null;
  license: string | null;
  licenseUrl: string | null;
}

export async function fetchReaderDictionary(
  config: ServerConfig,
  query: { word: string; lang: string; target: string },
): Promise<ReaderDictionaryEntry> {
  const params = new URLSearchParams(query);
  const entry = await apiJson<ReaderDictionaryEntry>(config, `/api/reader-dictionary?${params}`);
  // Older servers can answer the same URL with the local StarDict contract.
  if (!Array.isArray(entry?.definitions)) throw new Error(t('inpxClient.theServerReturnedAnInvalid'));
  return entry;
}

export async function fetchReaderBookSyncMeta(
  config: ServerConfig,
  bookId: string,
): Promise<ReaderBookSyncMeta | null> {
  try {
    return await apiJson<ReaderBookSyncMeta>(
      config,
      apiBookPath(bookId, 'reader-sync-meta'),
    );
  } catch (e: unknown) {
    if (isAuthError(e)) throw e;
    return null;
  }
}

export interface ReaderActivitySyncMeta {
  readBooksRev: string;
  readingHistoryRev: string;
  readBookCount: number;
  readingHistoryCount: number;
}

export interface ReaderSyncIndexBook extends ReaderBookSyncMeta {
  bookId: string;
}

export interface ReaderSyncIndex {
  activity: ReaderActivitySyncMeta;
  books: ReaderSyncIndexBook[];
  /** Ids the server's catalog does not have (newer servers); map them with resolveServerBookIds. */
  unknownIds?: string[];
}

export async function fetchReaderActivitySyncMeta(
  config: ServerConfig,
): Promise<ReaderActivitySyncMeta | null> {
  try {
    return await apiJson<ReaderActivitySyncMeta>(config, '/api/reader-activity-sync-meta');
  } catch (e: unknown) {
    if (isAuthError(e)) throw e;
    return null;
  }
}

/** Bulk dirty-check for silent background sync. */
export async function fetchReaderSyncIndex(
  config: ServerConfig,
  bookIds: string[],
): Promise<ReaderSyncIndex | null> {
  const ids = [...new Set(bookIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 200);
  try {
    const q = ids.length ? `?ids=${ids.map((id) => encodeURIComponent(toServerBookId(id))).join(',')}` : '';
    const index = await apiJson<ReaderSyncIndex>(config, `/api/reader-sync-index${q}`);
    if (!index) return index;
    const unknownIds = Array.isArray(index.unknownIds) ? index.unknownIds.map(toLocalBookId) : undefined;
    if (unknownIds) rememberReaderIndex(config, ids, unknownIds);
    return {
      ...index,
      books: (index.books || []).map((book) => ({ ...book, bookId: toLocalBookId(book.bookId) })),
      unknownIds,
    };
  } catch (e: unknown) {
    // Auth failures must not look like "no index" (that triggers a full sync storm).
    if (isAuthError(e)) throw e;
    return null;
  }
}

export async function saveReadingPosition(
  config: ServerConfig,
  bookId: string,
  position: string,
  progress: number,
  fraction?: number | null,
  fb2Href?: string | null,
  anchors?: ReadingPositionAnchors | null,
  baseRevision = 0,
  sessionId?: string | null,
): Promise<{
  markedRead?: boolean;
  unmarkedRead?: boolean;
  updatedAt?: string | null;
  positionVersion: number;
  revision: number;
}> {
  const body: Record<string, unknown> = {
    position,
    progress,
    positionVersion: 4,
    baseRevision,
  };
  if (Number.isFinite(Number(fraction))) {
    body.fraction = Number(fraction);
  }
  if (fb2Href != null && String(fb2Href).trim()) {
    body.fb2Href = String(fb2Href).trim();
  }
  const normalizedSessionId = String(sessionId || '').trim();
  if (normalizedSessionId) body.sessionId = normalizedSessionId;
  appendReadingPositionAnchors(body, anchors);
  const response = await apiFetchWithTimeout(
    config,
    apiBookPath(bookId, 'position'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    API_TIMEOUT_MS,
  );
  if (response.status === 409) {
    const payload = await response.json().catch(() => null) as { current?: ServerReadingPosition } | null;
    if (payload?.current) throw new ReadingPositionConflictError(payload.current);
    // Контракт: 409 всегда уходит в путь разрешения конфликта. Если тело без
    // `current` (прокси/старый сервер) — дочитываем позицию отдельно.
    const current = await fetchReadingPosition(config, bookId).catch(
      (): ServerReadingPosition => ({ position: '', progress: 0 }),
    );
    throw new ReadingPositionConflictError(current);
  }
  if (response.status === 428) {
    throw new ReadingPositionProtocolError();
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new ApiError(messageFromErrorBody(text, response.status), response.status);
  }
  try {
    return await response.json();
  } catch {
    throw new ApiError(t('inpxClient.theServerReturnedAnInvalid'), response.status);
  }
}

/**
 * Reader closed: give up this open's hold on the server position, so the next open (new
 * sessionId, here or on the web) can write at once instead of getting 409 for 4 minutes.
 * Older servers answer 404 → ignored.
 */
export async function releaseReadingPositionSession(
  config: ServerConfig,
  bookId: string,
  sessionId: string,
): Promise<boolean> {
  const id = String(sessionId || '').trim();
  if (!id) return false;
  try {
    const data = await apiPostJson<{ released?: boolean }>(
      config,
      apiBookPath(bookId, 'position/release'),
      { sessionId: id },
    );
    return Boolean(data?.released);
  } catch (e: unknown) {
    if (e instanceof ApiError && e.status === 404) return false;
    throw e;
  }
}

export async function recordReadingHistory(config: ServerConfig, bookId: string): Promise<void> {
  await recordReadingHistoryAt(config, bookId, new Date().toISOString());
}

export async function recordReadingHistoryAt(
  config: ServerConfig,
  bookId: string,
  lastOpenedAt: string,
): Promise<void> {
  await apiPostJson(config, apiReadingHistoryPath(bookId), { lastOpenedAt });
}

export interface ServerBookResolveRef {
  id: string;
  title: string;
  authors: string[] | string;
  ext: string;
}

export interface ServerBookResolveItem {
  id: string;
  bookId: string | null;
  match: 'id' | 'libId' | 'title' | null;
}

/**
 * Map local book ids onto the server's catalog (`POST /api/books/resolve`, max 200).
 * Older servers answer 404 → no mapping.
 */
export async function resolveServerBookIds(
  config: ServerConfig,
  refs: ServerBookResolveRef[],
): Promise<ServerBookResolveItem[]> {
  if (refs.length === 0) return [];
  try {
    const data = await apiPostJson<{ items?: ServerBookResolveItem[] }>(
      config,
      '/api/books/resolve',
      { books: refs.slice(0, 200) },
    );
    return Array.isArray(data?.items) ? data.items : [];
  } catch (e: unknown) {
    if (e instanceof ApiError && e.status === 404) return [];
    throw e;
  }
}

export async function deleteReadingHistoryApi(config: ServerConfig, bookId: string): Promise<void> {
  await apiDeleteIfPresent(config, apiReadingHistoryPath(bookId));
}

export interface ServerReaderBookmark {
  id: number;
  position: string;
  title: string;
  createdAt?: string;
}

export async function fetchReaderBookmarks(config: ServerConfig, bookId: string): Promise<ServerReaderBookmark[]> {
  return apiJson(config, apiBookPath(bookId, 'bookmarks'));
}

export async function addReaderBookmarkApi(
  config: ServerConfig,
  bookId: string,
  position: string,
  title: string
): Promise<number> {
  const data = await apiPostJson<{ id: number }>(config, apiBookPath(bookId, 'bookmarks'), {
    position,
    title,
  });
  return data.id;
}

export async function deleteReaderBookmarkApi(config: ServerConfig, bookId: string, bmId: number): Promise<void> {
  try {
    await apiDelete(config, apiBookPath(bookId, `bookmarks/${bmId}`));
  } catch (e) {
    /* DELETE is idempotent: a retried sync whose first 200 was lost finds the row already gone. */
    if (e instanceof ApiError && e.status === 404) return;
    throw e;
  }
}

export async function patchReaderBookmarkApi(
  config: ServerConfig,
  bookId: string,
  bmId: number,
  title: string,
): Promise<void> {
  await apiJson(config, apiBookPath(bookId, `bookmarks/${bmId}`), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
}

export interface ReaderBookmarkListItem {
  id: number;
  bookId: string;
  bookTitle: string;
  label: string;
  position: string;
  ext?: string;
  createdAt?: string;
}

export async function fetchReaderBookmarkList(
  config: ServerConfig,
  page = 1,
  pageSize = 200,
): Promise<Paginated<ReaderBookmarkListItem>> {
  return localizePaginated(
    await apiJson<Paginated<ReaderBookmarkListItem>>(config, `/api/reader-bookmarks?page=${page}&pageSize=${pageSize}`),
    'bookId',
  );
}

export async function fetchAllReaderBookmarkList(config: ServerConfig): Promise<ReaderBookmarkListItem[]> {
  const pageSize = 200;
  const first = await fetchReaderBookmarkList(config, 1, pageSize);
  const items = [...(first.items || [])];
  const total = Number(first.total) || items.length;
  for (let page = 2; items.length < total && page <= 25; page++) {
    const next = await fetchReaderBookmarkList(config, page, pageSize);
    const chunk = next.items || [];
    if (!chunk.length) break;
    items.push(...chunk);
  }
  return items;
}

export interface ServerAnnotation {
  id: number;
  cfi: string;
  text: string;
  note: string;
  color: string;
  createdAt?: string;
}

export async function fetchReaderAnnotations(config: ServerConfig, bookId: string): Promise<ServerAnnotation[]> {
  return apiJson(config, apiBookPath(bookId, 'annotations'));
}

export async function addReaderAnnotationApi(
  config: ServerConfig,
  bookId: string,
  cfi: string,
  text: string,
  note: string,
  color: string
): Promise<number> {
  const data = await apiPostJson<{ id: number }>(config, apiBookPath(bookId, 'annotations'), {
    cfi,
    text,
    note,
    color,
  });
  return data.id;
}

export async function deleteReaderAnnotationApi(config: ServerConfig, bookId: string, aid: number): Promise<void> {
  try {
    await apiDelete(config, apiBookPath(bookId, `annotations/${aid}`));
  } catch (e) {
    /* Same as the bookmark delete: an already-removed annotation is success, not a retry. */
    if (e instanceof ApiError && e.status === 404) return;
    throw e;
  }
}

export interface ReaderAnnotationListItem {
  id: number;
  bookId: string;
  bookTitle: string;
  text: string;
  note: string;
  cfi: string;
  color: string;
  ext?: string;
  createdAt?: string;
}

export async function fetchReaderAnnotationList(
  config: ServerConfig,
  page = 1,
  pageSize = 200,
): Promise<Paginated<ReaderAnnotationListItem>> {
  return localizePaginated(
    await apiJson<Paginated<ReaderAnnotationListItem>>(config, `/api/reader-annotations?page=${page}&pageSize=${pageSize}`),
    'bookId',
  );
}

export async function fetchAllReaderAnnotationList(config: ServerConfig): Promise<ReaderAnnotationListItem[]> {
  const pageSize = 200;
  const first = await fetchReaderAnnotationList(config, 1, pageSize);
  const items = [...(first.items || [])];
  const total = Number(first.total) || items.length;
  for (let page = 2; items.length < total && page <= 25; page++) {
    const next = await fetchReaderAnnotationList(config, page, pageSize);
    const chunk = next.items || [];
    if (!chunk.length) break;
    items.push(...chunk);
  }
  return items;
}

export async function patchReaderAnnotationApi(
  config: ServerConfig,
  bookId: string,
  aid: number,
  patch: { note?: string; color?: string },
): Promise<void> {
  await apiJson(config, apiBookPath(bookId, `annotations/${aid}`), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

const APP_READER_POS_RE = /^(?:app:)?ch(\d+):p(\d+)$/;

export function readerPosition(chapter: number, paragraph: number): string {
  return `app:ch${chapter}:p${paragraph}`;
}

export function parseReaderPosition(pos: string): { chapter: number; paragraph: number } | null {
  const m = APP_READER_POS_RE.exec(pos.trim());
  if (!m) return null;
  return { chapter: Number(m[1]), paragraph: Number(m[2]) };
}

/** Mobile app position (not EPUB CFI). */
export function isAppReaderPosition(pos: string): boolean {
  return APP_READER_POS_RE.test(pos.trim());
}

/** Foliate / EPUB canonical fragment identifier. */
export function isEpubCfiPosition(pos: string): boolean {
  const s = pos.trim();
  return /^epubcfi/i.test(s) || (s.startsWith('/') && s.includes('!'));
}

export async function fetchBookReviewHtml(config: ServerConfig, bookId: string): Promise<string> {
  const data = await apiJson<{ html?: string }>(config, apiBookPath(bookId, 'review'));
  return data.html || '';
}

export type CatalogField = 'books' | 'authors' | 'series';
/** `count` — только страница автора (порядок серий по числу книг, `/api/browse/authors/:value/grouped`). */
export type CatalogBookSort = 'recent' | 'title' | 'author' | 'series' | 'rating' | 'count';
export type CatalogEntitySort = 'name' | 'count';

export interface CatalogSearchHints {
  tip?: string | null;
  didYouMean?: string[];
  weak?: boolean;
  alternateModes?: Array<{ field?: string; label?: string; q?: string }>;
}

export interface CatalogSearchResult {
  items: InpxBookItem[] | Array<{ name: string; displayName?: string; bookCount?: number; count?: number }>;
  total: number;
  page: number;
  pageSize: number;
  field: CatalogField;
  searchHints?: CatalogSearchHints;
}

export async function searchCatalog(
  config: ServerConfig,
  opts: {
    q: string;
    field: CatalogField;
    sort?: string;
    order?: string;
    /** Single code, CSV, or list — multiple genres are OR-combined (at least one match). */
    genre?: string | string[];
    letter?: string;
    lang?: string;
    format?: string;
    year?: number;
    /** Minimum libRate 1–5. */
    minRate?: number;
    /** `1` = book is in a series, `0` = standalone, omit = any. */
    hasSeries?: 0 | 1 | boolean;
    page?: number;
    pageSize?: number;
  }
): Promise<CatalogSearchResult> {
  const buildParams = (q: string) => {
    const params = new URLSearchParams({
      q,
      field: opts.field,
      page: String(opts.page ?? 1),
      pageSize: String(opts.pageSize ?? 24),
      sort: opts.sort ?? (opts.field === 'books' ? 'title' : 'name'),
    });
    if (opts.order) params.set('order', opts.order);
    if (opts.genre != null) {
      const genres = Array.isArray(opts.genre) ? opts.genre : [opts.genre];
      for (const g of genres) {
        const code = String(g || '').trim();
        if (code) params.append('genre', code);
      }
    }
    if (opts.letter) params.set('letter', opts.letter);
    if (opts.lang) params.set('lang', opts.lang);
    if (opts.format) params.set('format', opts.format);
    if (opts.year) params.set('year', String(opts.year));
    if (opts.minRate != null && opts.minRate >= 1) params.set('minRate', String(Math.floor(opts.minRate)));
    if (opts.hasSeries === true || opts.hasSeries === 1) params.set('hasSeries', '1');
    else if (opts.hasSeries === false || opts.hasSeries === 0) params.set('hasSeries', '0');
    if (opts.field === 'books') appendHideReadParam(params);
    return params;
  };

  // No `*${q}` retry on zero hits: the server already falls back to LIKE when its FTS is
  // dirty/desynced, and a healthy miss is final. The retry turned every miss into a
  // contains scan («*Tolkien» stalled a 700k-book server for 21 s → «Нет связи»).
  const q = String(opts.q || '').trim();
  return apiJson<CatalogSearchResult>(config, `/api/catalog?${buildParams(q)}`);
}

export interface SearchSuggestions {
  books: InpxBookItem[];
  authors: Array<{ name: string; displayName?: string; bookCount?: number }>;
  series: Array<{ name: string; displayName?: string; bookCount?: number }>;
}

export async function fetchSearchSuggestions(config: ServerConfig, q: string): Promise<SearchSuggestions> {
  return apiJson(config, `/api/search/suggest?q=${encodeURIComponent(q.trim())}`);
}

/** Unified search hub — totals before drilling into catalog field results. */
export interface SearchOverviewResult {
  query: string;
  books: { total: number; capped?: boolean };
  authors: { total: number; capped?: boolean };
  series: { total: number; capped?: boolean };
  notes?: { total: number };
}

export interface ServerReaderNoteItem {
  id: number;
  bookId: string;
  bookTitle: string;
  authors?: string;
  ext?: string;
  text: string;
  note?: string;
  color: string;
  cfi?: string;
  createdAt?: string;
}

/** Search personal highlights and notes (`GET /api/reader-notes?q=`; 404 on older servers → empty). */
export async function fetchReaderNotesSearch(
  config: ServerConfig,
  q: string,
  page = 1,
  pageSize = 5,
): Promise<{ items: ServerReaderNoteItem[]; total: number }> {
  const query = String(q || '').trim();
  if (!query) return { items: [], total: 0 };
  try {
    const params = new URLSearchParams({
      q: query,
      page: String(page),
      pageSize: String(pageSize),
    });
    const data = await apiJson<{ items?: ServerReaderNoteItem[]; total?: number }>(
      config,
      `/api/reader-notes?${params.toString()}`,
    );
    return {
      items: Array.isArray(data?.items) ? data.items : [],
      total: Number(data?.total) || 0,
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { items: [], total: 0 };
    throw err;
  }
}

export async function fetchSearchOverview(
  config: ServerConfig,
  q: string,
): Promise<SearchOverviewResult> {
  const query = String(q || '').trim();
  if (!query) {
    return { query: '', books: { total: 0 }, authors: { total: 0 }, series: { total: 0 } };
  }
  return apiJson(config, `/api/search?q=${encodeURIComponent(query)}`);
}

type GenreRow = { name: string; displayName?: string; displayNameEn?: string; bookCount?: number };

/**
 * English UI: genre names from the additive server field `displayNameEn` (the index keeps Russian
 * `displayName`). Older servers have no such field — the Russian name stays.
 */
export function localizeGenreRows<T extends GenreRow>(items: T[]): T[] {
  if (getLocale() !== 'en') return items;
  return items.map((g) => (g.displayNameEn ? { ...g, displayName: g.displayNameEn } : g));
}

/** Genre names of a book in the UI language (`genresDisplayListEn` when English and the server sends it). */
export function bookGenreLabels(item: Pick<InpxBookItem, 'genres' | 'genresDisplayList' | 'genresDisplayListEn'>): string[] {
  if (getLocale() === 'en' && item.genresDisplayListEn?.length) return item.genresDisplayListEn;
  return item.genresDisplayList || (item.genres ? item.genres.split(':') : []);
}

/** Genres present in books matching the current search/filters (faceted). */
export async function fetchSearchGenres(
  config: ServerConfig,
  opts: {
    q?: string;
    format?: string;
    year?: number;
    minRate?: number;
    hasSeries?: 0 | 1;
  } = {},
): Promise<{ scoped: boolean; items: Array<{ name: string; displayName?: string; bookCount?: number }> }> {
  const params = new URLSearchParams();
  const q = String(opts.q || '').trim();
  if (q) params.set('q', q);
  if (opts.format) params.set('format', opts.format);
  if (opts.year && opts.year >= 1800 && opts.year <= 2100) params.set('year', String(opts.year));
  if (opts.minRate != null && opts.minRate >= 1) params.set('minRate', String(Math.floor(opts.minRate)));
  if (opts.hasSeries === 0 || opts.hasSeries === 1) params.set('hasSeries', String(opts.hasSeries));
  if (![...params.keys()].length) return { scoped: false, items: [] };
  const data = await apiJson<{ scoped: boolean; items?: GenreRow[] }>(config, `/api/search/genres?${params}`);
  return { ...data, items: localizeGenreRows(Array.isArray(data.items) ? data.items : []) };
}

export async function fetchRecentBooks(
  config: ServerConfig,
  page = 1,
  sort: CatalogBookSort = 'recent'
): Promise<Paginated<InpxBookItem>> {
  const params = new URLSearchParams({ page: String(page), pageSize: '24', sort });
  appendHideReadParam(params);
  return apiJson(config, `/api/library/recent?${params}`);
}

export async function searchBooks(
  config: ServerConfig,
  q: string,
  page = 1,
  sort: CatalogBookSort = 'title'
): Promise<Paginated<InpxBookItem>> {
  const result = await searchCatalog(config, { q, field: 'books', sort, page, pageSize: 24 });
  return { items: result.items as InpxBookItem[], total: result.total, page: result.page, pageSize: result.pageSize };
}

export async function fetchAuthors(
  config: ServerConfig,
  q = '',
  page = 1,
  sort = 'count',
): Promise<Paginated<{ name: string; displayName?: string; bookCount?: number }>> {
  const params = new URLSearchParams({ page: String(page), sort });
  if (q) params.set('q', q);
  return apiJson(config, `/api/browse/authors?${params}`);
}

export interface AlphaIndexResult {
  kind: 'authors' | 'series';
  prefix: string;
  total: number;
  /** Next-letter groups (`prefix` one or more letters longer); empty once `items` are listed. */
  groups: Array<{ prefix: string; count: number }>;
  items: Array<{ name: string; displayName: string; bookCount: number }>;
}

/** Alphabet index (`/api/browse/index`); `null` on older servers (no route). */
export async function fetchAlphaIndex(
  config: ServerConfig,
  kind: 'authors' | 'series',
  prefix: string,
): Promise<AlphaIndexResult | null> {
  try {
    const params = new URLSearchParams({ kind, prefix });
    const data = await apiJson<Partial<AlphaIndexResult>>(config, `/api/browse/index?${params}`);
    return {
      kind,
      prefix: String(data.prefix ?? prefix),
      total: Number(data.total) || 0,
      groups: Array.isArray(data.groups) ? data.groups.map((g) => ({ prefix: String(g.prefix), count: Number(g.count) || 0 })) : [],
      items: Array.isArray(data.items)
        ? data.items.map((i) => ({ name: String(i.name), displayName: String(i.displayName || i.name), bookCount: Number(i.bookCount) || 0 }))
        : [],
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export async function fetchSeries(
  config: ServerConfig,
  q = '',
  page = 1,
  sort = 'count',
): Promise<Paginated<{ name: string; displayName?: string; bookCount?: number }>> {
  const params = new URLSearchParams({ page: String(page), sort });
  if (q) params.set('q', q);
  return apiJson(config, `/api/browse/series?${params}`);
}

export type GenreGroup = {
  groupName: string;
  /** Additive: English group name. */
  groupNameEn?: string;
  items: Array<{ name: string; bookCount?: number; displayName?: string; displayNameEn?: string }>;
};

export async function fetchGenres(
  config: ServerConfig,
  sort: CatalogEntitySort = 'count',
): Promise<{
  groups: GenreGroup[];
  items: Array<{ name: string; bookCount?: number; displayName?: string }>;
}> {
  const sortParam = sort === 'name' ? 'name' : 'count';
  const data = await apiJson<{
    groups?: GenreGroup[] | Record<string, string[]>;
    items?: Array<{ name: string; bookCount?: number; displayName?: string }>;
  }>(config, `/api/browse/genres?sort=${sortParam}`);
  const items = localizeGenreRows(Array.isArray(data.items) ? data.items : []);
  // Ожидаем groups: [{ groupName, items }]. Старые серверы отдавали сырой map кодов.
  if (Array.isArray(data.groups)) {
    const english = getLocale() === 'en';
    const byName = (a: string, b: string) => a.localeCompare(b, intlLocale(), { sensitivity: 'base' });
    let groups = data.groups.map((g) => {
      let groupItems = localizeGenreRows(Array.isArray(g.items) ? g.items : []);
      // The server orders names by the Russian title; English names need their own order.
      if (english && sort === 'name') {
        groupItems = [...groupItems].sort((a, b) => byName(a.displayName || a.name, b.displayName || b.name));
      }
      return { ...g, groupName: (english && g.groupNameEn) || g.groupName, items: groupItems };
    });
    if (english && sort === 'name') groups = [...groups].sort((a, b) => byName(a.groupName, b.groupName));
    return { items, groups };
  }
  if (items.length) {
    return { items, groups: [{ groupName: t('common.genres'), items }] };
  }
  return { items, groups: [] };
}

export async function fetchFacetBooks(
  config: ServerConfig,
  facet: 'authors' | 'series' | 'genres',
  value: string,
  page = 1,
  opts?: {
    author?: string;
    sort?: string;
    format?: string;
    year?: number;
    minRate?: number;
    hasSeries?: 0 | 1 | boolean;
    lang?: string;
    /** Single code, CSV, or list — OR (at least one genre). */
    genre?: string | string[];
    /** Whole-series download: every volume, whatever «Скрыть прочитанное» says. */
    includeRead?: boolean;
    editions?: 'all';
  },
): Promise<Paginated<InpxBookItem>> {
  const params = new URLSearchParams({ facet, value, page: String(page), pageSize: '24' });
  if (opts?.includeRead) params.set('hideRead', '0');
  else appendHideReadParam(params);
  if (opts?.editions === 'all') params.set('editions', 'all');
  if (opts?.author) params.set('author', opts.author);
  if (opts?.sort) params.set('sort', opts.sort);
  if (opts?.lang) params.set('lang', opts.lang);
  if (opts?.format) params.set('format', opts.format);
  if (opts?.year) params.set('year', String(opts.year));
  if (opts?.minRate != null && opts.minRate >= 1) params.set('minRate', String(Math.floor(opts.minRate)));
  if (opts?.hasSeries === true || opts?.hasSeries === 1) params.set('hasSeries', '1');
  else if (opts?.hasSeries === false || opts?.hasSeries === 0) params.set('hasSeries', '0');
  if (opts?.genre != null) {
    const genres = Array.isArray(opts.genre) ? opts.genre : [opts.genre];
    for (const g of genres) {
      const code = String(g || '').trim();
      if (code) params.append('genre', code);
    }
  }
  return apiJson(config, `/api/facet-books?${params}`);
}

const SERIES_DOWNLOAD_CAP = 500;

/** All books in a facet, capped so a huge series cannot flood the download queue. */
export async function fetchAllFacetBooks(
  config: ServerConfig,
  facet: 'authors' | 'series' | 'genres',
  value: string,
  opts?: Parameters<typeof fetchFacetBooks>[4],
): Promise<InpxBookItem[]> {
  const all: InpxBookItem[] = [];
  let page = 1;
  while (all.length < SERIES_DOWNLOAD_CAP && page <= 50) {
    const data = await fetchFacetBooks(config, facet, value, page, { ...opts, includeRead: true, editions: 'all' });
    const items = Array.isArray(data.items) ? data.items : [];
    all.push(...items);
    const pageSize = data.pageSize || 24;
    const total = data.total || 0;
    if (!items.length || all.length >= total || items.length < pageSize) break;
    page += 1;
  }
  return all.slice(0, SERIES_DOWNLOAD_CAP);
}

export interface AuthorGroupedResult {
  series: Array<{
    name: string;
    displayName?: string;
    bookCount: number;
    /** Present when requested with view=list */
    books?: InpxBookItem[];
  }>;
  standaloneBooks: InpxBookItem[];
  total: number;
  bioHtml?: string;
  hasPortrait?: boolean;
  authorName?: string;
}

export async function fetchAuthorPortraitBlob(config: ServerConfig, authorName: string): Promise<Blob | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const res = await apiFetch(config, `/api/authors/portrait?name=${encodeURIComponent(authorName)}`, {
      headers: { Accept: 'image/*' },
      signal: controller.signal,
    });
    if (!res.ok) {
      if (res.status === 404) return null;
      if (res.status === 401 || res.status === 403) {
        const text = await res.text().catch(() => '');
        throw new ApiError(messageFromErrorBody(text, res.status), res.status);
      }
      throw new ApiError(t('inpxClient.portraitHttp', { status: res.status }), res.status);
    }
    return await res.blob();
  } catch (e: unknown) {
    if (isAuthError(e)) throw e;
    if (controller.signal.aborted) {
      return null;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAuthorGrouped(
  config: ServerConfig,
  authorName: string,
  sort: CatalogBookSort = 'title',
  _opts?: { view?: 'list' | 'series' },
): Promise<AuthorGroupedResult> {
  const params = new URLSearchParams({ sort });
  // Older servers only attached books[] when view=list; current servers always include them.
  params.set('view', 'list');
  appendHideReadParam(params);
  return apiJson(
    config,
    `/api/browse/authors/${encodeURIComponent(authorName)}/grouped?${params}`,
  );
}

export interface BookDetailsResponse {
  annotation?: string;
  /** true — аннотация HTML (как на сервере: sanitize + render, не plain text). */
  annotationIsHtml?: boolean;
  title?: string;
  /** Additive: FantLab on-demand reviews enabled on server (absent on older servers → false). */
  fantlabEnabled?: boolean;
  /** Additive: LitRes on-demand reviews enabled on server (absent on older servers → false). */
  litresEnabled?: boolean;
}

export type ExternalReviewSource = 'fantlab' | 'litres';

export interface FantlabWorkInfo {
  workId: number;
  name: string;
  nameOrig: string;
  type: string;
  year: number | null;
  author: string;
  rating: number | null;
  ratingScale?: number;
  voters: number;
  url: string;
  fetchedAt: string;
}

export interface FantlabReviewItem {
  id: number;
  userName: string;
  date: string;
  dateIso: string;
  mark: number | null;
  markScale?: number;
  votes: number;
  textHtml: string;
}

export interface FantlabReviewsPage {
  page: number;
  pageSize: number;
  totalCount: number | null;
  hasMore: boolean;
  sort: 'rating' | 'date';
  items: FantlabReviewItem[];
}

export interface FantlabCandidate {
  workId: number;
  name: string;
  nameOrig: string;
  author: string;
  type: string;
  year: number | null;
  rating: number | null;
  ratingScale?: number;
  voters: number;
}

export type FantlabResponse =
  | { status: 'linked'; work: FantlabWorkInfo; reviews: FantlabReviewsPage }
  | { status: 'candidates'; candidates: FantlabCandidate[] }
  | { status: 'not_found'; candidates: [] };

const FANTLAB_TIMEOUT_MS = 20000;

/** Both providers require authentication even when the catalog is public. Keep 401 handling in apiJson. */
export async function fetchBookExternalReviews(
  config: ServerConfig,
  bookId: string,
  source: ExternalReviewSource,
  opts?: { page?: number; sort?: 'rating' | 'date'; refresh?: boolean; auto?: boolean },
): Promise<FantlabResponse> {
  const params = new URLSearchParams();
  if (opts?.page && opts.page > 1) params.set('page', String(opts.page));
  if (opts?.sort) params.set('sort', opts.sort);
  if (opts?.refresh) params.set('refresh', '1');
  if (opts?.auto === false) params.set('auto', '0');
  const qs = params.toString();
  const basePath =
    source === 'litres' ? apiBookPath(bookId, 'litres') : apiBookPath(bookId, 'fantlab');
  const path = `${basePath}${qs ? `?${qs}` : ''}`;
  return apiJson<FantlabResponse>(config, path, {}, FANTLAB_TIMEOUT_MS);
}

export async function linkBookExternalReviews(
  config: ServerConfig,
  bookId: string,
  source: ExternalReviewSource,
  workId: number,
  sort?: 'rating' | 'date',
): Promise<FantlabResponse> {
  const path =
    source === 'litres' ? apiBookPath(bookId, 'litres/link') : apiBookPath(bookId, 'fantlab/link');
  return apiJson<FantlabResponse>(
    config,
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sort ? { workId, sort } : { workId }),
    },
    FANTLAB_TIMEOUT_MS,
  );
}

export async function unlinkBookExternalReviews(
  config: ServerConfig,
  bookId: string,
  source: ExternalReviewSource,
): Promise<{ ok: boolean }> {
  const path =
    source === 'litres' ? apiBookPath(bookId, 'litres/link') : apiBookPath(bookId, 'fantlab/link');
  return apiJson<{ ok: boolean }>(config, path, {
    method: 'DELETE',
  });
}

export function fetchBookFantlab(
  config: ServerConfig,
  bookId: string,
  opts?: { page?: number; sort?: 'rating' | 'date'; refresh?: boolean; auto?: boolean },
): Promise<FantlabResponse> {
  return fetchBookExternalReviews(config, bookId, 'fantlab', opts);
}

export function linkBookFantlab(
  config: ServerConfig,
  bookId: string,
  workId: number,
  sort?: 'rating' | 'date',
): Promise<FantlabResponse> {
  return linkBookExternalReviews(config, bookId, 'fantlab', workId, sort);
}

export function unlinkBookFantlab(
  config: ServerConfig,
  bookId: string,
): Promise<{ ok: boolean }> {
  return unlinkBookExternalReviews(config, bookId, 'fantlab');
}

/**
 * Soft-fail GET JSON: empty on network/4xx/5xx, but rethrow 401/403 so callers
 * can run auth recovery instead of treating auth failure as "no data".
 */
async function softFetchJson<T>(
  config: ServerConfig,
  path: string,
  empty: T,
): Promise<T> {
  try {
    return await withTimeoutSignal(API_TIMEOUT_MS, undefined, async (signal) => {
      const res = await apiFetch(config, path, { signal });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          const text = await res.text().catch(() => '');
          throw new ApiError(messageFromErrorBody(text, res.status), res.status);
        }
        return empty;
      }
      try {
        return (await res.json()) as T;
      } catch {
        return empty;
      }
    });
  } catch (e: unknown) {
    if (isAuthError(e)) throw e;
    return empty;
  }
}

export async function fetchBookDetails(config: ServerConfig, bookId: string): Promise<BookDetailsResponse> {
  return softFetchJson(config, apiBookPath(bookId, 'details'), {} as BookDetailsResponse);
}

/** Полные метаданные книги с серии из INPX (getBookById + book_series). */
export async function fetchBookMeta(config: ServerConfig, bookId: string): Promise<InpxBookItem | null> {
  const data = await softFetchJson<InpxBookItem | null>(
    config,
    apiBookPath(bookId, 'meta'),
    null,
  );
  if (!data || typeof data !== 'object') return null;
  // Minimal shape check — avoid treating HTML error pages / empty objects as meta.
  if (!String((data as InpxBookItem).id ?? '').trim() && !String((data as InpxBookItem).title ?? '').trim()) {
    return null;
  }
  return data;
}

export interface BookPublishInfo {
  /** Year of the edition from FB2 `<publish-info>` (or `<title-info><date>`); null when unknown. */
  publishYear: number | null;
  isbn: string;
}

/**
 * `GET /api/books/:id/publish-info` (server 2.13+). The first call may read the FB2 from the archive;
 * older servers answer 404 → empty.
 */
export async function fetchBookPublishInfo(config: ServerConfig, bookId: string): Promise<BookPublishInfo> {
  const data = await softFetchJson<Partial<BookPublishInfo>>(config, apiBookPath(bookId, 'publish-info'), {});
  const year = Math.floor(Number(data?.publishYear) || 0);
  return {
    publishYear: year > 0 ? year : null,
    isbn: typeof data?.isbn === 'string' ? data.isbn.trim() : '',
  };
}

/** Подборка (curated list) in `GET /api/collections`. */
export interface ServerCollectionSummary {
  slug: string;
  title: string;
  description: string;
  source: string;
  sourceUrl: string;
  total: number;
  found: number;
  /** The server is still matching the list against the catalog. */
  matching: boolean;
  previewBookIds: string[];
  /** Pinned to this user's home page (1|0); missing for anonymous access. */
  onHome?: number;
}

export interface ServerCollectionItem {
  position: number;
  author: string;
  title: string;
  year: number | null;
  note: string;
  /** Catalog book, or null when the library does not have it. */
  book: InpxBookItem | null;
  read: boolean;
}

export interface ServerCollectionDetail extends Omit<ServerCollectionSummary, 'previewBookIds'> {
  read: number;
  items: ServerCollectionItem[];
}

/** `GET /api/collections` (server 2.13+); older servers → []. */
export async function fetchCollections(config: ServerConfig): Promise<ServerCollectionSummary[]> {
  const data = await softFetchJson<{ items?: ServerCollectionSummary[] }>(config, '/api/collections', {});
  return Array.isArray(data?.items) ? data.items.filter((c) => c && typeof c.slug === 'string') : [];
}

/** «На главной» for a collection, like `setShelfOnHomeApi`: `POST /api/collections/:slug/home { on }`. */
export async function setCollectionOnHomeApi(config: ServerConfig, slug: string, on: boolean): Promise<boolean> {
  const data = await apiPostJson<{ onHome?: number }>(config, `/api/collections/${encodeURIComponent(slug)}/home`, { on });
  return Number(data.onHome) === 1;
}

/** `GET /api/collections/:slug` → the list in order; null when missing / disabled / old server. */
export async function fetchCollection(config: ServerConfig, slug: string): Promise<ServerCollectionDetail | null> {
  const data = await apiJson<ServerCollectionDetail>(config, `/api/collections/${encodeURIComponent(slug)}`);
  if (!data || !Array.isArray(data.items)) return null;
  return data;
}

export async function downloadBookBinary(
  config: ServerConfig,
  bookId: string,
  onProgress?: (loaded: number, total: number) => void,
  opts?: { signal?: AbortSignal; format?: string | null },
): Promise<ArrayBuffer> {
  return withServerBusyRetry(() => downloadBookBinaryOnce(config, bookId, onProgress, opts), opts?.signal);
}

async function downloadBookBinaryOnce(
  config: ServerConfig,
  bookId: string,
  onProgress?: (loaded: number, total: number) => void,
  opts?: { signal?: AbortSignal; format?: string | null },
): Promise<ArrayBuffer> {
  // Timeout covers connect + headers only; body transfer can be long and uses caller signal.
  const headerController = new AbortController();
  const headerTimer = setTimeout(() => headerController.abort(), API_TIMEOUT_MS);
  const onCallerAbort = () => headerController.abort();
  opts?.signal?.addEventListener('abort', onCallerAbort);
  let res: Response;
  try {
    const path = opts?.format
      ? `${downloadBookPath(bookId)}?format=${encodeURIComponent(opts.format)}`
      : apiBookPath(bookId, 'content');
    res = await apiFetch(config, path, {
      headers: { Accept: '*/*' },
      signal: headerController.signal,
    });
  } catch (e: unknown) {
    if (headerController.signal.aborted && !opts?.signal?.aborted) {
      throw new Error(t('inpxClient.timeoutTheServerDidNot', { n: Math.round(API_TIMEOUT_MS / 1000) }));
    }
    throw e;
  } finally {
    clearTimeout(headerTimer);
    opts?.signal?.removeEventListener('abort', onCallerAbort);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ApiError(
      t('inpxClient.download', { p: messageFromErrorBody(detail, res.status) }),
      res.status,
    );
  }
  const totalHeader = res.headers.get('content-length');
  const total = totalHeader ? Number(totalHeader) : 0;
  const body = res.body;
  if (!body || !onProgress) return res.arrayBuffer();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    while (true) {
      if (opts?.signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new DOMException('Aborted', 'AbortError');
      }
      // Idle-сторож: зависший сокет посреди тела (WebView держит соединение)
      // без этого не даёт ни прогресса, ни ошибки — загрузка висит вечно.
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const idleTimeout = new Promise<never>((_, reject) => {
        idleTimer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new Error(t('inpxClient.theDownloadStalledTheServer')));
        }, DOWNLOAD_IDLE_TIMEOUT_MS);
      });
      const { done, value } = await Promise.race([reader.read(), idleTimeout]).finally(() => {
        if (idleTimer !== undefined) clearTimeout(idleTimer);
      });
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      onProgress(loaded, total || loaded);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  chunks.length = 0;
  return out.buffer;
}

/** `cover-thumb` path; on E-Ink asks for the double-size thumb (server `?hd=1`): ~300 ppi screens upscale the normal one. */
function coverApiPath(bookId: string, variant: 'thumb' | 'full'): string {
  if (variant === 'full') return apiBookPath(bookId, 'cover');
  const path = apiBookPath(bookId, 'cover-thumb');
  return isEinkDatasetActive() ? `${path}?hd=1` : path;
}

export function coverUrl(config: ServerConfig, bookId: string, variant: 'thumb' | 'full' = 'thumb'): string {
  const base = normalizeBaseUrl(config.url);
  return `${base}${coverApiPath(bookId, variant)}`;
}

export function displayCoverUrl(config: ServerConfig, bookId: string, variant: 'thumb' | 'full' = 'thumb'): string {
  if (isNativeApp()) {
    return coverUrl(config, bookId, variant);
  }
  return `/api/proxy?url=${encodeURIComponent(coverUrl(config, bookId, variant))}`;
}

export async function fetchCoverBlob(
  config: ServerConfig,
  bookId: string,
  variant: 'thumb' | 'full' = 'thumb'
): Promise<Blob | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const res = await apiFetch(config, coverApiPath(bookId, variant), {
      headers: { Accept: 'image/*' },
      signal: controller.signal,
    });
    if (!res.ok) {
      if (res.status === 404) return null;
      if (res.status === 401 || res.status === 403) {
        const text = await res.text().catch(() => '');
        throw new ApiError(messageFromErrorBody(text, res.status), res.status);
      }
      return null;
    }
    return await res.blob();
  } catch (e: unknown) {
    if (isAuthError(e)) throw e;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function bookContentUrl(config: ServerConfig, bookId: string): string {
  const base = normalizeBaseUrl(config.url);
  return `${base}${apiBookPath(bookId, 'content')}`;
}

/**
 * Both endpoints include server-side manual FB2/EPUB edits on new downloads.
 * URL of the file to save on disk: the reader's source (`/content`) or, with a format from
 * the account «Формат скачивания», the server-converted file (`/download/:id?format=`).
 */
export function bookFileDownloadUrl(config: ServerConfig, bookId: string, format?: string | null): string {
  if (!format) return bookContentUrl(config, bookId);
  const base = normalizeBaseUrl(config.url);
  return `${base}${downloadBookPath(bookId)}?format=${encodeURIComponent(format)}`;
}

/** Одно ФИО: «Фамилия, Имя, Отчество» → «Фамилия Имя Отчество». */
function capitalizeNamePart(part: string): string {
  const trimmed = part.trim();
  if (!trimmed) return '';
  return trimmed
    .split(/([-\s]+)/g)
    .map((seg) => {
      if (/^[-\s]+$/.test(seg)) return seg;
      if (!seg) return seg;
      return seg.charAt(0).toLocaleUpperCase('ru-RU') + seg.slice(1).toLocaleLowerCase('ru-RU');
    })
    .join('');
}

export function formatSingleAuthorName(value = ''): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return capitalizeNamePart(raw.replace(/,/g, ' '));
  return parts.map(capitalizeNamePart).join(' ');
}

/** Каноническое имя из БД + опциональный display_name с сервера. */
export function displayAuthorName(canonical = '', displayName?: string): string {
  const fromDisplay = displayName?.trim();
  if (fromDisplay) return formatSingleAuthorName(fromDisplay) || fromDisplay;
  return formatSingleAuthorName(canonical) || canonical;
}

/** Строка authors из INPX: несколько авторов через «:», части ФИО через запятую. */
export function formatAuthorLabel(value = ''): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const authors = raw
    .split(':')
    .map((author) => formatSingleAuthorName(author))
    .filter(Boolean);
  if (!authors.length) return raw;
  const head = authors.slice(0, 3).join(', ');
  return authors.length > 3 ? t('inpxClient.andMore', { head, p: authors.length - 3 }) : head;
}

/** Separate people for author pages. INPX joins people with `:`, not a comma. */
export function authorNamesFromItem(
  item: Pick<InpxBookItem, 'authors' | 'authorsList'>,
): string[] {
  const list = item.authorsList?.length
    ? item.authorsList
    : String(item.authors || '').split(':');
  const names = list.map((author) => formatSingleAuthorName(author)).filter(Boolean);
  return [...new Set(names)].slice(0, 4);
}

/**
 * Names to pass to `/api/facet-books?facet=authors`.
 * A joined display line ("А, Б") is not an author key.
 */
export function authorFacetNames(book: { author?: string; authors?: string[] }): string[] {
  const listed = (book.authors || []).map((name) => name.trim()).filter(Boolean);
  if (listed.length) return listed.slice(0, 2);
  const raw = (book.author || '').trim();
  if (!raw || raw === 'Неизвестный автор' || raw === t('common.unknownAuthor')) return [];
  return raw
    .split(/,\s+/)
    .map((part) => part.replace(/\s+и ещё \d+$/u, '').trim())
    .filter((part) => part && !/^и ещё \d+$/u.test(part))
    .slice(0, 2);
}

export function formatAuthorsFromItem(
  item: Pick<InpxBookItem, 'authors' | 'authorsList' | 'authorsDisplay'>
): string {
  if (item.authorsDisplay?.trim()) return item.authorsDisplay.trim();
  if (item.authorsList?.length) {
    const authors = item.authorsList.map((author) => formatSingleAuthorName(author)).filter(Boolean);
    if (authors.length) {
      const head = authors.slice(0, 3).join(', ');
      return authors.length > 3 ? t('inpxClient.andMore', { head, p: authors.length - 3 }) : head;
    }
  }
  return formatAuthorLabel(item.authors || '') || t('common.unknownAuthor');
}

function parseSeriesNo(value: unknown): number | undefined {
  if (value == null) return undefined;
  // INPX keeps unnumbered/odd volume labels verbatim: "1.5" (decimal), "0" (prequel) and
  // ranges like "1-2". Order by the first number of a range instead of dropping the volume.
  const raw = String(value).trim().replace(',', '.');
  if (!raw) return undefined;
  const match = raw.match(/^\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const n = Number(match[0]);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Display label for volume number (keeps non-numeric INPX values like "1-2"). */
export function formatSeriesVolumeLabel(value: unknown): string {
  if (value == null) return '';
  const s = String(value).trim();
  return s;
}

export function pickSeriesFromItem(
  item: Pick<InpxBookItem, 'series' | 'seriesNo' | 'seriesList'>,
  preferredSeries?: string,
): { series?: string; seriesDisplay?: string; seriesNo?: number; seriesNoLabel?: string } {
  const prefer = preferredSeries?.trim();
  if (prefer && Array.isArray(item.seriesList)) {
    const match = item.seriesList.find(
      (s) => s.name === prefer || s.displayName === prefer,
    );
    if (match?.name?.trim()) {
      return {
        series: match.name.trim(),
        seriesDisplay: match.displayName?.trim() || undefined,
        seriesNo: parseSeriesNo(match.seriesNo),
        seriesNoLabel: formatSeriesVolumeLabel(match.seriesNo),
      };
    }
  }
  if (item.series?.trim()) {
    const same = item.seriesList?.find((s) => s.name?.trim().toLowerCase() === item.series!.trim().toLowerCase());
    return {
      series: item.series.trim(),
      seriesDisplay: same?.displayName?.trim() || undefined,
      seriesNo: parseSeriesNo(item.seriesNo),
      seriesNoLabel: formatSeriesVolumeLabel(item.seriesNo),
    };
  }
  const first = item.seriesList?.[0];
  if (first?.name?.trim()) {
    return {
      series: first.name.trim(),
      seriesDisplay: first.displayName?.trim() || undefined,
      seriesNo: parseSeriesNo(first.seriesNo),
      seriesNoLabel: formatSeriesVolumeLabel(first.seriesNo),
    };
  }
  return {};
}

/**
 * INPX `libRate` → 1..5 stars for cover ribbon.
 * Server badge: `Math.floor` + clamp 0..5 (`public/app.js` renderCoverRatingBadgeHtml).
 * Values > 5 treated as legacy 0..100 (e.g. 80 → 4).
 */
export function starsFromLibRate(libRate: unknown): number | undefined {
  const n = Number(libRate);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  if (n <= 5) return Math.min(5, Math.max(1, Math.floor(n)));
  return Math.min(5, Math.max(1, Math.round(n / 20)));
}

export function mapServerBook(
  item: InpxBookItem,
  config: ServerConfig,
  opts?: { preferredSeries?: string },
) {
  const author = formatAuthorsFromItem(item);
  const authors = authorNamesFromItem(item);
  const genreParts = bookGenreLabels(item);
  const { series, seriesDisplay, seriesNo, seriesNoLabel } = pickSeriesFromItem(item, opts?.preferredSeries);
  const rawRate = item.libRate ?? (item as { lib_rate?: unknown }).lib_rate;
  return {
    id: toLocalBookId(item.id),
    ...(item.readAt ? { readAt: item.readAt } : {}),
    editionCount: item.editionCount,
    sentToEreader: item.sentToEreader,
    title: item.title,
    workTitles: item.workTitles,
    author,
    authors: authors.length ? authors : undefined,
    genre: genreParts[0] || t('common.genreOther'),
    subgenre: genreParts[1] || t('common.genreMisc'),
    genresDisplay: genreParts.length ? genreParts : undefined,
    genreCodes: String(item.genres || '')
      .split(/[:,]/)
      .map((code) => code.trim().toLowerCase())
      .filter(Boolean),
    series,
    seriesDisplay,
    seriesNo,
    seriesNoLabel: seriesNoLabel || (seriesNo != null ? String(seriesNo) : undefined),
    ext: (item.ext || 'fb2').replace(/^\./, ''),
    size: item.size,
    downloadFormats: normalizeDownloadFormats(item.downloadFormats),
    description: item.annotation,
    rating: starsFromLibRate(rawRate),
    date: item.date,
    year: Number(String(item.date || '').match(/\b(18|19|20)\d{2}\b/)?.[0]) || undefined,
    lang: item.lang?.trim() || undefined,
    coverUrl: displayCoverUrl(config, item.id),
    contentUrl: bookContentUrl(config, item.id),
    readProgress: item.readProgress != null ? Math.round(Number(item.readProgress)) : undefined,
    ...coverTonesFromItem(item),
  };
}

const COVER_COLOR_RE = /^#[0-9a-f]{6}$/i;
const COVER_LQIP_RE = /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/;

/** Only well-formed tones reach the UI (they end up in inline styles). */
export function coverTonesFromItem(item: Pick<InpxBookItem, 'coverColor' | 'coverLqip'>): { coverColor?: string; coverLqip?: string } {
  const out: { coverColor?: string; coverLqip?: string } = {};
  if (COVER_COLOR_RE.test(String(item.coverColor || ''))) out.coverColor = String(item.coverColor);
  if (COVER_LQIP_RE.test(String(item.coverLqip || ''))) out.coverLqip = String(item.coverLqip);
  return out;
}

export interface DeviceTokenExchange {
  deviceToken: string;
  deviceTokenId: string;
  deviceName: string;
}

export async function exchangeDeviceToken(
  config: ServerConfig,
  deviceName = 'INPX Reader',
): Promise<DeviceTokenExchange> {
  const res = await apiFetchWithTimeout(config, '/api/auth/device', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ deviceName }),
  });
  if (!res.ok) {
    throw new Error(t('inpxClient.couldNotGetADevice', { status: res.status }));
  }
  const data = await res.json() as { ok?: boolean; token?: string; tokenId?: string; deviceName?: string };
  if (!data.token || !data.tokenId) {
    throw new Error(t('inpxClient.theServerDidNotReturn'));
  }
  return {
    deviceToken: data.token,
    deviceTokenId: data.tokenId,
    deviceName: data.deviceName || deviceName,
  };
}

export async function revokeDeviceToken(config: ServerConfig, tokenId: string): Promise<void> {
  const id = tokenId.trim();
  if (!id) return;
  const res = await apiFetchWithTimeout(config, `/api/auth/device/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(t('inpxClient.couldNotRevokeTheDevice', { status: res.status }));
  }
}

export interface AppPairingPayload {
  type: 'inpx-pair';
  v: number;
  url: string;
  code: string;
  user?: string;
}

export interface AppPairingRedeemResult {
  serverUrl: string;
  username: string;
  deviceToken: string;
  deviceTokenId: string;
  deviceName: string;
}

export function parsePairingQrPayload(raw: string): AppPairingPayload {
  const text = String(raw || '').trim();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(t('inpxClient.theQrCodeDoesNot'));
  }
  if (!data || typeof data !== 'object') {
    throw new Error(t('inpxClient.theQrCodeDoesNot'));
  }
  const obj = data as Record<string, unknown>;
  if (obj.type !== 'inpx-pair') {
    throw new Error(t('inpxClient.theQrCodeDoesNot'));
  }
  const url = String(obj.url || '').trim();
  const code = String(obj.code || '').trim();
  if (!url || !code) {
    throw new Error(t('inpxClient.theQrCodeHasNo'));
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    const proto = url.split('://', 1)[0]!.toLowerCase();
    if (proto !== 'http' && proto !== 'https') {
      throw new Error(t('inpxClient.theQrCodeHasAn'));
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[a-z0-9.-]+:\d+/i.test(url)) {
    throw new Error(t('inpxClient.theQrCodeHasAn'));
  }
  const normalized = normalizeBaseUrl(url);
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(t('inpxClient.theQrCodeHasAn'));
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(t('inpxClient.theQrCodeHasAn'));
  }
  if (!parsed.hostname) {
    throw new Error(t('inpxClient.theQrCodeHasAn'));
  }
  return {
    type: 'inpx-pair',
    v: Number(obj.v) || 1,
    url: normalized,
    code,
    user: obj.user != null ? String(obj.user) : undefined,
  };
}

export async function redeemPairingCode(
  serverUrl: string,
  code: string,
  deviceName = 'INPX Reader',
): Promise<AppPairingRedeemResult> {
  const base = normalizeBaseUrl(serverUrl);
  if (!base) {
    throw new Error(t('inpxClient.noServerInQr'));
  }
  if (isNativeApp() && /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(serverUrl.trim())) {
    throw new Error(t('inpxClient.localhostQr'));
  }

  const fullUrl = `${base}/api/auth/pairing/redeem`;
  const init: RequestInit = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Accept-Language': getLocale(),
      'Content-Type': 'application/json',
      'X-Request-ID': getDebugRequestId(),
    },
    body: JSON.stringify({ code, deviceName }),
  };

  let res: Response;
  let data: {
    ok?: boolean;
    error?: string;
    code?: string;
    serverUrl?: string;
    username?: string;
    deviceToken?: string;
    deviceTokenId?: string;
    deviceName?: string;
  };
  try {
    ({ res, data } = await withTimeoutSignal(CONNECTION_TIMEOUT_MS, undefined, async (signal) => {
      const response = isNativeApp()
        ? await fetch(fullUrl, { ...init, signal })
        : await fetch(`/api/proxy?url=${encodeURIComponent(fullUrl)}`, {
            ...init,
            signal,
          });
      const body = await response.json().catch(() => ({})) as typeof data;
      return { res: response, data: body };
    }));
  } catch (e: unknown) {
    if (e instanceof Error && e.message.startsWith('Timeout:')) throw e;
    if (isUnreachableServerError(e)) {
      throw new Error(t('inpxClient.noConnectionQr', { base }));
    }
    throw e instanceof Error ? e : new Error(String(e));
  }

  if (!res.ok || !data.ok) {
    if (data.code === 'PAIRING_INVALID' || res.status === 400) {
      throw new Error(data.error || t('inpxClient.theCodeIsInvalidOr'));
    }
    if (res.status === 429) {
      throw new Error(data.error || t('inpxClient.tooManyAttemptsTryAgain'));
    }
    throw new Error(data.error || t('inpxClient.couldNotSignInWith', { status: res.status }));
  }
  if (!data.deviceToken || !data.deviceTokenId || !data.username) {
    throw new Error(t('inpxClient.theServerDidNotReturn'));
  }
  // serverUrl из ответа принимаем только с того же origin, куда отправили код:
  // на http:// (LAN) MITM мог бы подменить адрес и собирать device token дальше.
  let redeemedUrl = base;
  if (data.serverUrl) {
    const candidate = normalizeBaseUrl(data.serverUrl);
    try {
      if (new URL(candidate).origin === new URL(base).origin) {
        redeemedUrl = candidate;
      }
    } catch {
      /* невалидный serverUrl — остаёмся на base */
    }
  }
  return {
    serverUrl: redeemedUrl,
    username: data.username,
    deviceToken: data.deviceToken,
    deviceTokenId: data.deviceTokenId,
    deviceName: data.deviceName || deviceName,
  };
}
