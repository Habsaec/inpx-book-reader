import {
  fetchBookMeta,
  fetchFacetBooks,
  mapServerBook,
  pickSeriesFromItem,
  type InpxBookItem,
} from './inpxClient';
import type { Book, ServerConfig } from '../types';

export interface SeriesTrackItem {
  id: string;
  title: string;
  seriesNo?: number;
  book: Book;
}

export interface NextInSeriesResult {
  seriesName: string;
  seriesDisplayName: string;
  current: Book;
  next: Book;
  track: SeriesTrackItem[];
}

export async function fetchAllSeriesBooks(
  config: ServerConfig,
  seriesName: string,
  author?: string,
): Promise<InpxBookItem[]> {
  const all: InpxBookItem[] = [];
  let page = 1;
  let total = Infinity;
  while (all.length < total && page <= 40) {
    const data = await fetchFacetBooks(config, 'series', seriesName, page, {
      sort: 'series',
      author,
      includeRead: true,
    });
    total = data.total ?? all.length + data.items.length;
    all.push(...data.items);
    if (data.items.length === 0) break;
    page += 1;
  }
  return all;
}

export async function loadSeriesTrack(
  config: ServerConfig,
  seriesName: string,
  author?: string,
): Promise<SeriesTrackItem[]> {
  const items = await fetchAllSeriesBooks(config, seriesName, author);
  return buildSeriesTrack(items, config);
}

export function buildSeriesTrack(
  items: InpxBookItem[],
  config: ServerConfig,
): SeriesTrackItem[] {
  return items.map((item) => {
    const book = mapServerBook(item, config);
    const { seriesNo } = pickSeriesFromItem(item);
    return {
      id: item.id,
      title: item.title,
      seriesNo: seriesNo ?? book.seriesNo,
      book,
    };
  });
}

/**
 * Series names collide across authors. Try the hint, then each listed author,
 * and only then the unscoped series — stop at the first list that contains this book.
 */
async function seriesBooksContainingBook(
  config: ServerConfig,
  series: string,
  bookId: string,
  authorHint: string | undefined,
  authors: string[] | undefined,
): Promise<InpxBookItem[] | null> {
  const candidates: string[] = [];
  const hint = authorHint?.trim() || '';
  if (hint) candidates.push(hint);
  for (const name of authors || []) {
    const trimmed = name.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  }
  candidates.push('');
  for (const author of candidates) {
    const items = await fetchAllSeriesBooks(config, series, author || undefined);
    if (items.some((item) => item.id === bookId)) return items;
  }
  return null;
}

/**
 * Resolve the next unread volume in the same series after `bookId`.
 * Uses GET /api/books/:id/meta + GET /api/facet-books?facet=series&sort=series.
 */
export async function resolveNextInSeries(
  config: ServerConfig,
  bookId: string,
  readIds: Set<string> | string[],
  opts?: { author?: string; treatCurrentAsRead?: boolean },
): Promise<NextInSeriesResult | null> {
  const readSet = readIds instanceof Set ? readIds : new Set(readIds);
  const meta = await fetchBookMeta(config, bookId);
  if (!meta) return null;

  const { series, seriesNo } = pickSeriesFromItem(meta);
  if (!series) return null;

  const displayName =
    meta.seriesList?.[0]?.displayName?.trim() ||
    meta.series?.trim() ||
    series;

  const items = await seriesBooksContainingBook(config, series, bookId, opts?.author, meta.authorsList);
  if (!items || items.length === 0) return null;

  const track = buildSeriesTrack(items, config);
  const idx = items.findIndex((b) => b.id === bookId);
  if (idx < 0) {
    // Fallback: find by seriesNo order
    const sorted = [...items].sort((a, b) => {
      const na = pickSeriesFromItem(a).seriesNo ?? 0;
      const nb = pickSeriesFromItem(b).seriesNo ?? 0;
      return na - nb;
    });
    const curIdx = sorted.findIndex((b) => b.id === bookId);
    const start = curIdx >= 0 ? curIdx + 1 : 0;
    for (let i = start; i < sorted.length; i++) {
      const candidate = sorted[i];
      if (opts?.treatCurrentAsRead && candidate.id === bookId) continue;
      if (!readSet.has(candidate.id) && candidate.id !== bookId) {
        return {
          seriesName: series,
          seriesDisplayName: displayName,
          current: mapServerBook(meta, config),
          next: mapServerBook(candidate, config),
          track: buildSeriesTrack(sorted, config),
        };
      }
    }
    return null;
  }

  for (let i = idx + 1; i < items.length; i++) {
    const candidate = items[i];
    if (!readSet.has(candidate.id)) {
      return {
        seriesName: series,
        seriesDisplayName: displayName,
        current: mapServerBook(meta, config),
        next: mapServerBook(candidate, config),
        track,
      };
    }
  }

  // If seriesNo suggests a later volume not ordered after current id:
  if (seriesNo != null) {
    for (const candidate of items) {
      if (candidate.id === bookId) continue;
      const n = pickSeriesFromItem(candidate).seriesNo;
      if (n != null && n > seriesNo && !readSet.has(candidate.id)) {
        return {
          seriesName: series,
          seriesDisplayName: displayName,
          current: mapServerBook(meta, config),
          next: mapServerBook(candidate, config),
          track,
        };
      }
    }
  }

  return null;
}

