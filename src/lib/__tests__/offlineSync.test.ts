import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as localDb from '../localDb';
import {
  __resetOfflineReaderCacheForTests,
  deleteOfflineReaderBookmark,
  readOfflineReaderData,
  updateOfflineReaderAnnotation,
  updateOfflineReaderBookmarkTitle,
  writeOfflineReaderData,
} from '../offlineReaderStore';
import type { OfflineReaderData } from '../offlineReaderStore';

vi.mock('../inpxClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../inpxClient')>();
  return {
    ...actual,
    addReaderAnnotationApi: vi.fn(),
    addReaderBookmarkApi: vi.fn(),
    patchReaderBookmarkApi: vi.fn(),
    patchReaderAnnotationApi: vi.fn(),
    deleteReaderAnnotationApi: vi.fn(),
    deleteReaderBookmarkApi: vi.fn(),
    fetchReaderAnnotations: vi.fn(),
    fetchReaderBookmarks: vi.fn(),
    fetchReadingPosition: vi.fn(),
    fetchReaderBookSyncMeta: vi.fn(),
    fetchReaderActivitySyncMeta: vi.fn(),
    saveReadingPosition: vi.fn(),
  };
});

import {
  addReaderAnnotationApi,
  addReaderBookmarkApi,
  deleteReaderAnnotationApi,
  deleteReaderBookmarkApi,
  fetchReaderAnnotations,
  fetchReaderBookmarks,
  fetchReaderBookSyncMeta,
  fetchReadingPosition,
  patchReaderAnnotationApi,
  patchReaderBookmarkApi,
  saveReadingPosition,
} from '../inpxClient';
import type { ReaderBookSyncMeta, ServerReadingPosition } from '../inpxClient';
import { syncOfflineReaderForBook, writeServerSnapshotForDeferredPrompt } from '../offlineSync';
import { applyServerPositionToLocal } from '../positionApply';
import { bookHasPendingSync } from '../syncStats';
import type { ServerConfig } from '../../types';

const config: ServerConfig = {
  url: 'http://test/',
  username: 'u',
  password: 'p',
  connectionStatus: 'connected',
};

function localBase(overrides: Partial<OfflineReaderData> = {}): OfflineReaderData {
  return {
    positionVersion: 4,
    serverRevision: 2,
    baseRevision: 2,
    positionDirty: false,
    position: 'epubcfi(/6/4)',
    progress: 20,
    fraction: 0.2,
    bookmarks: [{ id: 5, position: 'epubcfi(/6/2)', title: 'Bookmark' }],
    annotations: [],
    deletedBookmarkPositions: [],
    deletedAnnotationCfis: [],
    bookmarksChangedAt: '2026-07-12T10:00:00.000Z',
    serverBookmarksRev: '2026-07-12T10:00:00.000Z',
    serverBookmarkCount: 1,
    ...overrides,
  };
}

function serverPos(overrides: Partial<ServerReadingPosition> = {}): ServerReadingPosition {
  return {
    positionVersion: 4,
    revision: 2,
    position: 'epubcfi(/6/4)',
    progress: 20,
    fraction: 0.2,
    updatedAt: '2026-07-12T10:00:00.000Z',
    ...overrides,
  };
}

function syncedMeta(overrides: Partial<ReaderBookSyncMeta> = {}): ReaderBookSyncMeta {
  return {
    bookmarksRev: '2026-07-12T10:00:00.000Z',
    annotationsRev: '1970-01-01T00:00:00.000Z',
    positionUpdatedAt: '2026-07-12T10:00:00.000Z',
    positionRevision: 2,
    bookmarkCount: 1,
    annotationCount: 0,
    ...overrides,
  };
}

