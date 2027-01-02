// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { isPersonalDataOwner, rememberAccount, switchToAccount } from '../accounts';

const state = vi.hoisted(() => ({
  db: new Map(), restore: vi.fn(), unlock: vi.fn(),
}));
vi.mock('idb-keyval', () => ({
  get: async (k: string) => state.db.get(k),
  set: async (k: string, v: unknown) => state.db.set(k, v),
  del: async (k: string) => state.db.delete(k),
}));
vi.mock('../localDb', () => ({
  exportPersonalData: async () => ({ source: true }), clearPersonalData: vi.fn(),
  importPersonalData: state.restore, freezeLocalWrites: vi.fn(), unfreezeLocalWrites: state.unlock,
  initLocalDb: vi.fn(), isUsingIndexedDbFallback: () => false,
}));
vi.mock('../offlineReaderStore', () => ({ flushOfflineReaderStore: async () => {} }));
vi.mock('../secureServerConfig', () => ({
  loadAccountCredentials: async () => ({ deviceToken: 'test' }),
  saveAccountCredentials: vi.fn(),
  activateAccountCredentials: async () => { throw Error('activation'); },
}));
vi.mock('../platform', () => ({ isNativeApp: () => false }));
vi.mock('../inpxClient', () => ({ normalizeBaseUrl: (url: string) => url }));

const current = { url: 'https://one', username: 'alice', deviceToken: 'test', connectionStatus: 'connected' as const };
it('restores the active data and keeps the target snapshot on activation failure', async () => {
  localStorage.clear();
  await rememberAccount(current);
  const target = { username: 'alice', url: 'https://two', key: 'alice@https://two', lastUsedAt: 1 };
  expect(isPersonalDataOwner(target)).toBe(false);
  const key = 'inpx_account_snapshot:' + target.key;
  state.db.set(key, { target: true });
  await expect(switchToAccount(target, current)).rejects.toThrow('activation');
  expect(state.restore.mock.calls).toEqual([[{ target: true }], [{ source: true }]]);
  expect(state.db.has(key)).toBe(true);
  expect(state.unlock).toHaveBeenCalledOnce();
  expect(isPersonalDataOwner(current)).toBe(true);
});
it('keeps ownership when adding LAN and switching the active address', async () => {
  localStorage.clear();
  await rememberAccount(current);
  const lan = { ...current, localUrl: 'http://lan' };
  expect(isPersonalDataOwner(lan)).toBe(true);
  await rememberAccount(lan);
  expect(isPersonalDataOwner({ ...lan, url: lan.localUrl })).toBe(true);
});
