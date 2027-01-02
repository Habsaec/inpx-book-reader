import { beforeEach, describe, expect, it, vi } from 'vitest';

const idb = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
  get: async (key: string) => idb.get(key) ?? undefined,
  set: async (key: string, value: unknown) => {
    idb.set(key, value);
  },
  del: async (key: string) => {
    idb.delete(key);
  },
}));

vi.mock('../platform', () => ({
  isNativeApp: () => false,
}));

import {
  removeCoverFromDirectory, resolveCoverUrl, peekCoverMemory,
  saveCoverToDirectory,
} from '../coverCache';

function coverBlob(): Blob {
  return new Blob([new Uint8Array(64).fill(1)], { type: 'image/jpeg' });
}

describe('coverCache eviction', () => {
  beforeEach(() => {
    idb.clear();
  });

  it('does not cache an offline preview as a full-size cover', async () => {
    await saveCoverToDirectory({ uri: 'x', label: '' }, 'preview', coverBlob(), 'thumb');
    expect(await resolveCoverUrl({ bookId: 'preview', variant: 'full' })).toBeTruthy();
    expect(peekCoverMemory('preview', 'full')).toBeNull();
  });

  it('revokes object URLs of evicted memory entries', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const first = await saveCoverToDirectory({ uri: 'x', label: '' }, 'evict-1', coverBlob(), 'thumb');
    expect(first).toMatch(/^blob:/);
    for (let i = 2; i <= 257; i += 1) {
      await saveCoverToDirectory({ uri: 'x', label: '' }, `evict-${i}`, coverBlob(), 'thumb');
    }
    expect(revoke).toHaveBeenCalledWith(first);
    revoke.mockRestore();
  });

  it('keeps the IDB LRU list free of explicitly deleted entries', async () => {
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    for (let i = 1; i <= 402; i += 1) {
      await saveCoverToDirectory({ uri: 'x', label: '' }, `book-${i}`, coverBlob(), 'thumb');
    }
    expect(idb.has('inpx_img_cover:thumb:book-1')).toBe(false);
    expect(idb.has('inpx_img_cover:thumb:book-402')).toBe(true);
    expect(idb.has('inpx_img_cover:thumb:book-200')).toBe(true);

    await removeCoverFromDirectory({ uri: 'x', label: '' }, 'book-200');
    expect(idb.has('inpx_img_cover:thumb:book-200')).toBe(false);
    const lru = idb.get('inpx_img_lru') as string[];
    expect(lru.includes('inpx_img_cover:thumb:book-200')).toBe(false);
    expect(lru.length).toBeLessThanOrEqual(400);
  });
});