describe('offline reader full sync races', () => {
  beforeEach(() => {
    __resetOfflineReaderCacheForTests();
    vi.spyOn(localDb, 'upsertReaderData').mockResolvedValue(undefined);
    vi.mocked(addReaderBookmarkApi).mockReset();
    vi.mocked(patchReaderBookmarkApi).mockReset();
    vi.mocked(patchReaderAnnotationApi).mockReset();
    vi.mocked(deleteReaderBookmarkApi).mockReset();
    vi.mocked(fetchReadingPosition).mockReset();
    vi.mocked(fetchReaderBookSyncMeta).mockReset();
    vi.mocked(saveReadingPosition).mockReset();
    vi.mocked(fetchReaderBookmarks).mockReset();
    vi.mocked(fetchReaderAnnotations).mockReset();
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(null);
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([]);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([]);
    vi.mocked(fetchReadingPosition).mockResolvedValue(serverPos());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps a bookmark deleted while the sync awaits the server and does not resurrect it', async () => {
    const bookId = 'book-race-delete';
    writeOfflineReaderData(bookId, localBase());
    let firstBookmarkFetch = true;
    let freshChangedAt: string | null | undefined;
    vi.mocked(fetchReaderBookmarks).mockImplementation(async () => {
      if (firstBookmarkFetch) {
        firstBookmarkFetch = false;
        // «Мои книги → Закладки» deletes the bookmark, a local tombstone + server DELETE, while
        // the background sync is awaiting this fetch.
        deleteOfflineReaderBookmark(bookId, 5);
        freshChangedAt = readOfflineReaderData(bookId).bookmarksChangedAt;
        await deleteReaderBookmarkApi(config, bookId, 5);
        return [{ id: 5, position: 'epubcfi(/6/2)', title: 'Bookmark' }];
      }
      return [];
    });
    let metaCalls = 0;
    vi.mocked(fetchReaderBookSyncMeta).mockImplementation(async () => {
      metaCalls += 1;
      return metaCalls === 1
        ? {
            bookmarksRev: '2026-07-12T10:00:00.000Z',
            annotationsRev: '1970-01-01T00:00:00.000Z',
            positionUpdatedAt: '2026-07-12T10:00:00.000Z',
            positionRevision: 2,
            bookmarkCount: 1,
            annotationCount: 0,
          }
        : {
            bookmarksRev: '2026-07-12T11:00:00.000Z',
            annotationsRev: '1970-01-01T00:00:00.000Z',
            positionUpdatedAt: '2026-07-12T10:00:00.000Z',
            positionRevision: 2,
            bookmarkCount: 0,
            annotationCount: 0,
          };
    });

    await syncOfflineReaderForBook(config, bookId);

    const afterRace = readOfflineReaderData(bookId);
    expect(afterRace.bookmarks).toEqual([]);
    expect(afterRace.deletedBookmarkPositions).toContain('epubcfi(/6/2)');
    expect(afterRace.bookmarksChangedAt).toBe(freshChangedAt);
    // Server state observed after the user's DELETE; the fresh local tombstone stays pending.
    expect(afterRace.serverBookmarksRev).toBe('2026-07-12T11:00:00.000Z');
    expect(afterRace.serverBookmarkCount).toBe(0);
    expect(deleteReaderBookmarkApi).toHaveBeenCalledTimes(1);

    // The next background sync must not re-add the bookmark from the pre-delete snapshot.
    await syncOfflineReaderForBook(config, bookId);
    expect(addReaderBookmarkApi).not.toHaveBeenCalled();
    expect(readOfflineReaderData(bookId).bookmarks).toEqual([]);
    expect(readOfflineReaderData(bookId).deletedBookmarkPositions ?? []).toEqual([]);
  });

  it('keeps an annotation edit made while the sync awaits annotations and pushes it next time', async () => {
    const bookId = 'book-race-annotation';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [],
      serverBookmarkCount: 0,
      annotations: [{ id: 8, cfi: 'epubcfi(/6/3)', text: 'Quote', note: 'old', color: 'yellow' }],
      annotationsChangedAt: '2026-07-12T10:00:00.000Z',
      serverAnnotationsRev: '2026-07-12T10:00:00.000Z',
      serverAnnotationCount: 1,
    }));
    let firstAnnotationFetch = true;
    let freshChangedAt: string | null | undefined;
    vi.mocked(fetchReaderAnnotations).mockImplementation(async () => {
      if (firstAnnotationFetch) {
        firstAnnotationFetch = false;
        updateOfflineReaderAnnotation(bookId, 8, { note: 'new note from UI' });
        freshChangedAt = readOfflineReaderData(bookId).annotationsChangedAt;
      }
      return [{ id: 8, cfi: 'epubcfi(/6/3)', text: 'Quote', note: 'old', color: 'yellow' }];
    });

    await syncOfflineReaderForBook(config, bookId);

    const afterRace = readOfflineReaderData(bookId);
    expect(afterRace.annotations[0]?.note).toBe('new note from UI');
    expect(afterRace.annotationsChangedAt).toBe(freshChangedAt);
    expect(afterRace.serverAnnotationsRev).toBe('2026-07-12T10:00:00.000Z');
    expect(afterRace.serverAnnotationCount).toBe(1);
    expect(patchReaderAnnotationApi).not.toHaveBeenCalled();

    await syncOfflineReaderForBook(config, bookId);
    expect(patchReaderAnnotationApi).toHaveBeenCalledWith(
      config,
      bookId,
      8,
      { note: 'new note from UI', color: 'yellow' },
    );
    expect(readOfflineReaderData(bookId).annotations[0]?.note).toBe('new note from UI');
  });

  it('keeps a bookmark title edit made while the sync awaits bookmarks', async () => {
    const bookId = 'book-race-title';
    writeOfflineReaderData(bookId, localBase());
    let firstBookmarkFetch = true;
    let freshChangedAt: string | null | undefined;
    vi.mocked(fetchReaderBookmarks).mockImplementation(async () => {
      if (firstBookmarkFetch) {
        firstBookmarkFetch = false;
        expect(updateOfflineReaderBookmarkTitle(bookId, 5, 'Renamed in My Books')).toBe(true);
        freshChangedAt = readOfflineReaderData(bookId).bookmarksChangedAt;
      }
      return [{ id: 5, position: 'epubcfi(/6/2)', title: 'Bookmark' }];
    });

    await syncOfflineReaderForBook(config, bookId);

    const afterRace = readOfflineReaderData(bookId);
    expect(afterRace.bookmarks[0]?.title).toBe('Renamed in My Books');
    expect(afterRace.bookmarksChangedAt).toBe(freshChangedAt);
    expect(patchReaderBookmarkApi).not.toHaveBeenCalled();

    await syncOfflineReaderForBook(config, bookId);
    expect(patchReaderBookmarkApi).toHaveBeenCalledWith(config, bookId, 5, 'Renamed in My Books');
    expect(readOfflineReaderData(bookId).bookmarks[0]?.title).toBe('Renamed in My Books');
  });

  it('keeps a bookmark edit made while the position push is in flight', async () => {
    const bookId = 'book-race-push';
    writeOfflineReaderData(bookId, localBase({
      positionDirty: true,
      position: 'epubcfi(/6/8)',
      progress: 40,
      fraction: 0.4,
      positionChangedAt: '2026-07-12T10:00:00.000Z',
    }));
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([
      { id: 5, position: 'epubcfi(/6/2)', title: 'Bookmark' },
    ]);
    let resolveSave!: (value: {
      positionVersion: number;
      revision: number;
      updatedAt: string;
    }) => void;
    vi.mocked(saveReadingPosition).mockReturnValue(new Promise((resolve) => {
      resolveSave = resolve;
    }));

    const syncing = syncOfflineReaderForBook(config, bookId);
    await vi.waitFor(() => expect(saveReadingPosition).toHaveBeenCalledOnce());
    expect(updateOfflineReaderBookmarkTitle(bookId, 5, 'Renamed during push')).toBe(true);
    const freshChangedAt = readOfflineReaderData(bookId).bookmarksChangedAt;
    resolveSave({
      positionVersion: 4,
      revision: 3,
      updatedAt: '2026-07-12T12:00:00.000Z',
    });
    await syncing;

    const after = readOfflineReaderData(bookId);
    expect(after.bookmarks[0]?.title).toBe('Renamed during push');
    expect(after.bookmarksChangedAt).toBe(freshChangedAt);
    expect(after.positionDirty).toBe(false);
    expect(after.serverRevision).toBe(3);
    expect(after.baseRevision).toBe(3);
  });
});

