import { afterEach, describe, expect, it, vi } from 'vitest';
import * as inpxClient from '../inpxClient';
import { fetchAllSeriesBooks } from '../seriesNavigation';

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
