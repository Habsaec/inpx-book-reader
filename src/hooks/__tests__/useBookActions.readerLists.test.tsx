// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';

const { snackbarShow } = vi.hoisted(() => ({ snackbarShow: vi.fn() }));

vi.mock('../../ui/Dialog', () => ({
  useDialog: () => ({
    confirm: async () => true,
    dismiss: () => {},
  }),
}));

vi.mock('../../ui/Snackbar', () => ({
  useSnackbar: () => ({ show: snackbarShow }),
}));

vi.mock('../../lib/platform', () => ({
  isNativeApp: () => false,
  isAndroid: () => false,
  isDevBrowser: () => true,
}));

import { useBookActions } from '../useBookActions';
import {
  __resetOfflineReaderCacheForTests,
  readOfflineReaderData,
  writeOfflineReaderData,
  type OfflineReaderAnnotation,
  type OfflineReaderBookmark,
} from '../../lib/offlineReaderStore';

const serverConfig = {
  url: 'http://test/',
  username: 'u',
  password: 'p',
  connectionStatus: 'connected' as const,
};

type BookActionsOptions = Parameters<typeof useBookActions>[0];
type InpxServer = BookActionsOptions['inpxServer'];

function makeServer() {
  const mocks = {
    deleteReaderBookmark: vi.fn(async () => true),
    patchReaderBookmark: vi.fn(async () => true),
    deleteAnnotation: vi.fn(async () => true),
    patchAnnotation: vi.fn(async () => true),
    addReaderBookmark: vi.fn(async () => 101),
    addAnnotation: vi.fn(async () => 202),
  };
  const inpxServer = {
    readingProgress: new Map<string, number>(),
    readIds: new Set<string>(),
    ...mocks,
  } as unknown as InpxServer;
  return { inpxServer, mocks };
}

function renderActions(inpxServer: InpxServer, overrides: Partial<BookActionsOptions> = {}) {
  return renderHook(() => useBookActions({
    downloadedBooks: [],
    setDownloadedBooks: vi.fn() as never,
    progressList: [],
    setProgressList: vi.fn() as never,
    setBookmarks: vi.fn() as never,
    setHighlights: vi.fn() as never,
    setShelves: vi.fn() as never,
    setFavoriteAuthors: vi.fn() as never,
    setFavoriteSeries: vi.fn() as never,
    storageDirectory: null,
    serverConfig,
    canReadOnline: true,
    isOnline: true,
    inpxServer,
    profile: null,
    onAuthExpired: () => {},
    onConnectionLost: () => {},
    ...overrides,
  }));
}

const DOWNLOADED_BOOK = 'downloaded-book';
const SERVER_ONLY_BOOK = 'server-book';

function seedLocalReaderData(): {
  bookmark: OfflineReaderBookmark;
  annotation: OfflineReaderAnnotation;
} {
  const bookmark: OfflineReaderBookmark = {
    id: 11,
    position: 'epubcfi(/6/4)',
    title: 'Chapter 1',
  };
  const annotation: OfflineReaderAnnotation = {
    id: 12,
    cfi: 'epubcfi(/6/8)',
    text: 'quote',
    note: 'old note',
    color: 'yellow',
  };
  writeOfflineReaderData(DOWNLOADED_BOOK, {
    ...readOfflineReaderData(DOWNLOADED_BOOK),
    bookmarks: [bookmark],
    annotations: [annotation],
  });
  return { bookmark, annotation };
}

beforeEach(() => {
  __resetOfflineReaderCacheForTests();
  localStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  __resetOfflineReaderCacheForTests();
  localStorage.clear();
});