describe('offline reader deferred cross-device prompt snapshot', () => {
  beforeEach(() => {
    __resetOfflineReaderCacheForTests();
    vi.spyOn(localDb, 'upsertReaderData').mockResolvedValue(undefined);
    vi.mocked(fetchReadingPosition).mockReset();
    vi.mocked(fetchReaderBookSyncMeta).mockReset();
    vi.mocked(saveReadingPosition).mockReset();
    vi.mocked(fetchReaderBookmarks).mockReset();
    vi.mocked(fetchReaderAnnotations).mockReset();
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([]);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([]);
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function pendingPromptLocal(overrides: Partial<OfflineReaderData> = {}): OfflineReaderData {
    return localBase({
      serverRevision: 3,
      baseRevision: 2,
      positionDirty: false,
      pendingCrossDevicePrompt: true,
      serverPosition: 'epubcfi(/6/10)',
      serverPositionUpdatedAt: '2026-07-12T12:00:00.000Z',
      serverPositionProgress: 60,
      serverPositionFraction: 0.6,
      serverFb2Href: '3#1',
      serverSectionIndex: 2,
      serverTextOffset: 100,
      serverTextQuote: 'old server words',
      serverTextSectionLength: 500,
      serverSectionPageFraction: 0.5,
      serverPaginatorPage: 10,
      serverPaginatorPages: 20,
      serverLayoutMode: 'paginated',
      serverSessionId: 'old-session',
      crossDeviceResolvedAt: '2026-07-12T12:00:00.000Z',
      bookmarks: [],
      annotations: [],
      bookmarksChangedAt: null,
      serverBookmarksRev: null,
      serverBookmarkCount: 0,
      ...overrides,
    });
  }

  const movedServerPos: ServerReadingPosition = {
    positionVersion: 4,
    revision: 4,
    position: 'epubcfi(/6/20)',
    progress: 80,
    fraction: 0.8,
    updatedAt: '2026-07-12T12:05:00.000Z',
    sessionId: 'phone-session',
    sessionStatus: 'active',
    fb2Href: '5#2',
    sectionIndex: 5,
    textOffset: 4321,
    textQuote: 'new server words',
    textSectionLength: 9999,
    sectionPageFraction: 0.25,
    paginatorPage: 12,
    paginatorPages: 40,
    layoutMode: 'scrolled',
  };

  function expectWholeSnapshot(after: OfflineReaderData): void {
    expect(after).toMatchObject({
      pendingCrossDevicePrompt: true,
      serverRevision: 4,
      baseRevision: 2,
      serverPosition: 'epubcfi(/6/20)',
      serverPositionUpdatedAt: '2026-07-12T12:05:00.000Z',
      serverPositionProgress: 80,
      serverPositionFraction: 0.8,
      serverFb2Href: '5#2',
      serverSectionIndex: 5,
      serverTextOffset: 4321,
      serverTextQuote: 'new server words',
      serverTextSectionLength: 9999,
      serverSectionPageFraction: 0.25,
      serverPaginatorPage: 12,
      serverPaginatorPages: 40,
      serverLayoutMode: 'scrolled',
      serverSessionId: 'phone-session',
      crossDeviceResolvedAt: null,
    });
  }

  it('refreshes the whole deferred snapshot when the server revision moves during full sync', async () => {
    const bookId = 'book-pending-full';
    writeOfflineReaderData(bookId, pendingPromptLocal());
    vi.mocked(fetchReadingPosition).mockResolvedValue(movedServerPos);

    await syncOfflineReaderForBook(config, bookId);

    const after = readOfflineReaderData(bookId);
    expectWholeSnapshot(after);
    // Local position (what the user sees behind the prompt) must not move until they accept.
    expect(after.position).toBe('epubcfi(/6/4)');
    expect(after.fraction).toBe(0.2);
    expect(after.progress).toBe(20);
    expect(after.positionDirty).toBe(false);
    expect(saveReadingPosition).not.toHaveBeenCalled();
  });

  it('refreshes the whole deferred snapshot when a skipPosition sync observes a newer revision', async () => {
    const bookId = 'book-pending-skip';
    writeOfflineReaderData(bookId, pendingPromptLocal());
    vi.mocked(fetchReadingPosition).mockResolvedValue(movedServerPos);

    await syncOfflineReaderForBook(config, bookId, undefined, { skipPosition: true });

    const after = readOfflineReaderData(bookId);
    expectWholeSnapshot(after);
    expect(after.position).toBe('epubcfi(/6/4)');
    expect(after.fraction).toBe(0.2);
    expect(after.positionDirty).toBe(false);
    expect(saveReadingPosition).not.toHaveBeenCalled();
  });

  it('keeps the syncMeta.positionUpdatedAt fallback when refreshing a full-sync prompt snapshot', async () => {
    const bookId = 'book-pending-meta-full';
    writeOfflineReaderData(bookId, pendingPromptLocal());
    vi.mocked(fetchReadingPosition).mockResolvedValue(serverPos({
      revision: 4,
      position: 'epubcfi(/6/20)',
      progress: 80,
      fraction: 0.8,
      updatedAt: undefined,
    }));
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: '1970-01-01T00:00:00.000Z',
      bookmarkCount: 0,
      positionRevision: 4,
      positionUpdatedAt: '2026-07-12T12:05:00.000Z',
    }));

    await syncOfflineReaderForBook(config, bookId);

    const after = readOfflineReaderData(bookId);
    expect(after.serverPositionUpdatedAt).toBe('2026-07-12T12:05:00.000Z');
    expect(after.serverPosition).toBe('epubcfi(/6/20)');
    expect(after.serverRevision).toBe(4);
    expect(after.pendingCrossDevicePrompt).toBe(true);
  });

  it('keeps the syncMeta.positionUpdatedAt fallback when refreshing a skipPosition prompt snapshot', async () => {
    const bookId = 'book-pending-meta-skip';
    writeOfflineReaderData(bookId, pendingPromptLocal());
    vi.mocked(fetchReadingPosition).mockResolvedValue(serverPos({
      revision: 4,
      position: 'epubcfi(/6/20)',
      progress: 80,
      fraction: 0.8,
      updatedAt: undefined,
    }));
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: '1970-01-01T00:00:00.000Z',
      bookmarkCount: 0,
      positionRevision: 4,
      positionUpdatedAt: '2026-07-12T12:05:00.000Z',
    }));

    await syncOfflineReaderForBook(config, bookId, undefined, { skipPosition: true });

    const after = readOfflineReaderData(bookId);
    expect(after.serverPositionUpdatedAt).toBe('2026-07-12T12:05:00.000Z');
    expect(after.serverPosition).toBe('epubcfi(/6/20)');
    expect(after.serverRevision).toBe(4);
    expect(after.pendingCrossDevicePrompt).toBe(true);
  });
});