/**
 * Offline fallback: resolve the next unread volume in the same series solely from
 * books already downloaded on the device (e.g. prefetched over Wi-Fi at 80%).
 */
export function resolveLocalNextInSeries(
  bookId: string,
  downloadedBooks: Book[],
  readIds: Set<string> | string[],
  opts?: { treatCurrentAsRead?: boolean },
): NextInSeriesResult | null {
  const onDisk = downloadedBooks.filter((b) => Boolean(b.localFileName?.trim()));
  const current = onDisk.find((b) => b.id === bookId) ?? downloadedBooks.find((b) => b.id === bookId);
  const seriesRaw = current?.series?.trim();
  if (!current || !seriesRaw) return null;

  const seriesKey = seriesRaw.toLowerCase();
  const readSet = readIds instanceof Set ? readIds : new Set(readIds);
  const inSeries = onDisk.filter((b) => b.series?.trim().toLowerCase() === seriesKey);
  if (inSeries.length < 2) return null;

  const currentAuthor = current.author?.trim().toLowerCase() || '';
  const sameAuthor = currentAuthor
    ? inSeries.filter((b) => b.id === bookId || (b.author?.trim().toLowerCase() || '') === currentAuthor)
    : inSeries;
  const pool = sameAuthor.length >= 2 ? sameAuthor : inSeries;

  const sorted = [...pool].sort((a, b) => {
    const na = a.seriesNo ?? Number.POSITIVE_INFINITY;
    const nb = b.seriesNo ?? Number.POSITIVE_INFINITY;
    if (na !== nb) return na - nb;
    return (a.title || '').localeCompare(b.title || '');
  });

  const track: SeriesTrackItem[] = sorted.map((book) => ({
    id: book.id,
    title: book.title,
    seriesNo: book.seriesNo,
    book,
  }));

  const curIdx = sorted.findIndex((b) => b.id === bookId);
  const curNo = current.seriesNo;
  const start = curIdx >= 0 ? curIdx + 1 : 0;

  for (let i = start; i < sorted.length; i += 1) {
    const candidate = sorted[i];
    if (candidate.id === bookId) continue;
    if (opts?.treatCurrentAsRead && candidate.id === bookId) continue;
    if (curNo != null && candidate.seriesNo != null && candidate.seriesNo <= curNo) continue;
    if (!readSet.has(candidate.id)) {
      return {
        seriesName: seriesRaw,
        seriesDisplayName: current.seriesDisplay?.trim() || seriesRaw,
        current,
        next: candidate,
        track,
      };
    }
  }

  return null;
}

/** Pure eligibility check for auto-prefetching the next volume in a series. */
export function shouldPrefetchNextInSeries(params: {
  mode: 'wifi' | 'always' | 'off';
  progressPercent: number;
  thresholdPercent: number;
  canReadOnline: boolean;
  hasStorageDirectory: boolean;
  isNative: boolean;
  networkTransport: 'wifi' | 'cellular' | 'other' | 'none';
  nextBookId: string | null | undefined;
  alreadyDownloaded: boolean;
  alreadyInFlight: boolean;
  alreadyAttempted: boolean;
}): boolean {
  if (params.mode === 'off') return false;
  if (!params.nextBookId) return false;
  if (!params.canReadOnline || !params.hasStorageDirectory) return false;
  if (params.alreadyDownloaded || params.alreadyInFlight || params.alreadyAttempted) return false;
  if (!(params.progressPercent >= params.thresholdPercent)) return false;
  if (params.mode === 'wifi' && params.isNative && params.networkTransport !== 'wifi') {
    return false;
  }
  return true;
}
