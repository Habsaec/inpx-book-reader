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
import {
  acceptPendingPositionRevision,
  declinePendingPositionRevision,
} from '../../../public/inpx-reader/reader-shared/pending-position-revision.js';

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

  it('accepting a pending live prompt in the iframe clears the previously declined holder in the host store', () => {
    const bookId = 'holder-session-accept-q';
    writeOfflineReaderData(bookId, {
      ...baseLocal as OfflineReaderData,
      serverRevision: 7,
      baseRevision: 5,
      positionDirty: false,
      pendingCrossDevicePrompt: true,
      serverSessionId: 'phone-Q',
      serverPosition: 'epubcfi(/6/20)',
      serverPositionUpdatedAt: '2026-12-19T10:00:00.000Z',
      serverPositionProgress: 70,
      serverPositionFraction: 0.7,
      dismissedServerRevision: 6,
      dismissedServerSessionId: 'phone-P',
      position: 'epubcfi(/6/4)',
      progress: 20,
      fraction: 0.2,
    });
    const accepted = acceptPendingPositionRevision({
      ...readOfflineReaderData(bookId),
      pendingCrossDevicePrompt: false,
      crossDeviceResolvedAt: '2026-12-19T10:00:00.000Z',
      position: 'epubcfi(/6/20)',
      progress: 70,
      fraction: 0.7,
      positionDirty: false,
    }) as OfflineReaderData;
    // The iframe payload expresses its cleared dismissal as null and omits the session id.
    const payload = { ...accepted, dismissedServerRevision: 0 };
    delete (payload as Partial<OfflineReaderData>).dismissedServerSessionId;
    applyIframeReaderStore(bookId, payload);

    const after = readOfflineReaderData(bookId);
    expect(after.pendingCrossDevicePrompt).toBe(false);
    expect(after.dismissedServerRevision).toBeNull();
    expect(after.dismissedServerSessionId).toBeNull();
    expect(shouldPromptLiveCrossDevice('tablet-session', after, {
      revision: 8,
      sessionId: 'phone-P',
      position: 'epubcfi(/6/30)',
      progress: 85,
      fraction: 0.85,
      updatedAt: '2026-12-19T11:00:00.000Z',
    })).toBe(true);
  });

  it('declining a pending live prompt keeps its dismissed holder/revision and does not count as an accepted pull', () => {
    const bookId = 'holder-session-decline-q';
    writeOfflineReaderData(bookId, {
      ...baseLocal as OfflineReaderData,
      serverRevision: 7,
      baseRevision: 5,
      positionDirty: false,
      pendingCrossDevicePrompt: true,
      serverSessionId: 'phone-Q',
      serverPosition: 'epubcfi(/6/20)',
      serverPositionUpdatedAt: '2026-12-19T10:00:00.000Z',
      serverPositionProgress: 70,
      serverPositionFraction: 0.7,
      dismissedServerRevision: null,
      dismissedServerSessionId: null,
      position: 'epubcfi(/6/4)',
      progress: 20,
      fraction: 0.2,
    });
    const declined = declinePendingPositionRevision({
      ...readOfflineReaderData(bookId),
      pendingCrossDevicePrompt: false,
      crossDeviceResolvedAt: '2026-12-19T10:00:00.000Z',
    }) as OfflineReaderData;
    applyIframeReaderStore(bookId, declined);

    const after = readOfflineReaderData(bookId);
    expect(after.pendingCrossDevicePrompt).toBe(false);
    expect(after.dismissedServerRevision).toBe(7);
    expect(after.dismissedServerSessionId).toBe('phone-Q');
    expect(shouldPromptLiveCrossDevice('tablet-session', after, {
      revision: 8,
      sessionId: 'phone-Q',
      position: 'epubcfi(/6/30)',
      progress: 85,
      fraction: 0.85,
      updatedAt: '2026-12-19T11:00:00.000Z',
    })).toBe(false);
  });
});
