import { afterEach, describe, expect, it, vi } from 'vitest';
import * as inpxClient from '../inpxClient';
import {
  fetchAllSeriesBooks,
  resolveLocalNextInSeries,
  shouldPrefetchNextInSeries,
} from '../seriesNavigation';
import type { Book } from '../../types';

describe('fetchAllSeriesBooks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requests includeRead: true so read books still resolve series navigation', async () => {
    const spy = vi.spyOn(inpxClient, 'fetchFacetBooks').mockResolvedValue({
      items: [
        {
          id: 'book-1',
          title: 'Book 1',
          authors: 'Author',
          genres: 'sf',
          series: 'Cycle',
          seriesNo: '1',
          ext: 'fb2',
          lang: 'ru',
        },
        {
          id: 'book-2',
          title: 'Book 2',
          authors: 'Author',
          genres: 'sf',
          series: 'Cycle',
          seriesNo: '2',
          ext: 'fb2',
          lang: 'ru',
        },
      ],
      total: 2,
      page: 1,
      pageSize: 50,
    });

    const items = await fetchAllSeriesBooks(
      { url: 'https://example.test', username: 'u', password: 'p', connectionStatus: 'connected' },
      'Cycle',
      'Author',
    );

    expect(items).toHaveLength(2);
    expect(spy).toHaveBeenCalledWith(
      expect.anything(),
      'series',
      'Cycle',
      1,
      expect.objectContaining({ sort: 'series', author: 'Author', includeRead: true }),
    );
  });
});

describe('resolveLocalNextInSeries', () => {
  const mkBook = (overrides: Partial<Book> & { id: string; title: string }): Book => ({
    author: 'Иван Петров',
    ext: 'fb2',
    localFileName: `Petrov/${overrides.id}.fb2`,
    ...overrides,
  });

  it('resolves the next unread downloaded volume by seriesNo when offline', () => {
    const books: Book[] = [
      mkBook({ id: 'b1', title: 'Том 1', series: 'Хроники', seriesNo: 1 }),
      mkBook({ id: 'b3', title: 'Том 3', series: 'Хроники', seriesNo: 3 }),
      mkBook({ id: 'b2', title: 'Том 2', series: 'Хроники', seriesNo: 2 }),
    ];

    const res = resolveLocalNextInSeries('b1', books, new Set());
    expect(res?.next.id).toBe('b2');
    expect(res?.track.map((t) => t.id)).toEqual(['b1', 'b2', 'b3']);
  });

  it('skips already read volumes and books without localFileName', () => {
    const books: Book[] = [
      mkBook({ id: 'b1', title: 'Том 1', series: 'Хроники', seriesNo: 1 }),
      mkBook({ id: 'b2', title: 'Том 2', series: 'Хроники', seriesNo: 2 }),
      mkBook({ id: 'b3', title: 'Том 3', series: 'Хроники', seriesNo: 3, localFileName: '' }),
      mkBook({ id: 'b4', title: 'Том 4', series: 'Хроники', seriesNo: 4 }),
    ];

    const res = resolveLocalNextInSeries('b1', books, new Set(['b2']));
    expect(res?.next.id).toBe('b4');
  });

  it('keeps colliding series names isolated per author when possible', () => {
    const books: Book[] = [
      mkBook({ id: 'a1', title: 'Книга 1', author: 'Автор А', series: 'Охотник', seriesNo: 1 }),
      mkBook({ id: 'other2', title: 'Чужая 2', author: 'Автор Б', series: 'Охотник', seriesNo: 2 }),
      mkBook({ id: 'a2', title: 'Книга 2', author: 'Автор А', series: 'Охотник', seriesNo: 3 }),
    ];

    const res = resolveLocalNextInSeries('a1', books, []);
    expect(res?.next.id).toBe('a2');
  });
});

describe('shouldPrefetchNextInSeries', () => {
  const base = {
    mode: 'wifi' as const,
    progressPercent: 82,
    thresholdPercent: 80,
    canReadOnline: true,
    hasStorageDirectory: true,
    isNative: true,
    networkTransport: 'wifi' as const,
    nextBookId: 'vol-2',
    alreadyDownloaded: false,
    alreadyInFlight: false,
    alreadyAttempted: false,
  };

  it('prefetches on Wi-Fi once reading progress reaches 80%', () => {
    expect(shouldPrefetchNextInSeries(base)).toBe(true);
    expect(shouldPrefetchNextInSeries({ ...base, progressPercent: 79.9 })).toBe(false);
  });

  it('blocks cellular in wifi mode, allows cellular in always mode, and blocks off mode', () => {
    expect(shouldPrefetchNextInSeries({ ...base, networkTransport: 'cellular' })).toBe(false);
    expect(shouldPrefetchNextInSeries({ ...base, mode: 'always', networkTransport: 'none' })).toBe(false);
    expect(shouldPrefetchNextInSeries({ ...base, mode: 'always', networkTransport: 'cellular' })).toBe(true);
    expect(shouldPrefetchNextInSeries({ ...base, mode: 'off' })).toBe(false);
  });

  it('does not prefetch if already downloaded, in flight, or attempted', () => {
    expect(shouldPrefetchNextInSeries({ ...base, alreadyDownloaded: true })).toBe(false);
    expect(shouldPrefetchNextInSeries({ ...base, alreadyInFlight: true })).toBe(false);
    expect(shouldPrefetchNextInSeries({ ...base, alreadyAttempted: true })).toBe(false);
  });
});
