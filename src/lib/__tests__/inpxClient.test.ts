import { describe, it, expect, vi } from 'vitest';
import {
  fetchProfile, fetchSeriesInfo, reportReadingTimeApi, fetchShelfInpxExport,
  normalizeBaseUrl,
  authHeader,
  formatAuthorLabel,
  formatAuthorsFromItem,
  authorFacetNames,
  pickSeriesFromItem,
  mapServerBook,
  starsFromLibRate,
  coverUrl,
  readerPosition,
  parseReaderPosition,
  isAppReaderPosition,
  isEpubCfiPosition,
  ApiError,
  isAuthError,
  parsePairingQrPayload,
  testConnection,
  fetchBookExternalReviews,
  linkBookExternalReviews,
  type InpxBookItem,
} from '../inpxClient';
import type { ServerConfig } from '../../types';

const baseConfig: ServerConfig = {
  url: 'http://192.168.1.10:8080/',
  username: 'user',
  password: 'pass',
  connectionStatus: 'connected',
};

it('keeps the plain series description and supports older servers', async () => {
  for (const description of ['First line\nSecond <b>line</b>', undefined]) {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      name: 'Saga', bookCount: 2, firstBookId: 'first', description,
    })));
    try {
      const info = await fetchSeriesInfo(baseConfig, 'Saga');
      expect(info?.description).toBe(description);
      expect(info?.firstBookId).toBe('first');
    } finally {
      vi.unstubAllGlobals();
    }
  }
});

describe('normalizeBaseUrl', () => {
  it('adds http for local hosts and strips trailing slash', () => {
    expect(normalizeBaseUrl('192.168.1.10:8080/')).toBe('http://192.168.1.10:8080');
  });

  it('removes /opds/v2 suffix', () => {
    expect(normalizeBaseUrl('https://lib.example/opds/v2')).toBe('https://lib.example');
  });

  it('strips userinfo, query and fragment (fetch rejects credentialed URLs)', () => {
    expect(normalizeBaseUrl('http://user:pass@192.168.1.10:3000/?x=1#f')).toBe('http://192.168.1.10:3000');
  });
});

describe('authHeader', () => {
  it('prefers basic auth when password is present even if device token exists', () => {
    const headers = authHeader({ ...baseConfig, deviceToken: 'dev-token-abc' });
    expect(headers.Authorization).toMatch(/^Basic /);
  });

  it('uses device token when password is absent', () => {
    const headers = authHeader({
      ...baseConfig,
      password: '',
      deviceToken: 'dev-token-abc',
    });
    expect(headers.Authorization).toBe('Bearer dev-token-abc');
  });

  it('returns basic auth when credentials present', () => {
    const headers = authHeader(baseConfig);
    expect(headers.Authorization).toMatch(/^Basic /);
  });

  it('trims username for basic auth', () => {
    const withSpaces = authHeader({ ...baseConfig, username: '  user  ' });
    const trimmed = authHeader(baseConfig);
    expect(withSpaces.Authorization).toBe(trimmed.Authorization);
  });

  it('returns empty object without credentials', () => {
    expect(authHeader({ url: 'http://localhost', connectionStatus: 'disconnected' })).toEqual({});
  });

  it('encodes long UTF-8 credentials without RangeError', () => {
    const longUser = 'ю'.repeat(100_000);
    const longPass = 'я'.repeat(100_000);
    expect(() => authHeader({ ...baseConfig, username: longUser, password: longPass })).not.toThrow();
    const headers = authHeader({ ...baseConfig, username: longUser, password: longPass });
    expect(headers.Authorization).toMatch(/^Basic /);
  });
});

describe('ApiError helpers', () => {
  it('isAuthError detects 401/403 ApiError', () => {
    expect(isAuthError(new ApiError('x', 401))).toBe(true);
    expect(isAuthError(new ApiError('x', 403))).toBe(true);
    expect(isAuthError(new ApiError('x', 500))).toBe(false);
    expect(isAuthError(new Error('HTTP 401'))).toBe(true);
    expect(isAuthError(new Error('HTTP 403 — forbidden'))).toBe(true);
    expect(isAuthError(new Error('HTTP 500'))).toBe(false);
  });
});

