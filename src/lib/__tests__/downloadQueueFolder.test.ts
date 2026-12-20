// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { downloadQueue } from '../downloadQueue';
import { BookStorage } from '../bookStoragePlugin';
import { removeBookFromDirectory } from '../bookStorage';
import { enrichBookForDownload } from '../bookDownload';

vi.mock('../platform', () => ({ isNativeApp: () => true }));
vi.mock('idb-keyval', () => ({ set: async () => {} }));
vi.mock('../bookDownload', () => ({ enrichBookForDownload: vi.fn() }));
vi.mock('../inpxClient', () => ({
  authHeader: () => ({}), bookFileDownloadUrl: () => '/book',
  withServerBusyRetry: (fn: () => Promise<unknown>) => fn(),
  isAuthError: () => false, normalizeBaseUrl: (url: string) => url,
}));
vi.mock('../storageDirectory', () => ({
  checkStorageAccess: async () => ({ ok: true }), isStoragePermissionError: () => false,
}));
vi.mock('../downloadNotification', () => ({
  notifyDownloadProgress: vi.fn(), notifyDownloadStart: vi.fn(), notifyDownloadStop: vi.fn(),
}));
vi.mock('../storageSpace', () => ({ assertEnoughStorage: async () => {} }));
vi.mock('../bookStoragePlugin', () => ({ BookStorage: {
  addListener: async () => ({ remove: async () => {} }),
  cancelStorageDownload: async () => {},
  downloadUrlToStorage: vi.fn(), readStorageFileHeader: vi.fn(),
} }));
vi.mock('../bookStorage', () => ({
  bookStorageRelativePath: () => 'book.epub', removeBookFromDirectory: vi.fn(async () => {}),
}));
vi.mock('../downloadFormatPreference', () => ({
  downloadFormatFallback: () => null, resolveBookDownloadFormat: () => null,
}));

it.each(['metadata', 'transfer'])('keeps the initial EPUB folder when changed during %s', async stage => {
  const book = { id: 'race-' + stage, title: 'Book', author: 'A', ext: 'epub' };
  const old = 'file:///old';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(enrichBookForDownload).mockImplementationOnce(async () => {
    if (stage === 'metadata') await gate;
    return book;
  });
  vi.mocked(BookStorage.downloadUrlToStorage).mockImplementationOnce(async () => {
    if (stage === 'transfer') await gate;
    return { bytesWritten: 200, digestSha256: 'digest', statusCode: 200 };
  });
  vi.mocked(BookStorage.readStorageFileHeader).mockImplementationOnce(async ({ treeUri }) => {
    if (treeUri !== old) throw new Error('Missing EPUB in new folder');
    return { data: 'UEsDBA==' };
  });
  const complete = vi.fn(async () => {});
  const configure = (uri: string) => downloadQueue.configure({
    serverConfig: { url: 'http://example.test', username: 'reader', connectionStatus: 'connected' },
    storageDirectory: { uri, label: 'Books' }, canDownload: true,
    onComplete: uri === old ? complete : vi.fn(),
  });
  vi.clearAllMocks();
  configure(old);
  downloadQueue.enqueue(book);
  await vi.waitFor(() => expect(stage === 'metadata' ? enrichBookForDownload : BookStorage.downloadUrlToStorage).toHaveBeenCalled());
  configure('file:///new');
  release();
  await vi.waitFor(() => expect(BookStorage.readStorageFileHeader).toHaveBeenCalled());
  expect(vi.mocked(BookStorage.downloadUrlToStorage).mock.calls[0][0].treeUri).toBe(old);
  expect(vi.mocked(BookStorage.readStorageFileHeader).mock.calls[0][0].treeUri).toBe(old);
  expect(removeBookFromDirectory).not.toHaveBeenCalled();
  expect(complete).toHaveBeenCalledTimes(1);
  expect(downloadQueue.getJob(book.id)?.status).toBe('saved');
});
