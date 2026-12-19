// @vitest-environment happy-dom
import { it, expect, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('../bookDownload', () => ({
  assertDownloadedBookReadable: vi.fn(),
  buildChaptersJson: vi.fn(async () => '[]'),
  enrichBookForDownload: vi.fn(async (_config: unknown, book: unknown) => book),
  fetchBookBinary: fetchMock,
}));
vi.mock('../inpxClient', () => ({
  isAuthError: () => false,
  normalizeBaseUrl: (url: string) => String(url || '').replace(/\/+$/, ''),
}));
vi.mock('../storageDirectory', () => ({
  checkStorageAccess: vi.fn(async () => ({ ok: true })),
  isStoragePermissionError: () => false,
  STORAGE_PERMISSION_REVOKED_MSG: 'storage revoked',
}));
vi.mock('idb-keyval', () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => {}),
}));
vi.mock('../downloadNotification', () => ({
  notifyDownloadProgress: vi.fn(), notifyDownloadStart: vi.fn(), notifyDownloadStop: vi.fn(),
}));
vi.mock('../storageSpace', () => ({ assertEnoughStorage: vi.fn(async () => {}) }));
vi.mock('../platform', () => ({ isNativeApp: () => false }));
vi.mock('../nativeDownload', () => ({
  assertDownloadedBookReadableNative: vi.fn(), downloadBookToStorageNative: vi.fn(),
}));
vi.mock('../bookStorage', () => ({
  bookStorageRelativePath: () => 'book.fb2', removeBookFromDirectory: vi.fn(async () => {}),
}));
vi.mock('../downloadFormatPreference', () => ({
  downloadFormatFallback: () => null, resolveBookDownloadFormat: () => null,
}));
vi.mock('../../i18n', () => ({ t: (key: string) => key }));

it('requeues a download when reconnect happens before the offline abort rejection arrives', async () => {
  const { downloadQueue } = await import('../downloadQueue');
  let rejectFirst: ((error: unknown) => void) | null = null;
  fetchMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
  fetchMock.mockImplementationOnce(() => new Promise(() => {}));
  const serverConfig = {
    url: 'http://192.168.1.10:3000', username: 'reader', connectionStatus: 'connected' as const,
  };
  const storageDirectory = { uri: 'file:///storage/emulated/0/books', label: 'Internal' };
  downloadQueue.configure({
    serverConfig,
    storageDirectory,
    canDownload: true,
    onComplete: async () => undefined,
  });
  downloadQueue.enqueue({ id: 'offline-race-book', title: 'Race', author: 'Author', ext: 'fb2' });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

  downloadQueue.configure({
    serverConfig, storageDirectory, canDownload: false, onComplete: async () => undefined,
  });
  downloadQueue.configure({
    serverConfig, storageDirectory, canDownload: true, onComplete: async () => undefined,
  });
  rejectFirst!(new DOMException('The operation was aborted', 'AbortError'));

  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  const job = downloadQueue.getJob('offline-race-book');
  expect(['queued', 'downloading']).toContain(job?.status);
  expect(job?.error).toBeNull();
  expect(job?.finishedAt).toBeNull();
});
