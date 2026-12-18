// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { Book } from '../../types';

const native = vi.hoisted(() => ({
  pending: null as unknown,
  listener: null as ((payload: unknown) => void) | null,
  appStateListener: null as ((state: { isActive: boolean }) => void) | null,
  imported: 0,
  importExternalBookFromUri: vi.fn(),
  snackbarShow: vi.fn(),
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (event: string, listener: (state: { isActive: boolean }) => void) => {
      if (event === 'appStateChange') native.appStateListener = listener;
      return { remove: async () => {} };
    },
  },
}));

vi.mock('../../ui/Snackbar', () => ({
  useSnackbar: () => ({ show: native.snackbarShow }),
}));

vi.mock('../../lib/platform', () => ({
  isNativeApp: () => true,
  isAndroid: () => true,
  isDevBrowser: () => false,
}));

vi.mock('../../lib/launchIntent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/launchIntent')>();
  return {
    ...actual,
    LaunchIntent: {
      consumePending: async () => {
        const value = native.pending;
        native.pending = {};
        return value;
      },
      addListener: async (_event: string, listener: (payload: unknown) => void) => {
        native.listener = listener;
        return { remove: async () => {} };
      },
    },
  };
});

vi.mock('../../lib/importExternalBook', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/importExternalBook')>();
  return {
    ...actual,
    importExternalBookFromUri: (directory: unknown, uri: string) => {
      native.imported += 1;
      return native.importExternalBookFromUri(directory, uri);
    },
  };
});

import { useAndroidLaunch } from '../useAndroidLaunch';

const serverConfig = {
  url: 'http://test/',
  username: 'u',
  password: 'p',
  connectionStatus: 'connected' as const,
};

const storageDirectory = { label: 'Downloads', uri: 'downloads://INPXLibraryReader' };

const importedBook: Book = {
  id: 'local:import:test',
  title: 'Shared Book',
  author: '',
  ext: 'fb2',
  localFileName: 'Imports/shared.fb2',
  storageUri: 'downloads://INPXLibraryReader',
  contentUrl: '',
  coverUrl: '',
};

const payload = {
  action: 'view' as const,
  uri: 'content://downloads/document/shared.fb2',
  mimeType: 'application/fb2',
};

type LaunchOptions = Parameters<typeof useAndroidLaunch>[0];

function makeOptions(overrides: Partial<LaunchOptions> = {}) {
  return {
    ready: true,
    serverConfig,
    storageDirectory,
    localRecentReading: [],
    downloadedBooks: [] as Book[],
    onContinueBook: vi.fn(),
    onOpenBook: vi.fn(),
    onRegisterImportedBook: vi.fn(),
    onTabChange: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenBookDetails: vi.fn(),
    onRequestTtsAutostart: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  native.pending = null;
  native.listener = null;
  native.appStateListener = null;
  native.imported = 0;
  native.importExternalBookFromUri.mockReset();
  native.snackbarShow.mockClear();
});

afterEach(() => {
  cleanup();
  native.pending = null;
  native.listener = null;
  native.appStateListener = null;
});

describe('repeated VIEW launch intents for the same shared file', () => {
  it('reopens the existing import instead of ignoring a later VIEW intent', async () => {
    native.pending = payload;
    native.importExternalBookFromUri.mockResolvedValue(importedBook);
    let books: Book[] = [];
    const onOpenBook = vi.fn();
    const onRegisterImportedBook = vi.fn((book: Book) => {
      books = [book];
    });
    const options = makeOptions({ onOpenBook, onRegisterImportedBook });

    const { rerender } = renderHook(
      ({ downloadedBooks }: { downloadedBooks: Book[] }) => useAndroidLaunch({ ...options, downloadedBooks }),
      { initialProps: { downloadedBooks: [] as Book[] } },
    );

    await waitFor(() => expect(onOpenBook).toHaveBeenCalledTimes(1));
    expect(native.imported).toBe(1);
    await waitFor(() => expect(native.listener).toBeTruthy());
    await act(async () => { await Promise.resolve(); });

    // The app registers the imported book in downloadedBooks (as App does).
    rerender({ downloadedBooks: books });

    await act(async () => {
      native.listener?.(payload);
      await Promise.resolve();
    });
    await waitFor(() => expect(onOpenBook).toHaveBeenCalledTimes(2));

    expect(native.imported).toBe(1);
    expect(onOpenBook).toHaveBeenLastCalledWith(importedBook);
  });

  it('does not start a duplicate import for simultaneous VIEW intents of the same file', async () => {
    native.pending = payload;
    let resolveImport: (book: Book) => void = () => {};
    native.importExternalBookFromUri.mockImplementation(
      () => new Promise<Book>((resolve) => { resolveImport = resolve; }),
    );
    const onOpenBook = vi.fn();
    const { rerender } = renderHook(
      ({ downloadedBooks }: { downloadedBooks: Book[] }) => useAndroidLaunch({ ...makeOptions({ onOpenBook }), downloadedBooks }),
      { initialProps: { downloadedBooks: [] as Book[] } },
    );

    await waitFor(() => expect(native.imported).toBe(1));
    await waitFor(() => expect(native.listener).toBeTruthy());

    act(() => {
      native.listener?.(payload);
      native.listener?.(payload);
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(native.imported).toBe(1);
    expect(onOpenBook).not.toHaveBeenCalled();

    await act(async () => {
      resolveImport(importedBook);
      await Promise.resolve();
    });
    await waitFor(() => expect(onOpenBook).toHaveBeenCalledTimes(1));
    expect(native.imported).toBe(1);

    // Immediately after the import, before downloadedBooks re-renders, a repeat opens the
    // remembered import instead of starting a second import.
    await act(async () => {
      native.listener?.(payload);
      await Promise.resolve();
    });
    await waitFor(() => expect(onOpenBook).toHaveBeenCalledTimes(2));
    expect(native.imported).toBe(1);

    // Once the book is visible in downloadedBooks, another repeat still opens it without import.
    rerender({ downloadedBooks: [importedBook] });
    await act(async () => {
      native.listener?.(payload);
      await Promise.resolve();
    });
    await waitFor(() => expect(onOpenBook).toHaveBeenCalledTimes(3));
    expect(native.imported).toBe(1);
  });
});
