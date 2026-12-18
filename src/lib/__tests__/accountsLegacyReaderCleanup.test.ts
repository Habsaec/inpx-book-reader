import { describe, it, expect, vi, afterEach } from 'vitest';

function mockLocalStorage(entries: Record<string, string>) {
  const store = new Map(Object.entries(entries));
  const keys = Object.keys(entries);
  vi.stubGlobal('localStorage', {
    get length() { return keys.length; },
    key: (index: number) => keys[index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { if (!store.has(key)) keys.push(key); store.set(key, value); },
    removeItem: (key: string) => {
      store.delete(key);
      const i = keys.indexOf(key);
      if (i >= 0) keys.splice(i, 1);
    },
    clear: () => { store.clear(); keys.length = 0; },
  });
  return store;
}

afterEach(() => vi.unstubAllGlobals());

describe('account switch legacy reader snapshots', () => {
  it('clears transient inpx_offline_reader_* keys but keeps unrelated personal settings', async () => {
    const store = mockLocalStorage({
      'inpx_offline_reader_book-1': JSON.stringify({ bookmarks: [{ id: 5 }] }),
      'inpx_offline_reader_book-2': JSON.stringify({ position: 'old' }),
      'inpx-shelf-server-ids': 'keep',
    });
    const { clearLegacyReaderLocalStorageSnapshots } = await import('../accounts');
    clearLegacyReaderLocalStorageSnapshots();
    expect(store.has('inpx_offline_reader_book-1')).toBe(false);
    expect(store.has('inpx_offline_reader_book-2')).toBe(false);
    expect(store.get('inpx-shelf-server-ids')).toBe('keep');
  });
});