describe('reader bookmark/annotation mutations from the My Books panels', () => {
  it('sends deletes and edits for rows that exist only on the server', async () => {
    const { inpxServer, mocks } = makeServer();
    const { result } = renderActions(inpxServer);

    expect(readOfflineReaderData(SERVER_ONLY_BOOK).bookmarks).toEqual([]);
    expect(readOfflineReaderData(SERVER_ONLY_BOOK).annotations).toEqual([]);

    await result.current.handleRemoveReaderBookmark(SERVER_ONLY_BOOK, 7);
    await result.current.handleRemoveReaderAnnotation(SERVER_ONLY_BOOK, 9);
    await result.current.handleUpdateReaderAnnotation(SERVER_ONLY_BOOK, 9, { note: 'edited' });
    await result.current.handleUpdateReaderBookmark(SERVER_ONLY_BOOK, 7, 'renamed');

    expect(mocks.deleteReaderBookmark).toHaveBeenCalledWith(SERVER_ONLY_BOOK, 7);
    expect(mocks.deleteAnnotation).toHaveBeenCalledWith(SERVER_ONLY_BOOK, 9);
    expect(mocks.patchAnnotation).toHaveBeenCalledWith(SERVER_ONLY_BOOK, 9, { note: 'edited' });
    expect(mocks.patchReaderBookmark).toHaveBeenCalledWith(SERVER_ONLY_BOOK, 7, 'renamed');

    // No local row existed: do not invent a local copy or a tombstone for it.
    expect(readOfflineReaderData(SERVER_ONLY_BOOK)).toMatchObject({
      bookmarks: [],
      annotations: [],
      deletedBookmarkPositions: [],
      deletedAnnotationCfis: [],
    });
  });

  it('reports failure for server-only deletes/edits when offline or the PATCH rejects', async () => {
    const { inpxServer, mocks } = makeServer();
    const offline = renderActions(inpxServer, { canReadOnline: false, isOnline: false });
    expect(await offline.result.current.handleRemoveReaderBookmark(SERVER_ONLY_BOOK, 7)).toBe(false);
    expect(await offline.result.current.handleUpdateReaderBookmark(SERVER_ONLY_BOOK, 7, 'renamed')).toBe(false);
    expect(await offline.result.current.handleRemoveReaderAnnotation(SERVER_ONLY_BOOK, 9)).toBe(false);
    expect(await offline.result.current.handleUpdateReaderAnnotation(SERVER_ONLY_BOOK, 9, { note: 'x' })).toBe(false);
    expect(mocks.patchReaderBookmark).not.toHaveBeenCalled();
    expect(mocks.patchAnnotation).not.toHaveBeenCalled();

    mocks.patchReaderBookmark.mockRejectedValueOnce(new Error('network'));
    mocks.patchAnnotation.mockRejectedValueOnce(new Error('network'));
    const online = renderActions(inpxServer, { canReadOnline: true, isOnline: true });
    expect(await online.result.current.handleUpdateReaderBookmark(SERVER_ONLY_BOOK, 7, 'renamed')).toBe(false);
    expect(await online.result.current.handleUpdateReaderAnnotation(SERVER_ONLY_BOOK, 9, { note: 'x' })).toBe(false);
    expect(await online.result.current.handleUpdateReaderBookmark(SERVER_ONLY_BOOK, 7, 'renamed')).toBe(true);
  });

  it('keeps the local tombstone and undo for a downloaded bookmark', async () => {
    const { bookmark } = seedLocalReaderData();
    const { inpxServer, mocks } = makeServer();
    const { result } = renderActions(inpxServer);

    await result.current.handleRemoveReaderBookmark(DOWNLOADED_BOOK, bookmark.id);

    expect(mocks.deleteReaderBookmark).toHaveBeenCalledWith(DOWNLOADED_BOOK, bookmark.id);
    let local = readOfflineReaderData(DOWNLOADED_BOOK);
    expect(local.bookmarks).toEqual([]);
    expect(local.deletedBookmarkPositions).toContain(bookmark.position);
    expect(snackbarShow).toHaveBeenCalledTimes(1);
    const undo = snackbarShow.mock.calls[0]?.[1] as { onClick: () => void } | undefined;
    expect(undo?.onClick).toBeTypeOf('function');

    act(() => undo?.onClick());

    await waitFor(() => expect(readOfflineReaderData(DOWNLOADED_BOOK).bookmarks).toHaveLength(1));
    local = readOfflineReaderData(DOWNLOADED_BOOK);
    expect(local.deletedBookmarkPositions).not.toContain(bookmark.position);
    expect(local.bookmarks[0]).toMatchObject({ position: bookmark.position, title: bookmark.title });
    expect(mocks.addReaderBookmark).toHaveBeenCalledWith(DOWNLOADED_BOOK, bookmark.position, bookmark.title);
    await waitFor(() => expect(readOfflineReaderData(DOWNLOADED_BOOK).bookmarks[0]?.id).toBe(101));
  });

  it('keeps the local tombstone and undo for a downloaded annotation', async () => {
    const { annotation } = seedLocalReaderData();
    const { inpxServer, mocks } = makeServer();
    const { result } = renderActions(inpxServer);

    await result.current.handleRemoveReaderAnnotation(DOWNLOADED_BOOK, annotation.id);

    expect(mocks.deleteAnnotation).toHaveBeenCalledWith(DOWNLOADED_BOOK, annotation.id);
    let local = readOfflineReaderData(DOWNLOADED_BOOK);
    expect(local.annotations).toEqual([]);
    expect(local.deletedAnnotationCfis).toContain(annotation.cfi);
    expect(snackbarShow).toHaveBeenCalledTimes(1);
    const undo = snackbarShow.mock.calls[0]?.[1] as { onClick: () => void } | undefined;
    expect(undo?.onClick).toBeTypeOf('function');

    act(() => undo?.onClick());

    await waitFor(() => expect(readOfflineReaderData(DOWNLOADED_BOOK).annotations).toHaveLength(1));
    local = readOfflineReaderData(DOWNLOADED_BOOK);
    expect(local.deletedAnnotationCfis).not.toContain(annotation.cfi);
    expect(local.annotations[0]).toMatchObject({
      cfi: annotation.cfi,
      text: annotation.text,
      note: annotation.note,
      color: annotation.color,
    });
    expect(mocks.addAnnotation).toHaveBeenCalledWith(
      DOWNLOADED_BOOK,
      annotation.cfi,
      annotation.text,
      annotation.note,
      annotation.color,
    );
    await waitFor(() => expect(readOfflineReaderData(DOWNLOADED_BOOK).annotations[0]?.id).toBe(202));
  });

  it('updates a downloaded annotation locally and patches the server', async () => {
    const { annotation } = seedLocalReaderData();
    const { inpxServer, mocks } = makeServer();
    const { result } = renderActions(inpxServer);

    await result.current.handleUpdateReaderAnnotation(DOWNLOADED_BOOK, annotation.id, {
      note: 'new note',
      color: 'green',
    });

    expect(mocks.patchAnnotation).toHaveBeenCalledWith(DOWNLOADED_BOOK, annotation.id, {
      note: 'new note',
      color: 'green',
    });
    expect(readOfflineReaderData(DOWNLOADED_BOOK).annotations[0]).toMatchObject({
      id: annotation.id,
      note: 'new note',
      color: 'green',
    });
  });
});
