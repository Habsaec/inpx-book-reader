import {
  fetchBookMeta,
  fetchFacetBooks,
  formatSingleAuthorName,
  mapServerBook,
  pickSeriesFromItem,
  type InpxBookItem,
} from './inpxClient';
import { toLocalBookId } from './bookRef';
import { sameSeriesName } from './seriesLabel';
import type { Book, ServerConfig } from '../types';

function volumeKey(title: string, number: number | string | undefined): string {
  return JSON.stringify([String(number ?? '').trim(), title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()]);
}

function authorIdentityKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLocaleLowerCase('ru')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

function bookAuthorKeys(book: Pick<Book, 'author' | 'authors'>): Set<string> {
  const listed = (book.authors || []).map((name) => name.trim()).filter(Boolean);
  const names = listed.length
    ? listed
    : String(book.author || '')
        .split(':')
        .flatMap((chunk) => chunk.split(/,\s+/))
        .map((name) => name.replace(/\s+и ещё \d+$/u, '').trim())
        .filter((name) => name && !/^и ещё \d+$/u.test(name))
        .map((name) => formatSingleAuthorName(name));
  return new Set(names.map(authorIdentityKey).filter(Boolean));
}

function sharesAuthor(a: Set<string>, b: Set<string>): boolean {
  for (const key of a) if (b.has(key)) return true;
  return false;
}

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
      editions: 'all',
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
      id: book.id,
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
    if (items.some((item) => toLocalBookId(item.id) === bookId)) return items;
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
  bookId = toLocalBookId(bookId);
  const readSet = new Set(Array.from(readIds, toLocalBookId));
  const meta = await fetchBookMeta(config, bookId);
  if (!meta) return null;

  const { series } = pickSeriesFromItem(meta);
  if (!series) return null;

  const displayName =
    meta.seriesList?.[0]?.displayName?.trim() ||
    meta.series?.trim() ||
    series;

  const items = await seriesBooksContainingBook(config, series, bookId, opts?.author, meta.authorsList);
  if (!items || items.length === 0) return null;

  const volumes = new Map<string, { first: InpxBookItem; ids: string[] }>();
  for (const item of items) {
    const number = pickSeriesFromItem(item, series).seriesNoLabel;
    const key = volumeKey(item.title, number);
    const id = toLocalBookId(item.id);
    const volume = volumes.get(key);
    if (volume) volume.ids.push(id);
    else volumes.set(key, { first: item, ids: [id] });
  }
  const ordered = [...volumes.values()];
  const currentIndex = ordered.findIndex(({ ids }) => ids.includes(bookId));
  if (currentIndex < 0) return null;
  const next = ordered.slice(currentIndex + 1).find(({ ids }) => !ids.some(id => readSet.has(id)));
  if (!next) return null;
  return {
    seriesName: series,
    seriesDisplayName: displayName,
    current: mapServerBook(meta, config),
    next: mapServerBook(next.first, config),
    track: buildSeriesTrack(ordered.map(({ first, ids }) => ids.includes(bookId) ? meta : first), config),
  };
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

  const readSet = readIds instanceof Set ? readIds : new Set(readIds);
  const inSeries = onDisk.filter((b) => sameSeriesName(b.series, seriesRaw));
  if (inSeries.length < 2) return null;

  // Colliding series names belong to different authors. Never widen a known author's
  // one downloaded volume to the whole series just because only one volume is on disk;
  // co-authored volumes stay compatible when they share at least one author.
  const currentAuthors = bookAuthorKeys(current);
  const pool = currentAuthors.size
    ? inSeries.filter((b) => b.id === bookId || sharesAuthor(currentAuthors, bookAuthorKeys(b)))
    : inSeries;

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

  const keys = new Map(sorted.map(book => [book.id, volumeKey(book.title, book.seriesNoLabel ?? book.seriesNo)]));
  const skippedVolumes = new Set(sorted.filter(book => readSet.has(book.id)).map(book => keys.get(book.id)));
  skippedVolumes.add(volumeKey(current.title, current.seriesNoLabel ?? current.seriesNo));
  const curIdx = sorted.findIndex((b) => b.id === bookId);
  const curNo = current.seriesNo;
  const start = curIdx >= 0 ? curIdx + 1 : 0;

  for (let i = start; i < sorted.length; i += 1) {
    const candidate = sorted[i];
    if (candidate.id === bookId || skippedVolumes.has(keys.get(candidate.id))) continue;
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
  if (params.mode === 'off' || (params.isNative && params.networkTransport === 'none')) return false;
  if (!params.nextBookId) return false;
  if (!params.canReadOnline || !params.hasStorageDirectory) return false;
  if (params.alreadyDownloaded || params.alreadyInFlight || params.alreadyAttempted) return false;
  if (!(params.progressPercent >= params.thresholdPercent)) return false;
  if (params.mode === 'wifi' && params.isNative && params.networkTransport !== 'wifi') {
    return false;
  }
  return true;
}
