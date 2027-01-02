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

it('restores a paused download after a long offline restart even if connectivity returned before IDB loaded', async () => {
  vi.resetModules();
  const { get } = await import('idb-keyval');
  const { downloadQueue, downloadQueueServerKey, DOWNLOAD_OFFLINE_MSG } = await import('../downloadQueue');
  const serverConfig = { url: 'http://library', username: 'reader', connectionStatus: 'connected' as const };
  const book = { id: 'restart', title: 'Restart', author: 'A', ext: 'fb2' };
  const paused = { id: book.id, book, status: 'error', error: DOWNLOAD_OFFLINE_MSG, finishedAt: Date.now() - 120000 };
  vi.mocked(get).mockResolvedValueOnce({ serverKey: downloadQueueServerKey(serverConfig), jobs: [
    paused, { ...paused, id: 'failed', error: 'disk full' },
  ] });
  fetchMock.mockClear().mockImplementationOnce(() => new Promise(() => {}));
  const loading = downloadQueue.hydrate();
  downloadQueue.configure({ serverConfig, storageDirectory: { uri: 'file:///books', label: 'Internal' },
    canDownload: true, onComplete: async () => undefined });
  await loading;
  expect(downloadQueue.getJob(book.id)?.status).toBe('downloading');
  expect(downloadQueue.getJob('failed')).toBeUndefined();
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
});

it('merges a queued job when another download started during storage read', async () => {
  vi.resetModules();
  const { get } = await import('idb-keyval');
  const { downloadQueue, downloadQueueServerKey } = await import('../downloadQueue');
  const serverConfig = { url: 'http://library', username: 'reader', connectionStatus: 'connected' as const };
  const book = { id: 'existing', title: 'Old', author: 'A', ext: 'fb2' };
  let release!: () => void;
  vi.mocked(get).mockImplementationOnce(() => new Promise<any>(resolve => {
    release = () => resolve({ serverKey: downloadQueueServerKey(serverConfig), jobs: [{ id: book.id, book, status: 'queued' }] });
  }));
  fetchMock.mockClear().mockImplementation(() => new Promise(() => {}));
  downloadQueue.configure({ serverConfig, storageDirectory: { uri: 'file:///books', label: 'Internal' },
    canDownload: true, onComplete: async () => undefined });
  const loading = downloadQueue.hydrate();
  downloadQueue.enqueue({ ...book, id: 'new' });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  release();
  await loading;
  expect(downloadQueue.getJob('existing')?.status).toBe('downloading');
  expect(downloadQueue.getJob('new')?.status).toBe('downloading');
});
