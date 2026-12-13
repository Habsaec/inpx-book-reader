import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchYearReview, fetchSentBooks, fetchDownloadedBooks, sendToEreader, fetchEreaderOptions } from '../inpxClient';
import type { ServerConfig } from '../../types';

const config: ServerConfig = {
  url: 'http://192.168.1.10:8080/',
  username: 'user',
  password: 'pass',
  connectionStatus: 'connected',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('e-reader delivery', () => {
  it('uses the safe book path and does not send while loading formats', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(decodeURIComponent(String(input)));
      return json({ formats: ['epub2'], email: 'reader@example.org', ok: true });
    }));
    expect((await fetchEreaderOptions(config, 'a\0b')).formats).toEqual(['epub2']);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/api/ereader-email?bookId=');
    await sendToEreader(config, 'a\0b', 'epub2');
    expect(urls[1]).toContain('/api/send-to-ereader/b64/YQBi');
  });

  it('requests a fresh page of history without reading aggregates', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      expect(decodeURIComponent(String(input))).toContain('year=all&sentOnly=1&sentPage=2');
      return json({ sent: { page: 2, count: 31, pages: 2, items: [{ id: 'b', title: 'Volume 31' }] } });
    }));
    const history = await fetchSentBooks(config, 2);
    expect(history?.items[0].title).toBe('Volume 31');
  });

  it('requests the downloaded history from its own page parameter', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      expect(decodeURIComponent(String(input))).toContain('year=all&downloadedOnly=1&downloadedPage=2');
      return json({ downloaded: { page: 2, count: 31, pages: 2, items: [{ id: 'd', title: 'Downloaded 31' }] } });
    }));
    const history = await fetchDownloadedBooks(config, 2);
    expect(history?.items[0].title).toBe('Downloaded 31');
  });
});

describe('year review API', () => {
  it('asks for the year and normalizes books, months and tones', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(decodeURIComponent(String(input)));
      return json({
        year: 2025, total: 2, goal: 10, byMonth: [0, 2], busiestMonth: 2,
        first: { id: '6:1', title: 'A', authors: 'X,Y', coverColor: '#112233', coverLqip: 'javascript:x' },
        last: { id: '6:2', title: 'B', authors: '' },
        favorite: null,
        covers: [{ id: '6:2', title: 'B' }, { nope: true }],
        topAuthors: [{ name: 'x', count: 2 }], topGenres: [], topSeries: [],
        ratedCount: 0, averageRating: null, years: [2025, '2023'],
      });
    }));
    const r = await fetchYearReview(config, 2025);
    expect(urls.some((u) => u.includes('/api/reading-stats/year?year=2025'))).toBe(true);
    expect(r?.byMonth).toHaveLength(12);
    expect(r?.byMonth[1]).toBe(2);
    expect(r?.first?.coverColor).toBe('#112233');
    expect(r?.first?.coverLqip).toBeUndefined();
    expect(r?.covers).toHaveLength(1);
    expect(r?.years).toEqual([2025, 2023]);
  });

  it('an older server (404) gives null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'not found' }, 404)));
    expect(await fetchYearReview(config)).toBeNull();
  });
});

describe('year review: all time', () => {
  it('asks for year=all and reads the per-year bars', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      expect(decodeURIComponent(String(input))).toContain('/api/reading-stats/year?year=all');
      return json({ year: 'all', allTime: true, total: 3, byMonth: null, byYear: [{ year: 2024, count: 1 }, { year: '2025', count: 2 }], busiestYear: 2025, covers: [], years: [2025, 2024] });
    }));
    const r = await vi.importActual<typeof import('../inpxClient')>('../inpxClient').then((m) => m.fetchYearReview(config, 'all'));
    expect(r?.allTime).toBe(true);
    expect(r?.year).toBe('all');
    expect(r?.byYear).toEqual([{ year: 2024, count: 1 }, { year: 2025, count: 2 }]);
    expect(r?.busiestYear).toBe(2025);
  });
});
