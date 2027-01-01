// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useAppSync } from '../useAppSync';
import { requestBackgroundSync } from '../../lib/backgroundSync';
import type { Book } from '../../types';

vi.mock('../../lib/backgroundSync', () => ({
  requestBackgroundSync: vi.fn(async () => ({ ok: true })),
  shouldRunPeriodicSync: vi.fn(async () => false),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('@capacitor/app', () => ({ App: {} }));
vi.mock('../../lib/offlineReaderStore', () => ({ flushOfflineReaderStore: vi.fn() }));

it('checks the index once when file scanning finishes after connecting', () => {
  const activeReaderRef = { current: null };
  const { rerender, unmount } = renderHook((books: Book[]) => useAppSync({
    canReadOnline: true,
    connectionStatus: 'connected',
    serverConfig: { url: 'http://test', connectionStatus: 'connected', username: 'test', password: '' },
    downloadedBooksWithFile: books,
    inpxServer: { refresh: vi.fn() },
    activeReaderRef,
  }), { initialProps: [] as Book[] });
  const book = { id: 'a', title: 'Test', author: '', ext: 'epub' } as Book;
  rerender([book]);
  rerender([{ ...book }]);
  expect(requestBackgroundSync).toHaveBeenCalledTimes(2);
  expect(requestBackgroundSync).toHaveBeenLastCalledWith(expect.objectContaining({ bookIds: ['a'] }));
  unmount();
});