describe('offline reader review regressions', () => {
  beforeEach(() => {
    __resetOfflineReaderCacheForTests();
    vi.spyOn(localDb, 'upsertReaderData').mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-19T01:00:00.000Z'));
    vi.mocked(addReaderAnnotationApi).mockReset();
    vi.mocked(addReaderBookmarkApi).mockReset();
    vi.mocked(deleteReaderAnnotationApi).mockReset();
    vi.mocked(deleteReaderBookmarkApi).mockReset();
    vi.mocked(patchReaderAnnotationApi).mockReset();
    vi.mocked(patchReaderBookmarkApi).mockReset();
    vi.mocked(fetchReadingPosition).mockReset();
    vi.mocked(fetchReaderBookSyncMeta).mockReset();
    vi.mocked(fetchReaderBookmarks).mockReset();
    vi.mocked(fetchReaderAnnotations).mockReset();
    vi.mocked(saveReadingPosition).mockReset();
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([]);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([]);
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(null);
    vi.mocked(fetchReadingPosition).mockResolvedValue(serverPos());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not re-install a cleared bookmark tombstone after an in-flight title edit', async () => {
    const bookId = 'review-stale-bm-tombstone';
    const deleted = 'epubcfi(/6/2)';
    const other = 'epubcfi(/6/6)';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [{ id: 5, position: other, title: 'Bookmark' }],
      deletedBookmarkPositions: [deleted],
      bookmarksChangedAt: '2026-12-19T00:50:00.000Z',
      serverBookmarksRev: '2026-12-19T00:50:00.000Z',
      serverBookmarkCount: 1,
    }));
    vi.mocked(deleteReaderBookmarkApi).mockResolvedValue(undefined);
    let first = true;
    vi.mocked(fetchReaderBookmarks).mockImplementation(async () => {
      if (first) {
        first = false;
        vi.setSystemTime(new Date('2026-12-19T01:00:01.000Z'));
        // An unrelated title edit during sync bumps bookmarksChangedAt but leaves the
        // already-applied tombstone in the fresh snapshot.
        updateOfflineReaderBookmarkTitle(bookId, 5, 'Renamed in flight');
        return [{ id: 5, position: other, title: 'Bookmark' }];
      }
      // After the first sync the server rev is newer than the title-edit stamp; another
      // device has re-added a bookmark at the old deleted position.
      return [
        { id: 5, position: other, title: 'Renamed in flight' },
        { id: 77, position: deleted, title: 'Re-added on phone' },
      ];
    });
    let metaCalls = 0;
    vi.mocked(fetchReaderBookSyncMeta).mockImplementation(async () => {
      metaCalls += 1;
      return metaCalls <= 2
        ? syncedMeta({ bookmarksRev: '2026-12-19T00:50:05.000Z', bookmarkCount: 1 })
        : syncedMeta({ bookmarksRev: '2026-12-19T01:00:03.000Z', bookmarkCount: 2 });
    });

    await syncOfflineReaderForBook(config, bookId);

    const afterFirst = readOfflineReaderData(bookId);
    expect(afterFirst.deletedBookmarkPositions ?? []).toEqual([]);
    expect(afterFirst.bookmarks.map((bm) => bm.title)).toEqual(['Renamed in flight']);
    expect(afterFirst.bookmarksDirty).toBe(true);
    expect(bookHasPendingSync(bookId)).toBe(true);
    expect(deleteReaderBookmarkApi).not.toHaveBeenCalled();

    await syncOfflineReaderForBook(config, bookId);

    const afterSecond = readOfflineReaderData(bookId);
    expect(afterSecond.deletedBookmarkPositions ?? []).toEqual([]);
    expect(afterSecond.bookmarks.map((bm) => [bm.position, bm.title])).toEqual([
      [other, 'Renamed in flight'],
      [deleted, 'Re-added on phone'],
    ]);
    expect(deleteReaderBookmarkApi).not.toHaveBeenCalled();
    expect(afterSecond.bookmarksDirty).toBe(false);
    expect(bookHasPendingSync(bookId)).toBe(false);
  });

  it('does not re-install a cleared annotation tombstone after an in-flight note edit', async () => {
    const bookId = 'review-stale-ann-tombstone';
    const quoteCfi = 'epubcfi(/6/3)';
    const deletedCfi = 'epubcfi(/6/4)';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [],
      bookmarksChangedAt: null,
      serverBookmarksRev: null,
      serverBookmarkCount: 0,
      annotations: [{ id: 8, cfi: quoteCfi, text: 'Quote', note: 'old', color: 'yellow' }],
      deletedAnnotationCfis: [deletedCfi],
      annotationsChangedAt: '2026-12-19T00:50:00.000Z',
      serverAnnotationsRev: '2026-12-19T00:50:00.000Z',
      serverAnnotationCount: 1,
    }));
    vi.mocked(deleteReaderAnnotationApi).mockResolvedValue(undefined);
    let first = true;
    vi.mocked(fetchReaderAnnotations).mockImplementation(async () => {
      if (first) {
        first = false;
        vi.setSystemTime(new Date('2026-12-19T01:00:01.000Z'));
        updateOfflineReaderAnnotation(bookId, 8, { note: 'new note from UI' });
        return [{ id: 8, cfi: quoteCfi, text: 'Quote', note: 'old', color: 'yellow' }];
      }
      return [
        { id: 8, cfi: quoteCfi, text: 'Quote', note: 'old', color: 'yellow' },
        { id: 77, cfi: deletedCfi, text: 'Re-added', note: 'phone', color: 'green' },
      ];
    });
    let metaCalls = 0;
    vi.mocked(fetchReaderBookSyncMeta).mockImplementation(async () => {
      metaCalls += 1;
      return metaCalls <= 2
        ? syncedMeta({
            bookmarksRev: '1970-01-01T00:00:00.000Z',
            bookmarkCount: 0,
            annotationsRev: '2026-12-19T00:50:05.000Z',
            annotationCount: 1,
          })
        : syncedMeta({
            bookmarksRev: '1970-01-01T00:00:00.000Z',
            bookmarkCount: 0,
            annotationsRev: '2026-12-19T01:00:03.000Z',
            annotationCount: 2,
          });
    });

    await syncOfflineReaderForBook(config, bookId);

    const afterFirst = readOfflineReaderData(bookId);
    expect(afterFirst.deletedAnnotationCfis ?? []).toEqual([]);
    expect(afterFirst.annotations.map((ann) => ann.note)).toEqual(['new note from UI']);
    expect(afterFirst.annotationsDirty).toBe(true);
    expect(bookHasPendingSync(bookId)).toBe(true);
    expect(deleteReaderAnnotationApi).not.toHaveBeenCalled();

    await syncOfflineReaderForBook(config, bookId);

    const afterSecond = readOfflineReaderData(bookId);
    expect(afterSecond.deletedAnnotationCfis ?? []).toEqual([]);
    expect(afterSecond.annotations.map((ann) => [ann.cfi, ann.note])).toEqual([
      [quoteCfi, 'new note from UI'],
      [deletedCfi, 'phone'],
    ]);
    expect(deleteReaderAnnotationApi).not.toHaveBeenCalled();
    expect(afterSecond.annotationsDirty).toBe(false);
    expect(bookHasPendingSync(bookId)).toBe(false);
  });

  it('pushes a kept in-flight bookmark rename on the next sync after a newer refreshed rev', async () => {
    const bookId = 'review-rename-next-sync';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [
        { id: 5, position: 'epubcfi(/6/2)', title: 'Bookmark' },
        { id: 99, position: 'epubcfi(/6/6)', title: 'Waiting to push' },
      ],
      bookmarksChangedAt: '2026-12-19T00:59:00.000Z',
      serverBookmarksRev: '2026-12-19T00:50:00.000Z',
      serverBookmarkCount: 1,
    }));
    vi.mocked(addReaderBookmarkApi).mockResolvedValue(9);
    let first = true;
    vi.mocked(fetchReaderBookmarks).mockImplementation(async () => {
      if (first) {
        first = false;
        vi.setSystemTime(new Date('2026-12-19T01:00:01.000Z'));
        updateOfflineReaderBookmarkTitle(bookId, 5, 'Renamed in flight');
      }
      return [
        { id: 5, position: 'epubcfi(/6/2)', title: 'Bookmark' },
        ...(vi.mocked(addReaderBookmarkApi).mock.calls.length
          ? [{ id: 9, position: 'epubcfi(/6/6)', title: 'Waiting to push' }]
          : []),
      ];
    });
    let metaCalls = 0;
    vi.mocked(fetchReaderBookSyncMeta).mockImplementation(async () => {
      metaCalls += 1;
      return metaCalls === 1
        ? syncedMeta({
            bookmarksRev: '2026-12-19T00:50:00.000Z',
            bookmarkCount: 1,
            annotationsRev: '1970-01-01T00:00:00.000Z',
            annotationCount: 0,
          })
        : syncedMeta({
            bookmarksRev: '2026-12-19T01:00:02.000Z',
            bookmarkCount: 2,
            annotationsRev: '1970-01-01T00:00:00.000Z',
            annotationCount: 0,
          });
    });

    await syncOfflineReaderForBook(config, bookId);
    const afterFirst = readOfflineReaderData(bookId);
    expect(afterFirst.bookmarks.map((bm) => bm.title)).toEqual(['Renamed in flight', 'Waiting to push']);
    expect(afterFirst.bookmarksChangedAt).toBe('2026-12-19T01:00:01.000Z');
    expect(afterFirst.serverBookmarksRev).toBe('2026-12-19T01:00:02.000Z');
    expect(afterFirst.bookmarksDirty).toBe(true);
    expect(bookHasPendingSync(bookId)).toBe(true);
    expect(patchReaderBookmarkApi).not.toHaveBeenCalled();

    await syncOfflineReaderForBook(config, bookId);
    const afterSecond = readOfflineReaderData(bookId);
    expect(afterSecond.bookmarks.map((bm) => bm.title)).toEqual(['Renamed in flight', 'Waiting to push']);
    expect(patchReaderBookmarkApi).toHaveBeenCalledWith(config, bookId, 5, 'Renamed in flight');
    expect(afterSecond.bookmarksDirty).toBe(false);
    expect(bookHasPendingSync(bookId)).toBe(false);
  });

  it('pushes a kept in-flight annotation note on the next sync after a newer refreshed rev', async () => {
    const bookId = 'review-note-next-sync';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [],
      bookmarksChangedAt: null,
      serverBookmarksRev: null,
      serverBookmarkCount: 0,
      annotations: [
        { id: 8, cfi: 'epubcfi(/6/3)', text: 'Quote', note: 'old', color: 'yellow' },
        { id: 10, cfi: 'epubcfi(/6/5)', text: 'Other', note: 'to push', color: 'yellow' },
      ],
      annotationsChangedAt: '2026-12-19T00:50:00.000Z',
      serverAnnotationsRev: '2026-12-19T00:50:00.000Z',
      serverAnnotationCount: 1,
    }));
    vi.mocked(addReaderAnnotationApi).mockResolvedValue(11);
    let first = true;
    vi.mocked(fetchReaderAnnotations).mockImplementation(async () => {
      if (first) {
        first = false;
        vi.setSystemTime(new Date('2026-12-19T01:00:01.000Z'));
        updateOfflineReaderAnnotation(bookId, 8, { note: 'new note from UI' });
      }
      return [
        { id: 8, cfi: 'epubcfi(/6/3)', text: 'Quote', note: 'old', color: 'yellow' },
        ...(vi.mocked(addReaderAnnotationApi).mock.calls.length
          ? [{ id: 11, cfi: 'epubcfi(/6/5)', text: 'Other', note: 'to push', color: 'yellow' }]
          : []),
      ];
    });
    let metaCalls = 0;
    vi.mocked(fetchReaderBookSyncMeta).mockImplementation(async () => {
      metaCalls += 1;
      return metaCalls === 1
        ? syncedMeta({
            bookmarksRev: '1970-01-01T00:00:00.000Z',
            bookmarkCount: 0,
            annotationsRev: '2026-12-19T00:50:00.000Z',
            annotationCount: 1,
          })
        : syncedMeta({
            bookmarksRev: '1970-01-01T00:00:00.000Z',
            bookmarkCount: 0,
            annotationsRev: '2026-12-19T01:00:02.000Z',
            annotationCount: 2,
          });
    });

    await syncOfflineReaderForBook(config, bookId);
    const afterFirst = readOfflineReaderData(bookId);
    expect(afterFirst.annotations.map((ann) => ann.note)).toEqual(['new note from UI', 'to push']);
    expect(afterFirst.annotationsChangedAt).toBe('2026-12-19T01:00:01.000Z');
    expect(afterFirst.serverAnnotationsRev).toBe('2026-12-19T01:00:02.000Z');
    expect(afterFirst.annotationsDirty).toBe(true);
    expect(bookHasPendingSync(bookId)).toBe(true);
    expect(patchReaderAnnotationApi).not.toHaveBeenCalled();

    await syncOfflineReaderForBook(config, bookId);
    const afterSecond = readOfflineReaderData(bookId);
    expect(afterSecond.annotations.map((ann) => ann.note)).toEqual(['new note from UI', 'to push']);
    expect(patchReaderAnnotationApi).toHaveBeenCalledWith(
      config,
      bookId,
      8,
      { note: 'new note from UI', color: 'yellow' },
    );
    expect(afterSecond.annotationsDirty).toBe(false);
    expect(bookHasPendingSync(bookId)).toBe(false);
  });

  it('preserves concurrent non-position fields written during full sync', async () => {
    const bookId = 'in-flight-recent-hidden';
    const hiddenAt = '2026-12-19T01:05:00.000Z';
    writeOfflineReaderData(bookId, {
      ...readOfflineReaderData(bookId),
      position: 'epubcfi(/6/2)',
      progress: 10,
      fraction: 0.1,
      baseRevision: 1,
      serverRevision: 1,
      positionDirty: false,
      recentHiddenAt: null,
    });
    vi.mocked(fetchReadingPosition).mockImplementation(async () => {
      // Simulate user hiding the book from recent while sync is awaiting the network.
      writeOfflineReaderData(bookId, {
        ...readOfflineReaderData(bookId),
        recentHiddenAt: hiddenAt,
      });
      return {
        position: 'epubcfi(/6/2)',
        progress: 10,
        fraction: 0.1,
        positionVersion: 4,
        revision: 1,
        updatedAt: '2026-12-19T00:50:00.000Z',
      };
    });
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([]);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([]);
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta());

    await syncOfflineReaderForBook(config, bookId);
    expect(readOfflineReaderData(bookId).recentHiddenAt).toBe(hiddenAt);
  });

  it('keeps a live prompt acceptance made while a full sync awaits collections', async () => {
    const bookId = 'in-flight-live-prompt-accept';
    const remote = serverPos({
      revision: 7,
      position: 'epubcfi(/6/20)',
      progress: 70,
      fraction: 0.7,
      updatedAt: '2026-12-19T10:00:00.000Z',
      sessionId: 'phone-Q',
    });
    writeOfflineReaderData(bookId, localBase({
      serverRevision: 7,
      baseRevision: 5,
      positionDirty: false,
      position: 'epubcfi(/6/4)',
      progress: 20,
      fraction: 0.2,
      positionChangedAt: '2026-12-19T09:00:00.000Z',
      pendingCrossDevicePrompt: true,
      serverPosition: remote.position,
      serverPositionUpdatedAt: remote.updatedAt,
      serverPositionProgress: remote.progress,
      serverPositionFraction: remote.fraction,
      serverSessionId: 'phone-Q',
      bookmarks: [],
      bookmarksChangedAt: null,
      serverBookmarksRev: '1970-01-01T00:00:00.000Z',
      serverBookmarkCount: 0,
    }));
    vi.mocked(fetchReadingPosition).mockResolvedValue(remote);
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: '1970-01-01T00:00:00.000Z',
      bookmarkCount: 0,
    }));
    vi.mocked(fetchReaderBookmarks).mockImplementation(async () => {
      const current = readOfflineReaderData(bookId);
      // The user presses «Go» in the live prompt while the background sync is awaiting
      // the server collections. This is the write made by bootstrap after restoring the position.
      writeOfflineReaderData(bookId, {
        ...applyServerPositionToLocal(current, remote),
        pendingCrossDevicePrompt: false,
        crossDeviceResolvedAt: '2026-12-19T10:00:00.000Z',
        positionChangedAt: '2026-12-19T10:00:05.000Z',
      });
      return [];
    });

    await syncOfflineReaderForBook(config, bookId);
    const after = readOfflineReaderData(bookId);
    expect(after.position).toBe(remote.position);
    expect(after.pendingCrossDevicePrompt).toBe(false);
    expect(after.positionDirty).toBe(false);
    expect(after.baseRevision).toBe(7);
    expect(after.serverRevision).toBe(7);
    expect(after.dismissedServerRevision).toBeNull();
  });

  it('does not republish a synced bookmark or note deleted remotely', async () => {
    const id = 'removed-on-web';
    const old = '2026-01-01T00:00:00Z';
    const newer = '2026-02-01T00:00:00Z';
    writeOfflineReaderData(id, localBase({
      bookmarks: [{ id: 5, position: 'A', title: 'Bookmark' }],
      annotations: [{ id: 8, cfi: 'B', text: 'Quote', note: 'Note', color: 'yellow' }],
      bookmarksChangedAt: old, serverBookmarksRev: old, serverBookmarkCount: 1,
      annotationsChangedAt: old, serverAnnotationsRev: old, serverAnnotationCount: 1,
    }));
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: newer, annotationsRev: newer, bookmarkCount: 0, annotationCount: 0,
    }));
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([]);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([]);
    await syncOfflineReaderForBook(config, id);
    expect(addReaderBookmarkApi).not.toHaveBeenCalled();
    expect(addReaderAnnotationApi).not.toHaveBeenCalled();
    expect(readOfflineReaderData(id)).toMatchObject({ bookmarks: [], annotations: [] });
  });

  it.each([false, true, 'same-pass', 'prior-edit'])('preserves remote deletions with in-flight edits: %s', async (duringSync) => {
    const id = 'concurrent-edits';
    const old = '2026-01-01T00:00:00Z';
    const newer = '2026-02-01T00:00:00Z';
    const bookmarks = ['A', 'B'].map((position, id) => ({ id: id + 1, position, title: 'old' }));
    const annotations = ['C', 'D'].map((cfi, id) => ({ id: id + 1, cfi, text: 'q', note: 'old', color: 'yellow' }));
    writeOfflineReaderData(id, localBase({
      bookmarks, annotations,
      bookmarksChangedAt: old, serverBookmarksRev: old, serverBookmarkCount: 2,
      annotationsChangedAt: old, serverAnnotationsRev: old, serverAnnotationCount: 2,
    }));
    if (duringSync === 'prior-edit') {
      updateOfflineReaderBookmarkTitle(id, 2, 'sent');
      updateOfflineReaderAnnotation(id, 2, { note: 'sent' });
      vi.setSystemTime(Date.now() + 1);
    }
    const change = () => {
      updateOfflineReaderBookmarkTitle(id, 1, 'new');
      updateOfflineReaderAnnotation(id, 1, { note: 'new' });
    };
    if (duringSync === 'same-pass') {
      vi.mocked(fetchReaderBookSyncMeta).mockImplementationOnce(async () => {
        change();
        return syncedMeta({ bookmarksRev: newer, annotationsRev: newer, bookmarkCount: 1, annotationCount: 1 });
      });
    } else if (duringSync) {
      vi.mocked(fetchReaderBookmarks).mockResolvedValue(bookmarks);
      vi.mocked(fetchReaderAnnotations).mockResolvedValue(annotations);
      vi.mocked(fetchReaderBookSyncMeta).mockImplementationOnce(async () => {
        change();
        return syncedMeta({ bookmarksRev: old, annotationsRev: old, bookmarkCount: 2, annotationCount: 2 });
      });
      await syncOfflineReaderForBook(config, id);
    } else {
      change();
    }
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: newer, annotationsRev: newer, bookmarkCount: 1, annotationCount: 1,
    }));
    vi.mocked(fetchReaderBookmarks).mockResolvedValue(bookmarks.slice(0, 1));
    vi.mocked(fetchReaderAnnotations).mockResolvedValue(annotations.slice(0, 1));
    await syncOfflineReaderForBook(config, id);
    expect(addReaderBookmarkApi).not.toHaveBeenCalled();
    expect(addReaderAnnotationApi).not.toHaveBeenCalled();
    expect(readOfflineReaderData(id)).toMatchObject({ bookmarks: [{ title: 'new' }], annotations: [{ note: 'new' }] });
  });

  it('queues edits even if collection counts did not change', () => {
    const id = 'offline-edit';
    writeOfflineReaderData(id, localBase({
      bookmarks: [{ id: 5, position: 'A', title: 'Old' }],
      annotations: [{ id: 8, cfi: 'B', text: 'Quote', note: 'Old', color: 'yellow' }],
      serverBookmarkCount: 1, serverAnnotationCount: 1,
    }));
    updateOfflineReaderBookmarkTitle(id, 5, 'New');
    updateOfflineReaderAnnotation(id, 8, { note: 'New', color: 'green' });
    expect(readOfflineReaderData(id)).toMatchObject({ bookmarksDirty: true, annotationsDirty: true });
    expect(bookHasPendingSync(id)).toBe(true);
  });

  it('retries deletion of the last bookmark and annotation after a temporary outage', async () => {
    const bookId = 'delete-last-retry';
    const cfi = 'epubcfi(/6/2)';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [], annotations: [], bookmarksDirty: true, annotationsDirty: true,
      deletedBookmarkPositions: [cfi], deletedAnnotationCfis: [cfi],
    }));
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([{ id: 5, position: cfi, title: 'Bookmark' }]);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([{ id: 8, cfi, text: 'Quote', note: 'Note', color: 'yellow' }]);
    vi.mocked(deleteReaderBookmarkApi).mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValue(undefined);
    vi.mocked(deleteReaderAnnotationApi).mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValue(undefined);

    await syncOfflineReaderForBook(config, bookId);
    expect(readOfflineReaderData(bookId)).toMatchObject({
      bookmarks: [], annotations: [], deletedBookmarkPositions: [cfi], deletedAnnotationCfis: [cfi],
    });
    expect(bookHasPendingSync(bookId)).toBe(true);
    await syncOfflineReaderForBook(config, bookId);
    expect(deleteReaderBookmarkApi).toHaveBeenCalledTimes(2);
    expect(deleteReaderAnnotationApi).toHaveBeenCalledTimes(2);
    expect(readOfflineReaderData(bookId)).toMatchObject({
      bookmarks: [], annotations: [], deletedBookmarkPositions: [], deletedAnnotationCfis: [],
    });
  });

  it('marks a failed bookmark title patch dirty so the next full sync retries it', async () => {
    const bookId = 'failed-bookmark-title-retry';
    const changedAt = '2026-12-19T01:00:00.000Z';
    const serverRev = '2026-12-19T00:00:00.000Z';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [{ id: 5, position: 'epubcfi(/6/2)', title: 'Local Rename' }],
      bookmarksChangedAt: changedAt,
      serverBookmarksRev: serverRev,
      serverBookmarkCount: 1,
    }));
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: serverRev,
      bookmarkCount: 1,
    }));
    vi.mocked(fetchReaderBookmarks).mockResolvedValue([
      { id: 5, position: 'epubcfi(/6/2)', title: 'Old server title' },
    ]);
    vi.mocked(patchReaderBookmarkApi).mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValue(undefined);

    await syncOfflineReaderForBook(config, bookId);
    const afterFailure = readOfflineReaderData(bookId);
    expect(afterFailure.bookmarks[0]?.title).toBe('Local Rename');
    expect(afterFailure.bookmarksDirty).toBe(true);
    expect(bookHasPendingSync(bookId)).toBe(true);

    await syncOfflineReaderForBook(config, bookId);
    expect(patchReaderBookmarkApi).toHaveBeenCalledTimes(2);
    expect(readOfflineReaderData(bookId).bookmarksDirty).toBe(false);
  });

  it('marks a failed annotation note/color patch dirty so the next full sync retries it', async () => {
    const bookId = 'failed-annotation-note-retry';
    const changedAt = '2026-12-19T01:00:00.000Z';
    const serverRev = '2026-12-19T00:00:00.000Z';
    writeOfflineReaderData(bookId, localBase({
      bookmarks: [],
      annotations: [{ id: 8, cfi: 'epubcfi(/6/3)', text: 'Quote', note: 'Local note', color: 'yellow' }],
      annotationsChangedAt: changedAt,
      serverAnnotationsRev: serverRev,
      serverAnnotationCount: 1,
    }));
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: '1970-01-01T00:00:00.000Z',
      bookmarkCount: 0,
      annotationsRev: serverRev,
      annotationCount: 1,
    }));
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([
      { id: 8, cfi: 'epubcfi(/6/3)', text: 'Quote', note: 'Old server note', color: 'yellow' },
    ]);
    vi.mocked(patchReaderAnnotationApi).mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValue(undefined);

    await syncOfflineReaderForBook(config, bookId);
    const afterFailure = readOfflineReaderData(bookId);
    expect(afterFailure.annotations[0]?.note).toBe('Local note');
    expect(afterFailure.annotationsDirty).toBe(true);
    expect(bookHasPendingSync(bookId)).toBe(true);

    await syncOfflineReaderForBook(config, bookId);
    expect(patchReaderAnnotationApi).toHaveBeenCalledTimes(2);
    expect(readOfflineReaderData(bookId).annotationsDirty).toBe(false);
  });

  it('does not overwrite a newer pending prompt snapshot with the older one fetched by an in-flight sync', async () => {
    const bookId = 'prompt-snapshot-refresh-race';
    const p3 = serverPos({
      revision: 3, position: 'epubcfi(/6/6)', progress: 30, fraction: 0.3,
      updatedAt: '2026-12-19T00:30:00.000Z', sessionId: 'phone-3',
    });
    const p4 = serverPos({
      revision: 4, position: 'epubcfi(/6/8)', progress: 40, fraction: 0.4,
      updatedAt: '2026-12-19T00:40:00.000Z', sessionId: 'phone-4',
    });
    const p5 = serverPos({
      revision: 5, position: 'epubcfi(/6/10)', progress: 50, fraction: 0.5,
      updatedAt: '2026-12-19T00:50:00.000Z', sessionId: 'phone-5',
    });
    writeOfflineReaderData(bookId, localBase({
      serverRevision: 3,
      baseRevision: 2,
      positionDirty: false,
      pendingCrossDevicePrompt: true,
      serverPosition: p3.position,
      serverPositionUpdatedAt: p3.updatedAt,
      serverPositionProgress: p3.progress,
      serverPositionFraction: p3.fraction,
      serverSessionId: p3.sessionId,
      bookmarks: [],
      bookmarksChangedAt: null,
      serverBookmarksRev: '1970-01-01T00:00:00.000Z',
      serverBookmarkCount: 0,
    }));
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: '1970-01-01T00:00:00.000Z',
      annotationsRev: '1970-01-01T00:00:00.000Z',
      bookmarkCount: 0,
      annotationCount: 0,
      positionUpdatedAt: p4.updatedAt,
      positionRevision: 4,
    }));
    vi.mocked(fetchReadingPosition).mockResolvedValue(p4);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([]);
    let first = true;
    vi.mocked(fetchReaderBookmarks).mockImplementation(async () => {
      if (first) {
        first = false;
        const current = readOfflineReaderData(bookId);
        // Opening the reader while the sync awaits collections observes and stores revision 5.
        writeOfflineReaderData(bookId, writeServerSnapshotForDeferredPrompt(current, p5));
      }
      return [];
    });

    await syncOfflineReaderForBook(config, bookId);
    const after = readOfflineReaderData(bookId);
    expect(after.serverRevision).toBe(5);
    expect(after.serverPosition).toBe(p5.position);
    expect(after.serverPositionUpdatedAt).toBe(p5.updatedAt);
  });

  it('skipPosition sync does not overwrite a newer pending prompt snapshot observed during collection fetch', async () => {
    const bookId = 'prompt-snapshot-skip-position-race';
    const p3 = serverPos({
      revision: 3, position: 'epubcfi(/6/6)', progress: 30, fraction: 0.3,
      updatedAt: '2026-12-19T00:30:00.000Z', sessionId: 'phone-3',
    });
    const p4 = serverPos({
      revision: 4, position: 'epubcfi(/6/8)', progress: 40, fraction: 0.4,
      updatedAt: '2026-12-19T00:40:00.000Z', sessionId: 'phone-4',
    });
    const p5 = serverPos({
      revision: 5, position: 'epubcfi(/6/10)', progress: 50, fraction: 0.5,
      updatedAt: '2026-12-19T00:50:00.000Z', sessionId: 'phone-5',
    });
    writeOfflineReaderData(bookId, localBase({
      serverRevision: 3,
      baseRevision: 2,
      positionDirty: false,
      pendingCrossDevicePrompt: true,
      serverPosition: p3.position,
      serverPositionUpdatedAt: p3.updatedAt,
      serverPositionProgress: p3.progress,
      serverPositionFraction: p3.fraction,
      serverSessionId: p3.sessionId,
      bookmarks: [],
      bookmarksChangedAt: null,
      serverBookmarksRev: '1970-01-01T00:00:00.000Z',
      serverBookmarkCount: 0,
    }));
    vi.mocked(fetchReaderBookSyncMeta).mockResolvedValue(syncedMeta({
      bookmarksRev: '1970-01-01T00:00:00.000Z',
      annotationsRev: '1970-01-01T00:00:00.000Z',
      bookmarkCount: 0,
      annotationCount: 0,
      positionUpdatedAt: p4.updatedAt,
      positionRevision: 4,
    }));
    vi.mocked(fetchReadingPosition).mockResolvedValue(p4);
    vi.mocked(fetchReaderAnnotations).mockResolvedValue([]);
    let first = true;
    vi.mocked(fetchReaderBookmarks).mockImplementation(async () => {
      if (first) {
        first = false;
        const current = readOfflineReaderData(bookId);
        writeOfflineReaderData(bookId, writeServerSnapshotForDeferredPrompt(current, p5));
      }
      return [];
    });

    await syncOfflineReaderForBook(config, bookId, undefined, { skipPosition: true });
    const after = readOfflineReaderData(bookId);
    expect(after.serverRevision).toBe(5);
    expect(after.serverPosition).toBe(p5.position);
    expect(after.serverSessionId).toBe('phone-5');
    expect(after.serverPositionUpdatedAt).toBe(p5.updatedAt);
    expect(after.pendingCrossDevicePrompt).toBe(true);
  });
});
