import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Book } from '../../types';

const idbStore = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
  get: async (key: string) => idbStore.get(key),
  set: async (key: string, value: unknown) => {
    idbStore.set(key, value);
  },
  del: async (key: string) => {
    idbStore.delete(key);
  },
  keys: async () => [...idbStore.keys()],
}));

vi.mock('../platform', () => ({
  isNativeApp: () => false,
}));

const lsStore = new Map<string, string>();
const lsKeys: string[] = [];

function mockLocalStorage() {
  vi.stubGlobal('localStorage', {
    get length() {
      return lsKeys.length;
    },
    key: (index: number) => lsKeys[index] ?? null,
    getItem: (key: string) => lsStore.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (!lsStore.has(key)) lsKeys.push(key);
      lsStore.set(key, value);
    },
    removeItem: (key: string) => {
      lsStore.delete(key);
      const i = lsKeys.indexOf(key);
      if (i >= 0) lsKeys.splice(i, 1);
    },
    clear: () => {
      lsStore.clear();
      lsKeys.length = 0;
    },
  });
}

describe('localDb migration', () => {
  beforeEach(async () => {
    lsStore.clear();
    lsKeys.length = 0;
    idbStore.clear();
    mockLocalStorage();
    const { __resetLocalDbForTests } = await import('../localDb');
    const { __resetOfflineReaderCacheForTests } = await import('../offlineReaderStore');
    await __resetLocalDbForTests();
    __resetOfflineReaderCacheForTests();
  });

  it('imports legacy localStorage into IndexedDB fallback', async () => {
    const legacyBook: Book = {
      id: 'legacy-1',
      title: 'Legacy Book',
      author: 'Legacy Author',
      ext: 'fb2',
    };
    localStorage.setItem('inpx_downloaded_books_v2', JSON.stringify([legacyBook]));
    localStorage.setItem('inpx_favorite_authors_v2', JSON.stringify(['Pushkin']));

    const { initLocalDb, getAllBooks, getFavoriteAuthors, isUsingIndexedDbFallback } = await import('../localDb');
    await initLocalDb();

    expect(isUsingIndexedDbFallback()).toBe(true);
    const books = await getAllBooks();
    expect(books.some((b) => b.id === 'legacy-1')).toBe(true);
    const authors = await getFavoriteAuthors();
    expect(authors).toContain('Pushkin');

    await initLocalDb();
    const booksAgain = await getAllBooks();
    expect(booksAgain.filter((b) => b.id === 'legacy-1')).toHaveLength(1);
  });

  it('imports offline reader localStorage into reader_data', async () => {
    localStorage.setItem(
      'inpx_offline_reader_book-1',
      JSON.stringify({ position: 'cfi1', progress: 10, bookmarks: [], annotations: [] }),
    );
    const { initLocalDb, getReaderDataJson } = await import('../localDb');
    await initLocalDb();
    const json = await getReaderDataJson('book-1');
    expect(json).toBeTruthy();
    expect(localStorage.getItem('inpx_offline_reader_book-1')).toBeNull();
  });

  it('preserves precise reader anchors across export and import', async () => {
    const {
      exportOfflineReaderJson,
      importOfflineReaderJson,
      readOfflineReaderData,
      writeOfflineReaderData,
    } = await import('../offlineReaderStore');
    writeOfflineReaderData('book-1', {
      position: 'epubcfi(/6/4!)',
      progress: 42.5,
      fraction: 0.425,
      sectionIndex: 3,
      sectionPageFraction: 0.7,
      paginatorPage: 12,
      paginatorPages: 30,
      layoutMode: 'paginated',
      anchorOffset: 1234,
      anchorWord: 'Слово',
      bookmarks: [],
      annotations: [],
    });

    const exported = JSON.parse(exportOfflineReaderJson('book-1'));
    expect(exported.fraction).toBe(0.425);
    expect(exported.sectionIndex).toBe(3);
    expect(exported.anchorOffset).toBe(1234);
    expect(exported.anchorWord).toBe('Слово');

    expect(importOfflineReaderJson('book-1', JSON.stringify({
      ...exported,
      fraction: 0.5,
      progress: 50,
      position: 'epubcfi(/6/8!)',
    }))).toEqual({ ok: true });
    const restored = readOfflineReaderData('book-1');
    expect(restored.layoutMode).toBe('paginated');
    expect(restored.sectionPageFraction).toBe(0.7);
    expect(restored.paginatorPage).toBe(12);
    expect(restored.position).toBe('epubcfi(/6/8!)');
  });


  it('keeps an existing newer reader_data row instead of overwriting it with a stale iframe localStorage snapshot', async () => {
    const fresh = JSON.stringify({
      position: 'epubcfi(/6/4)', progress: 20, fraction: 0.2, positionVersion: 4,
      positionChangedAt: '2026-12-12T10:00:00.000Z',
      bookmarks: [], annotations: [], deletedBookmarkPositions: ['epubcfi(/6/2)'], deletedAnnotationCfis: [],
      bookmarksChangedAt: '2026-12-12T10:00:00.000Z', annotationsChangedAt: null,
      serverBookmarkCount: 0, serverBookmarksRev: '2026-12-12T10:00:00.000Z',
      serverRevision: 7, baseRevision: 7,
    });
    const stale = JSON.stringify({
      position: 'epubcfi(/6/2)', progress: 10, fraction: 0.1, positionVersion: 4,
      positionChangedAt: '2026-12-11T10:00:00.000Z',
      bookmarks: [{ id: 5, position: 'epubcfi(/6/2)', title: 'Old bookmark' }], annotations: [],
      deletedBookmarkPositions: [], deletedAnnotationCfis: [],
      bookmarksChangedAt: '2026-12-11T10:00:00.000Z', annotationsChangedAt: null,
      serverBookmarkCount: 1, serverBookmarksRev: '2026-12-11T10:00:00.000Z',
      serverRevision: 6, baseRevision: 6,
    });
    const first = await import('../localDb');
    await first.initLocalDb();
    await first.upsertReaderData('book-1', fresh);
    localStorage.setItem('inpx_offline_reader_book-1', stale);

    // Simulate an app relaunch: module state resets, IndexedDB fallback data remains.
    vi.resetModules();
    const second = await import('../localDb');
    await second.initLocalDb();
    expect(await second.getReaderDataJson('book-1')).toBe(fresh);

    const { __resetOfflineReaderCacheForTests, hydrateOfflineReaderStore, readOfflineReaderData } = await import('../offlineReaderStore');
    __resetOfflineReaderCacheForTests();
    await hydrateOfflineReaderStore();
    const restored = readOfflineReaderData('book-1');
    expect(restored.bookmarks).toEqual([]);
    expect(restored.deletedBookmarkPositions).toContain('epubcfi(/6/2)');
  });


  it('keeps a newer iframe localStorage snapshot when the DB row has older changes', async () => {
    const bookId = 'fresh-ls-book';
    const key = 'inpx_offline_reader_' + bookId;
    const first = await import('../localDb');
    await first.initLocalDb();
    await first.upsertReaderData(bookId, JSON.stringify({
      positionVersion: 4, serverRevision: 7, baseRevision: 7, positionDirty: false,
      position: 'epubcfi(/6/4)', progress: 20, fraction: 0.2,
      positionChangedAt: '2026-12-13T12:00:00.000Z',
      bookmarks: [], annotations: [], deletedBookmarkPositions: [], deletedAnnotationCfis: [],
    }));
    localStorage.setItem(key, JSON.stringify({
      positionVersion: 4, serverRevision: 7, baseRevision: 7, positionDirty: true,
      position: 'epubcfi(/6/9)', progress: 55, fraction: 0.55,
      positionChangedAt: '2026-12-13T12:05:00.000Z',
      bookmarks: [], annotations: [], deletedBookmarkPositions: [], deletedAnnotationCfis: [],
    }));
    vi.resetModules();
    const second = await import('../localDb');
    const store = await import('../offlineReaderStore');
    await second.initLocalDb();
    await store.hydrateOfflineReaderStore();
    const restored = store.readOfflineReaderData(bookId);
    expect(restored.fraction).toBe(0.55);
    expect(restored.position).toBe('epubcfi(/6/9)');
    expect(restored.positionDirty).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('merges newer bookmark tombstones from localStorage even when the position clock is not newer', async () => {
    const bookId = 'newer-bookmark-ls-book';
    const first = await import('../localDb');
    await first.initLocalDb();
    await first.upsertReaderData(bookId, JSON.stringify({
      positionVersion: 4, serverRevision: 7, baseRevision: 7, positionDirty: false,
      position: 'epubcfi(/6/4)', progress: 20, fraction: 0.2,
      positionChangedAt: '2026-12-13T12:00:00.000Z',
      bookmarks: [{ id: 5, position: 'epubcfi(/6/4)', title: 'Old bookmark' }],
      annotations: [], deletedBookmarkPositions: [], deletedAnnotationCfis: [],
      bookmarksChangedAt: '2026-12-13T12:00:00.000Z',
    }));
    localStorage.setItem('inpx_offline_reader_' + bookId, JSON.stringify({
      positionVersion: 4, serverRevision: 7, baseRevision: 7, positionDirty: false,
      position: 'epubcfi(/6/4)', progress: 20, fraction: 0.2,
      positionChangedAt: '2026-12-13T12:00:00.000Z',
      bookmarks: [], annotations: [], deletedBookmarkPositions: ['epubcfi(/6/4)'], deletedAnnotationCfis: [],
      bookmarksChangedAt: '2026-12-13T12:05:00.000Z',
    }));
    vi.resetModules();
    const second = await import('../localDb');
    const store = await import('../offlineReaderStore');
    await second.initLocalDb();
    await store.hydrateOfflineReaderStore();
    const restored = store.readOfflineReaderData(bookId);
    expect(restored.bookmarks).toEqual([]);
    expect(restored.deletedBookmarkPositions).toContain('epubcfi(/6/4)');
  });

  it('removes stale zero-change iframe localStorage snapshots for an existing reader_data row', async () => {
    const bookId = 'stale-zero-ls-book';
    const key = 'inpx_offline_reader_' + bookId;
    const first = await import('../localDb');
    await first.initLocalDb();
    await first.upsertReaderData(bookId, JSON.stringify({
      positionVersion: 4, position: 'epubcfi(/6/4)', progress: 20, fraction: 0.2,
      positionChangedAt: '2026-12-13T12:00:00.000Z', bookmarks: [], annotations: [],
    }));
    localStorage.setItem(key, JSON.stringify({ position: null, progress: 0, bookmarks: [], annotations: [] }));
    vi.resetModules();
    const second = await import('../localDb');
    const store = await import('../offlineReaderStore');
    await second.initLocalDb();
    await store.hydrateOfflineReaderStore();
    expect(store.readOfflineReaderData(bookId).fraction).toBe(0.2);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('recovers a valid legacy snapshot over a corrupt reader_data row and removes the LS key', async () => {
    const bookId = 'corrupt-db-ls-book';
    const key = 'inpx_offline_reader_' + bookId;
    const first = await import('../localDb');
    await first.initLocalDb();
    await first.upsertReaderData(bookId, '{not-json');
    localStorage.setItem(key, JSON.stringify({
      positionVersion: 4, position: 'epubcfi(/6/8)', progress: 40, fraction: 0.4,
      positionChangedAt: '2026-12-13T12:10:00.000Z', bookmarks: [], annotations: [],
    }));
    vi.resetModules();
    const second = await import('../localDb');
    const store = await import('../offlineReaderStore');
    await second.initLocalDb();
    await store.hydrateOfflineReaderStore();
    expect(store.readOfflineReaderData(bookId).fraction).toBe(0.4);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('persistLibrarySnapshot deletes books removed from the snapshot', async () => {
    const { initLocalDb, persistLibrarySnapshot, getAllBooks, upsertBook } = await import('../localDb');
    await initLocalDb();
    await upsertBook({ id: 'keep', title: 'Keep', author: 'A', ext: 'fb2' });
    await upsertBook({ id: 'gone', title: 'Gone', author: 'B', ext: 'fb2' });
    await upsertBook({ id: 'local:import:gone', title: 'Imported', author: '', ext: 'epub' });
    await persistLibrarySnapshot({
      books: [{ id: 'keep', title: 'Keep', author: 'A', ext: 'fb2' }],
      progress: [],
      bookmarks: [],
      highlights: [],
      shelves: [],
    });
    const books = await getAllBooks();
    expect(books.map((b) => b.id).sort()).toEqual(['keep']);
  });

  it('persistLibrarySnapshot keeps local-only books missing from the snapshot', async () => {
    const { initLocalDb, persistLibrarySnapshot, getAllBooks, upsertBook } = await import('../localDb');
    await initLocalDb();
    await upsertBook({ id: 'keep', title: 'Keep', author: 'A', ext: 'fb2' });
    await upsertBook({
      id: 'local:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      title: 'Zip',
      author: 'Local',
      ext: 'zip',
    });
    await persistLibrarySnapshot({
      books: [{ id: 'keep', title: 'Keep', author: 'A', ext: 'fb2' }],
      progress: [],
      bookmarks: [],
      highlights: [],
      shelves: [],
    });
    const books = await getAllBooks();
    expect(books.map((b) => b.id).sort()).toEqual([
      'keep',
      'local:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ]);
  });
});
