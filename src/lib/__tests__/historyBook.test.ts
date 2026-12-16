import { afterEach, describe, expect, it, vi } from 'vitest';
import * as inpxClient from '../inpxClient';
import type { YearReviewHistoryBook } from '../inpxClient';
import { resolveHistoryBook } from '../historyBook';
import type { ServerConfig } from '../../types';

const config: ServerConfig = {
  url: 'http://192.168.1.10:8080',
  username: 'user',
  password: 'pass',
  connectionStatus: 'connected',
};

const sentItem: YearReviewHistoryBook = {
  id: '1:21',
  title: 'Книга из истории',
  authors: 'Иванов,Иван',
  format: 'epub2',
  ext: 'fb2',
  series: 'Охотник · 1',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveHistoryBook', () => {
  it('hydrates an active history book with real catalog metadata', async () => {
    const spy = vi.spyOn(inpxClient, 'fetchBookMeta').mockResolvedValue({
      id: '1:21',
      title: 'Книга из истории',
      authors: 'Иванов,Иван',
      series: 'охотник',
      seriesNo: '2',
      seriesList: [{ name: 'охотник', displayName: 'Охотник', seriesNo: '2' }],
      ext: 'fb2',
      genres: 'sf',
    });

    const book = await resolveHistoryBook(config, sentItem);

    expect(spy).toHaveBeenCalledWith(config, '1:21');
    expect(book.series).toBe('охотник');
    expect(book.seriesDisplay).toBe('Охотник');
    expect(book.seriesNo).toBe(2);
    expect(book.ext).toBe('fb2');
  });

  it('falls back to the snapshot without treating its display series as canonical', async () => {
    vi.spyOn(inpxClient, 'fetchBookMeta').mockResolvedValue(null);
    const item = {
      ...sentItem,
      seriesNo: 1,
      seriesList: [{ name: 'Охотник', seriesNo: 1 }],
    } as YearReviewHistoryBook;

    const book = await resolveHistoryBook(config, item);

    expect(book.title).toBe('Книга из истории');
    expect(book.series).toBeUndefined();
    expect(book.seriesDisplay).toBeUndefined();
    expect(book.seriesNo).toBeUndefined();
    expect(book.ext).toBe('fb2');
  });

  it('keeps the sent delivery format display-only on the fallback path', async () => {
    vi.spyOn(inpxClient, 'fetchBookMeta').mockRejectedValue(new Error('auth unavailable'));

    const book = await resolveHistoryBook(config, { ...sentItem, ext: undefined, format: 'epub2' });

    expect(book.title).toBe('Книга из истории');
    expect(book.series).toBeUndefined();
    expect(book.ext).toBe('fb2');
  });
});
