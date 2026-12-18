import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as localDb from '../localDb';
import {
  __resetOfflineReaderCacheForTests,
  applyIframeReaderStore,
  readOfflineReaderData,
  writeOfflineReaderData,
  type OfflineReaderData,
} from '../offlineReaderStore';
import { applyServerPositionToLocal } from '../positionApply';
import { shouldPromptLiveCrossDevice } from '../../../public/inpx-reader/reader-shared/position-revision.js';

const lsStore = new Map<string, string>();
const lsKeys: string[] = [];

function mockLocalStorage() {
  vi.stubGlobal('localStorage', {
    get length() { return lsKeys.length; },
    key: (index: number) => lsKeys[index] ?? null,
    getItem: (key: string) => lsStore.get(key) ?? null,
    setItem: (key: string, value: string) => { if (!lsStore.has(key)) lsKeys.push(key); lsStore.set(key, value); },
    removeItem: (key: string) => {
      lsStore.delete(key);
      const i = lsKeys.indexOf(key);
      if (i >= 0) lsKeys.splice(i, 1);
    },
    clear: () => { lsStore.clear(); lsKeys.length = 0; },
  });
}

const baseLocal: Partial<OfflineReaderData> = {
  positionVersion: 4,
  serverRevision: 3,
  baseRevision: 3,
  positionDirty: false,
  position: 'epubcfi(/6/4)',
  progress: 10,
  fraction: 0.1,
  positionChangedAt: '2026-12-13T12:00:00.000Z',
  positionSessionId: 'tablet-session',
  dismissedServerRevision: 3,
  dismissedServerSessionId: 'phone-session',
  bookmarks: [],
  annotations: [],
};

describe('dismissed live holder session', () => {
  beforeEach(() => {
    lsStore.clear();
    lsKeys.length = 0;
    mockLocalStorage();
    __resetOfflineReaderCacheForTests();
    vi.spyOn(localDb, 'upsertReaderData').mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('a page-turn payload without dismissedServerSessionId does not wipe the host holder binding', () => {
    const bookId = 'holder-session-page-turn';
    writeOfflineReaderData(bookId, baseLocal as OfflineReaderData);
    // The iframe after a page turn sends dismissedServerRevision=0 but no sessionId key; an own
    // `undefined` property here would normalize to null and erase the host's holder id.
    applyIframeReaderStore(bookId, {
      positionDirty: true,
      position: 'epubcfi(/6/9)',
      progress: 50,
      fraction: 0.5,
      positionChangedAt: '2026-12-13T12:05:00.000Z',
      serverRevision: 3,
      baseRevision: 3,
      dismissedServerRevision: 0,
      pendingCrossDevicePrompt: false,
    });
    const after = readOfflineReaderData(bookId);
    expect(after.dismissedServerSessionId).toBe('phone-session');
    expect(shouldPromptLiveCrossDevice('tablet-session', after, {
      revision: 4,
      sessionId: 'phone-session',
      position: 'epubcfi(/6/14)',
      progress: 70,
      fraction: 0.7,
      updatedAt: '2026-12-13T12:06:00.000Z',
    })).toBe(false);
  });

  it('accepting a server position clears the previous dismissed holder session', () => {
    const applied = applyServerPositionToLocal(baseLocal as OfflineReaderData, {
      positionVersion: 4,
      revision: 4,
      position: 'epubcfi(/6/14)',
      progress: 70,
      fraction: 0.7,
      updatedAt: '2026-12-13T12:06:00.000Z',
      sessionId: 'tablet-session',
    });
    expect(applied.dismissedServerRevision).toBeNull();
    expect(applied.dismissedServerSessionId).toBeNull();
  });
});