describe('idempotent deletes', () => {
  it('treats a 404 on an already removed row as success', async () => {
    const {
      deleteReaderBookmarkApi,
      deleteReaderAnnotationApi,
      deleteReadingHistoryApi,
      deleteServerShelf,
      deleteSmartShelf,
    } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    })));

    await expect(deleteReaderBookmarkApi(baseConfig, 'b1', 7)).resolves.toBeUndefined();
    await expect(deleteReaderAnnotationApi(baseConfig, 'b1', 7)).resolves.toBeUndefined();
    await expect(deleteReadingHistoryApi(baseConfig, 'b1')).resolves.toBeUndefined();
    await expect(deleteServerShelf(baseConfig, 7)).resolves.toBeUndefined();
    await expect(deleteSmartShelf(baseConfig, 7)).resolves.toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('still reports other DELETE failures', async () => {
    const { deleteReaderBookmarkApi } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'boom' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })));

    await expect(deleteReaderBookmarkApi(baseConfig, 'b1', 7)).rejects.toBeInstanceOf(ApiError);
    vi.unstubAllGlobals();
  });
});

describe('external review API', () => {
  it('requests candidate-only mode without auto-saving a link', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      calls.push(decodeURIComponent(String(input)));
      return new Response(JSON.stringify({ status: 'candidates', candidates: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));
    await fetchBookExternalReviews(baseConfig, 'b1', 'fantlab', { page: 1, sort: 'date', auto: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/api/books/b1/fantlab?');
    expect(calls[0]).toContain('sort=date');
    expect(calls[0]).toContain('auto=0');
    expect(calls[0]).not.toContain('page=1');
    vi.unstubAllGlobals();
  });

  it('sends the chosen sort when linking a candidate', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: decodeURIComponent(String(input)), body: init?.body == null ? undefined : String(init.body) });
      return new Response(JSON.stringify({
        status: 'linked',
        work: { workId: 601 },
        reviews: { page: 1, pageSize: 15, totalCount: 1, hasMore: false, sort: 'date', items: [] },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    const linked = await linkBookExternalReviews(baseConfig, 'b1', 'litres', 601, 'date');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/api/books/b1/litres/link');
    expect(JSON.parse(calls[0].body || '{}')).toEqual({ workId: 601, sort: 'date' });
    expect(linked.status === 'linked' && linked.reviews.sort).toBe('date');
    vi.unstubAllGlobals();
  });
});

describe('server book aliases', () => {
  it('maps a local id before adding or removing a book on a server shelf', async () => {
    const { setServerBookAliases } = await import('../bookRef');
    const { addBookToServerShelf, removeBookFromServerShelf } = await import('../inpxClient');
    setServerBookAliases({ '9:857614': '6:857614' });
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${decodeURIComponent(String(input))} ${String(init?.body ?? '')}`);
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    await addBookToServerShelf(baseConfig, 3, '9:857614');
    await removeBookFromServerShelf(baseConfig, 3, '9:857614');
    expect(calls[0]).toContain('"bookId":"6:857614"');
    expect(calls[1]).toContain('/api/shelves/3/books/6%3A857614');
    expect(calls.some((call) => call.includes('9%3A857614') || call.includes('"bookId":"9:857614"'))).toBe(false);
    setServerBookAliases({});
    vi.unstubAllGlobals();
  });
});

describe('testConnection', () => {
  it('marks the profile probe before device login', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      expect(await testConnection({ ...baseConfig, username: 'test', password: 'pass' })).toEqual({ ok: true });
      expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ 'X-INPX-Connection-Test': '1' });
    } finally { vi.unstubAllGlobals(); }
  });
  it('marks Bearer-only 401 as authExpired', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('/health')) {
        return new Response('ok', { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    }));

    await expect(testConnection({
      ...baseConfig,
      password: '',
      deviceToken: 'dead-token',
    })).resolves.toMatchObject({
      ok: false,
      authExpired: true,
    });

    vi.unstubAllGlobals();
  });
});

describe('fetchHomeShelves', () => {
  it('reads pinned shelves from /api/home/shelves and drops empty ones', async () => {
    const { fetchHomeShelves } = await import('../inpxClient');
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(decodeURIComponent(String(input)));
      return new Response(JSON.stringify({
        items: [
          { id: 2, kind: 'smart', title: 'Бояр-аниме', href: '/catalog?genre=boyar_anime', items: [{ id: 'b1', title: 'Книга' }] },
          { id: 5, kind: 'shelf', title: 'Пустая', href: '/shelves/5', items: [] },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));

    const shelves = await fetchHomeShelves(baseConfig);
    expect(urls.some((u) => u.includes('/api/home/shelves'))).toBe(true);
    expect(shelves.map((s) => [s.kind, s.id, s.title])).toEqual([['smart', 2, 'Бояр-аниме']]);
    vi.unstubAllGlobals();
  });

  it('pages smart shelf books via /api/smart-shelves/:id/books', async () => {
    const { fetchSmartShelfBooks } = await import('../inpxClient');
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(decodeURIComponent(String(input)));
      return new Response(JSON.stringify({ items: [{ id: 'b25' }], total: 25, page: 2, pageSize: 24 }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }));

    const res = await fetchSmartShelfBooks(baseConfig, 2, 2);
    expect(urls.some((u) => u.includes('/api/smart-shelves/2/books?page=2'))).toBe(true);
    expect(res.total).toBe(25);
    vi.unstubAllGlobals();
  });

  it('lists smart shelves with preview counts and deletes one', async () => {
    const { fetchSmartShelves, deleteSmartShelf } = await import('../inpxClient');
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(`${init?.method ?? 'GET'} ${decodeURIComponent(String(input))}`);
      if ((init?.method ?? 'GET') === 'DELETE') return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response(JSON.stringify([
        { id: 4, name: 'Бояр-аниме', query: 'genre=boyar&sort=title', bookCount: 12, previewBookIds: ['a', 'b'], onHome: 1 },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));

    const shelves = await fetchSmartShelves(baseConfig);
    expect(urls.some((u) => u.includes('/api/smart-shelves?preview=1'))).toBe(true);
    expect(shelves).toEqual([{
      id: 4,
      name: 'Бояр-аниме',
      query: 'genre=boyar&sort=title',
      catalogUrl: undefined,
      bookCount: 12,
      previewBookIds: ['a', 'b'],
      onHome: true,
    }]);
    await deleteSmartShelf(baseConfig, 4);
    expect(urls.some((u) => u.includes('DELETE') && u.includes('/api/smart-shelves/4'))).toBe(true);
    vi.unstubAllGlobals();
  });

  it('creates a smart shelf from the catalog filters', async () => {
    const { createSmartShelf } = await import('../inpxClient');
    const bodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(`${init?.method ?? 'GET'} ${decodeURIComponent(String(input))} ${String(init?.body ?? '')}`);
      return new Response(JSON.stringify({ ok: true, id: 12 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    await expect(createSmartShelf(baseConfig, 'Фантастика', { q: 'космос', genre: ['sf'], minRate: 4, sort: 'rating' })).resolves.toBe(12);
    expect(bodies[0]).toContain('POST');
    expect(bodies[0]).toContain('/api/smart-shelves');
    expect(bodies[0]).toContain('"name":"Фантастика"');
    expect(bodies[0]).toContain('"genre":["sf"]');
    vi.unstubAllGlobals();
  });

  it('pins a shelf or a smart shelf to the home page', async () => {
    const { setShelfOnHomeApi } = await import('../inpxClient');
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${decodeURIComponent(String(input))} ${String(init?.body ?? '')}`);
      const on = JSON.parse(String(init?.body ?? '{}')).on;
      return new Response(JSON.stringify({ ok: true, onHome: on ? 1 : 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    await expect(setShelfOnHomeApi(baseConfig, 'shelf', 7, true)).resolves.toBe(true);
    await expect(setShelfOnHomeApi(baseConfig, 'smart', 4, false)).resolves.toBe(false);
    expect(calls[0]).toMatch(/^POST .*\/api\/shelves\/7\/home .*\{"on":true\}$/);
    expect(calls[1]).toMatch(/^POST .*\/api\/smart-shelves\/4\/home .*\{"on":false\}$/);
    vi.unstubAllGlobals();
  });
});

describe('probeServerHealth', () => {
  it('returns true when /health is ok', async () => {
    const { probeServerHealth } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await expect(probeServerHealth(baseConfig, 500)).resolves.toBe(true);
    vi.unstubAllGlobals();
  });

  it('returns false when fetch never settles', async () => {
    vi.useFakeTimers();
    try {
      const { probeServerHealth } = await import('../inpxClient');
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
      const pending = probeServerHealth(baseConfig, 500);
      await vi.advanceTimersByTimeAsync(500);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('returns false when the host is unreachable', async () => {
    const { probeServerHealth } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    await expect(probeServerHealth(baseConfig, 500)).resolves.toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('patchReaderAnnotationApi', () => {
  it('throws ApiError with server message on HTTP failure', async () => {
    const { patchReaderAnnotationApi } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Нет доступа' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    })));

    await expect(
      patchReaderAnnotationApi(baseConfig, 'book-1', 7, { note: 'test' }),
    ).rejects.toMatchObject({ name: 'ApiError', status: 403, message: 'Нет доступа' });

    vi.unstubAllGlobals();
  });
});

describe('author and series formatting', () => {
  it('formats multiple authors from colon-separated INPX field', () => {
    expect(formatAuthorLabel('Толстой Алексей:Конан-Дойл,Артур')).toBe('Толстой Алексей, Конан-Дойл Артур');
    expect(formatAuthorLabel('Tolstoy,Leo:Dostoevsky,Fyodor')).toContain('Tolstoy');
  });

  it('uses authorsDisplay when present', () => {
    expect(formatAuthorsFromItem({ authorsDisplay: 'Display Name' })).toBe('Display Name');
  });

  it('picks series from seriesList fallback', () => {
    expect(pickSeriesFromItem({ seriesList: [{ name: 'Cycle', seriesNo: 2 }] })).toEqual({
      series: 'Cycle',
      seriesNo: 2,
      seriesNoLabel: '2',
    });
  });

  it('prefers seriesList entry matching preferred series name', () => {
    expect(
      pickSeriesFromItem(
        {
          series: 'Other',
          seriesNo: 9,
          seriesList: [
            { name: 'Other', seriesNo: 9 },
            { name: 'Cycle', seriesNo: 3 },
          ],
        },
        'Cycle',
      ),
    ).toEqual({
      series: 'Cycle',
      seriesNo: 3,
      seriesNoLabel: '3',
    });
  });
});

describe('starsFromLibRate', () => {
  it('maps 0..5 INPX scale like the server cover badge', () => {
    expect(starsFromLibRate(0)).toBeUndefined();
    expect(starsFromLibRate(1)).toBe(1);
    expect(starsFromLibRate(4.9)).toBe(4);
    expect(starsFromLibRate(5)).toBe(5);
  });

  it('maps legacy percent-like values', () => {
    expect(starsFromLibRate(80)).toBe(4);
    expect(starsFromLibRate(100)).toBe(5);
  });
});

describe('mapServerBook', () => {
  const item: InpxBookItem = {
    id: 'book-1',
    title: 'Test Book',
    authors: 'Author,One',
    genres: 'Fantasy:Epic',
    ext: '.fb2',
    size: 1024,
    libRate: 80,
    readProgress: 42.7,
  };

  it('maps server fields to client Book shape', () => {
    const book = mapServerBook(item, baseConfig);
    expect(book.id).toBe('book-1');
    expect(book.ext).toBe('fb2');
    expect(book.rating).toBe(4);
    expect(book.readProgress).toBe(43);
    expect(book.coverUrl).toMatch(/cover-thumb/);
    expect(book.contentUrl).toContain('/api/books/book-1/content');
  });

  it('maps 1..5 libRate without dividing by 20', () => {
    const book = mapServerBook({ ...item, libRate: 5 }, baseConfig);
    expect(book.rating).toBe(5);
  });
});

describe('history book formats', () => {
  const historyItem = {
    id: '1:21',
    title: 'Историческая книга',
    authors: 'Иванов,Иван',
    series: '',
    format: 'epub',
    sentAt: '2026-12-13 10:00:00',
    downloadedAt: '2026-12-13 10:00:00',
  };

  it('uses the actual catalog ext of a sent row, not its delivery format', async () => {
    const { fetchSentBooks } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      sent: { count: 1, page: 1, pages: 1, items: [{ ...historyItem, format: 'epub2', ext: 'fb2' }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const page = await fetchSentBooks(baseConfig, 1);
    expect(page?.items[0]).toMatchObject({ format: 'epub2', ext: 'fb2' });
    expect(mapServerBook(page!.items[0], baseConfig).ext).toBe('fb2');
    vi.unstubAllGlobals();
  });

  it('does not derive sent ext from the delivery format on legacy rows without ext', async () => {
    const { fetchSentBooks } = await import('../inpxClient');
    const legacyItem = { ...historyItem, format: 'epub2' };
    expect('ext' in legacyItem).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      sent: { count: 1, page: 1, pages: 1, items: [legacyItem] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const page = await fetchSentBooks(baseConfig, 1);
    expect(page?.items[0].format).toBe('epub2');
    expect(page?.items[0].ext).toBeUndefined();
    expect(mapServerBook(page!.items[0], baseConfig).ext).toBe('fb2');
    vi.unstubAllGlobals();
  });

  it('preserves a non-FB2 source format from downloaded history and maps it to ext for opening', async () => {
    const { fetchDownloadedBooks } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      downloaded: { count: 1, page: 1, pages: 1, items: [historyItem] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const page = await fetchDownloadedBooks(baseConfig, 1);
    expect(page?.items[0]).toMatchObject({ format: 'epub', ext: 'epub' });
    expect(mapServerBook(page!.items[0], baseConfig).ext).toBe('epub');
    vi.unstubAllGlobals();
  });

  it('prefers an explicit downloaded ext over the history format', async () => {
    const { fetchDownloadedBooks } = await import('../inpxClient');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      downloaded: { count: 1, page: 1, pages: 1, items: [{ ...historyItem, format: 'fb2', ext: 'mobi' }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const page = await fetchDownloadedBooks(baseConfig, 1);
    expect(page?.items[0].ext).toBe('mobi');
    expect(mapServerBook(page!.items[0], baseConfig).ext).toBe('mobi');
    vi.unstubAllGlobals();
  });
});

describe('authorFacetNames', () => {
  it('splits a joined display line into people', () => {
    expect(authorFacetNames({ author: 'Винокуров Юрий, Сапфир Олег' })).toEqual([
      'Винокуров Юрий',
      'Сапфир Олег',
    ]);
  });

  it('prefers the per-person list over the joined line', () => {
    expect(authorFacetNames({
      author: 'Винокуров Юрий, Сапфир Олег',
      authors: ['Винокуров Юрий'],
    })).toEqual(['Винокуров Юрий']);
  });
});

describe('coverUrl', () => {
  it('builds thumb and full URLs', () => {
    expect(coverUrl(baseConfig, 'abc', 'thumb')).toBe('http://192.168.1.10:8080/api/books/abc/cover-thumb');
    expect(coverUrl(baseConfig, 'abc', 'full')).toBe('http://192.168.1.10:8080/api/books/abc/cover');
  });
});

describe('reader position helpers', () => {
  it('round-trips app reader position', () => {
    const pos = readerPosition(3, 12);
    expect(parseReaderPosition(pos)).toEqual({ chapter: 3, paragraph: 12 });
    expect(isAppReaderPosition(pos)).toBe(true);
    expect(isEpubCfiPosition(pos)).toBe(false);
  });

  it('detects EPUB CFI', () => {
    expect(isEpubCfiPosition('epubcfi(/6/4!/2/2)')).toBe(true);
  });
});

describe('parsePairingQrPayload', () => {
  it('accepts inpx-pair JSON and normalizes the server URL', () => {
    const payload = parsePairingQrPayload(JSON.stringify({
      type: 'inpx-pair',
      url: '192.168.1.10:3000/',
      code: 'ABC123',
      user: 'reader',
    }));
    expect(payload.url).toBe('http://192.168.1.10:3000');
    expect(payload.code).toBe('ABC123');
    expect(payload.user).toBe('reader');
  });

  it('accepts host:port without a scheme', () => {
    expect(parsePairingQrPayload(JSON.stringify({
      type: 'inpx-pair',
      url: 'localhost:3000',
      code: 'XYZ',
    })).url).toBe('http://localhost:3000');
  });

  it('rejects non-http(s) URLs', () => {
    expect(() => parsePairingQrPayload(JSON.stringify({
      type: 'inpx-pair',
      url: 'javascript:alert(1)',
      code: 'ABC123',
    }))).toThrow(/некорректный адрес/i);
    expect(() => parsePairingQrPayload(JSON.stringify({
      type: 'inpx-pair',
      url: 'file:///etc/passwd',
      code: 'ABC123',
    }))).toThrow(/некорректный адрес/i);
    expect(() => parsePairingQrPayload(JSON.stringify({
      type: 'inpx-pair',
      url: 'data:text/html,hi',
      code: 'ABC123',
    }))).toThrow(/некорректный адрес/i);
  });

  it('rejects unrelated QR payloads', () => {
    expect(() => parsePairingQrPayload('not-json')).toThrow();
    expect(() => parsePairingQrPayload(JSON.stringify({ type: 'wifi', url: 'http://x', code: '1' }))).toThrow();
  });
});

describe('releaseReadingPositionSession', () => {
  it('posts the closing sessionId to /position/release and ignores 404 from older servers', async () => {
    const { releaseReadingPositionSession } = await import('../inpxClient');
    const calls: Array<{ url: string; body: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: decodeURIComponent(String(input)), body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ ok: true, released: true }), { status: 200 });
    }));
    try {
      await expect(releaseReadingPositionSession(baseConfig, '6:857614', 'open-1')).resolves.toBe(true);
      expect(calls[0].url).toMatch(/\/api\/books\/6%3A857614\/position\/release$/);
      expect(JSON.parse(calls[0].body)).toEqual({ sessionId: 'open-1' });
      await expect(releaseReadingPositionSession(baseConfig, '6:857614', '')).resolves.toBe(false);
      expect(calls).toHaveLength(1);

      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
      await expect(releaseReadingPositionSession(baseConfig, '6:857614', 'open-1')).resolves.toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('English genre names', () => {
  it('uses displayNameEn / genresDisplayListEn only in the English UI', async () => {
    const { localizeGenreRows, bookGenreLabels } = await import('../inpxClient');
    const { setLocaleForTests } = await import('../../i18n');
    const rows = [{ name: 'sf_fantasy', displayName: 'Фэнтези', displayNameEn: 'Fantasy' }, { name: 'x', displayName: 'Икс' }];
    const book = { genres: 'sf_fantasy', genresDisplayList: ['Фэнтези'], genresDisplayListEn: ['Fantasy'] };
    try {
      setLocaleForTests('en');
      expect(localizeGenreRows(rows).map((g) => g.displayName)).toEqual(['Fantasy', 'Икс']);
      expect(bookGenreLabels(book)).toEqual(['Fantasy']);
      expect(bookGenreLabels({ genres: 'sf_fantasy', genresDisplayList: ['Фэнтези'] })).toEqual(['Фэнтези']);
    } finally {
      setLocaleForTests('ru');
    }
    expect(localizeGenreRows(rows).map((g) => g.displayName)).toEqual(['Фэнтези', 'Икс']);
    expect(bookGenreLabels(book)).toEqual(['Фэнтези']);
  });
});

it('uses the device UTC offset for both reading time and profile', async () => {
  const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-345);
  const requests: RequestInit[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    requests.push(init);
    return new Response('{}', { status: 200 });
  });
  try {
    await reportReadingTimeApi(baseConfig, 'test', 60);
    await fetchProfile(baseConfig);
    expect(JSON.parse(String(requests[0].body))).toEqual({ seconds: 60, utcOffsetMinutes: 345 });
    expect(new Headers(requests[1].headers).get('X-UTC-Offset-Minutes')).toBe('345');
  } finally {
    offset.mockRestore();
    vi.unstubAllGlobals();
  }
});

const download = vi.hoisted(() => vi.fn());
vi.mock('../bookStoragePlugin', () => ({ BookStorage: { downloadUrlToStorage: download } }));

describe('shelf INPX export', () => {
  it('streams to the selected folder and handles unsupported servers and storage errors', async () => {
    download.mockResolvedValueOnce({ bytesWritten: 1451 })
      .mockRejectedValueOnce(new Error('HTTP 404'))
      .mockRejectedValueOnce(new Error('HTTP 422'))
      .mockRejectedValueOnce(new Error('disk full'));
    const save = () => fetchShelfInpxExport(baseConfig, 42, 'Sci/Fi', 'downloads://Books');
    const path = await save();
    expect(path).toMatch(/^Sci_Fi-[0-9]+[.]inpx[.]zip$/);
    expect(download).toHaveBeenCalledWith({
      url: normalizeBaseUrl(baseConfig.url) + '/api/shelves/42/export-inpx',
      headers: authHeader(baseConfig), treeUri: 'downloads://Books', path,
    });
    await expect(save()).resolves.toBeNull();
    await expect(save()).rejects.toThrow(/нет доступных книг|no books available/i);
    await expect(save()).rejects.toThrow('disk full');
  });
});
