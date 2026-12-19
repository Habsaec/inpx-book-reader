// @vitest-environment happy-dom
import { it, expect, vi } from 'vitest';

it('keeps in-memory reader state after localStorage quota failure on the next write', async () => {
  const key = 'inpx_offline_reader_book-1';
  localStorage.setItem('INPX_READER_CONFIG', JSON.stringify({ bookId: 'book-1' }));
  localStorage.setItem(key, JSON.stringify({
    position: 'old-cfi', fraction: 0.1, progress: 10, bookmarks: [], annotations: [],
  }));
  const realSetItem = window.localStorage.setItem.bind(window.localStorage);
  let failReaderWrites = false;
  vi.spyOn(window.localStorage, 'setItem').mockImplementation((name: string, value: string) => {
    if (failReaderWrites && name === key) throw new DOMException('quota', 'QuotaExceededError');
    return realSetItem(name, value);
  });
  const posted: Array<{ type?: string; data?: { position?: string; fraction?: number } }> = [];
  vi.spyOn(window.parent, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as { type?: string; data?: { position?: string; fraction?: number } });
  });

  await import('../../../public/inpx-reader/bootstrap.js');
  const readerWindow = window as unknown as {
    __READER_LOCAL_INIT__: Promise<unknown>;
    __READER_WRITE_POSITION__: (payload: Record<string, unknown>) => void;
  };
  await readerWindow.__READER_LOCAL_INIT__.catch(() => undefined);
  readerWindow.__READER_WRITE_POSITION__({ position: 'new-cfi', fraction: 0.5, progress: 50 });
  failReaderWrites = true;
  const localBase = `inpx-local://${encodeURIComponent('book-1')}`;
  const created = await window.fetch(`${localBase}/bookmarks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ position: 'new-bm-cfi', title: 'New bookmark' }),
  });
  expect(created.status).toBe(200);
  readerWindow.__READER_WRITE_POSITION__({ position: 'newest-cfi', fraction: 0.6, progress: 60 });

  const sync = posted.filter((message) => message?.type === 'inpx-reader-sync-store').at(-1);
  expect(sync?.data?.position).toBe('newest-cfi');
  expect(sync?.data?.fraction).toBe(0.6);
  const list = await (await window.fetch(`${localBase}/bookmarks`)).json() as Array<{ title?: string }>;
  expect(list.some((bookmark) => bookmark.title === 'New bookmark')).toBe(true);
});
