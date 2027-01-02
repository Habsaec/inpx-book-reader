// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import { bindLegacyPersonalOwner, isPersonalDataOwner, listSavedAccounts, rememberAccount, switchToAccount } from '../accounts';

const state = vi.hoisted(() => ({
  db: new Map(), clear: vi.fn(), restore: vi.fn(), unlock: vi.fn(),
  saveCredentials: vi.fn(async () => undefined),
  deleteCredentials: vi.fn(async () => undefined),
}));
vi.mock('idb-keyval', () => ({
  get: async (k: string) => state.db.get(k),
  set: async (k: string, v: unknown) => state.db.set(k, v),
  del: async (k: string) => state.db.delete(k),
}));
vi.mock('../localDb', () => ({
  exportPersonalData: async () => ({ source: true }), clearPersonalData: state.clear,
  importPersonalData: state.restore, freezeLocalWrites: vi.fn(), unfreezeLocalWrites: state.unlock,
  initLocalDb: vi.fn(), isUsingIndexedDbFallback: () => false,
}));
vi.mock('../offlineReaderStore', () => ({ flushOfflineReaderStore: async () => {} }));
vi.mock('../secureServerConfig', () => ({
  loadAccountCredentials: async () => ({ deviceToken: 'test' }),
  saveAccountCredentials: state.saveCredentials,
  deleteAccountCredentials: state.deleteCredentials,
  activateAccountCredentials: async () => { throw Error('activation'); },
}));
vi.mock('../platform', () => ({ isNativeApp: () => false }));
vi.mock('../inpxClient', () => ({ normalizeBaseUrl: (url: string) => url }));

beforeEach(() => {
  localStorage.clear();
  state.clear.mockClear();
  state.restore.mockClear();
  state.unlock.mockClear();
  state.saveCredentials.mockClear();
  state.deleteCredentials.mockClear();
});

const current = { url: 'https://one', username: 'alice', deviceToken: 'test', connectionStatus: 'connected' as const };
it('does not adopt a bare legacy owner on a different server', () => {
  localStorage.setItem('inpx_personal_owner', 'alice');
  bindLegacyPersonalOwner(current);
  expect(isPersonalDataOwner(current)).toBe(true);
  expect(isPersonalDataOwner({ ...current, url: 'https://two' })).toBe(false);
});

it('restores the active data and keeps the target snapshot on activation failure', async () => {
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
it('preserves both accounts if restoring target preferences exceeds quota', async () => {
  await rememberAccount(current);
  const target = { username: 'bob', url: 'https://two', key: 'bob@https://two', lastUsedAt: 1 };
  const key = 'inpx_account_snapshot:' + target.key;
  state.db.set(key, { localStorage: { inpx_home_layout: 'target' } });
  localStorage.setItem('inpx_home_layout', 'source');
  const write = localStorage.setItem.bind(localStorage);
  const failure = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
    if (v === 'target') throw Error('quota');
    write(k, v);
  });
  try {
    await expect(switchToAccount(target, current)).rejects.toThrow('quota');
    expect(state.db.has(key)).toBe(true);
    expect(state.clear).not.toHaveBeenCalled();
    expect(localStorage.getItem('inpx_home_layout')).toBe('source');
    expect(state.unlock).toHaveBeenCalledOnce();
    expect(isPersonalDataOwner(current)).toBe(true);
  } finally {
    failure.mockRestore();
  }
});

it('keeps ownership when adding LAN and switching the active address', async () => {
  await rememberAccount(current);
  const lan = { ...current, localUrl: 'http://lan' };
  expect(isPersonalDataOwner(lan)).toBe(true);
  await rememberAccount(lan);
  expect(isPersonalDataOwner({ ...lan, url: lan.localUrl })).toBe(true);
});

it('replaces the previous entry when adding a local URL and deletes only its stale credentials', async () => {
  await rememberAccount(current);
  expect(listSavedAccounts().map((a) => a.key)).toEqual(['alice@https://one']);

  await rememberAccount({ ...current, localUrl: 'http://lan' });

  const saved = listSavedAccounts();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    key: 'alice@http://lan',
    username: 'alice',
    url: 'https://one',
    localUrl: 'http://lan',
  });
  expect(state.saveCredentials).toHaveBeenLastCalledWith('alice@http://lan', expect.objectContaining({ localUrl: 'http://lan' }));
  expect(state.deleteCredentials.mock.calls).toEqual([['alice@https://one']]);
});

it('replaces the previous entry when editing the local URL and deletes only the old key', async () => {
  await rememberAccount({ ...current, localUrl: 'http://lan-one' });
  expect(listSavedAccounts().map((a) => a.key)).toEqual(['alice@http://lan-one']);

  await rememberAccount({ ...current, localUrl: 'http://lan-two' });

  const saved = listSavedAccounts();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    key: 'alice@http://lan-two',
    username: 'alice',
    url: 'https://one',
    localUrl: 'http://lan-two',
  });
  expect(state.deleteCredentials.mock.calls).toEqual([['alice@http://lan-one']]);
});

it('leaves accounts with a different username or active URL and their credentials untouched', async () => {
  const bob = { url: 'https://one', username: 'bob', deviceToken: 'test', connectionStatus: 'connected' as const };
  const aliceOtherServer = { ...current, url: 'https://two' };
  await rememberAccount(current);
  await rememberAccount(bob);
  await rememberAccount(aliceOtherServer);
  state.deleteCredentials.mockClear();

  await rememberAccount({ ...current, localUrl: 'http://lan' });

  const keys = listSavedAccounts().map((a) => a.key);
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBe('alice@http://lan');
  expect(keys).toEqual(expect.arrayContaining(['bob@https://one', 'alice@https://two']));
  expect(keys).not.toContain('alice@https://one');
  const bobEntry = listSavedAccounts().find((a) => a.key === 'bob@https://one');
  expect(bobEntry).toMatchObject({ username: 'bob', url: 'https://one' });
  const otherServerEntry = listSavedAccounts().find((a) => a.key === 'alice@https://two');
  expect(otherServerEntry).toMatchObject({ username: 'alice', url: 'https://two' });
  expect(state.deleteCredentials.mock.calls).toEqual([['alice@https://one']]);
});

it('keeps the previous login when there is no space to update the account list', async () => {
  await rememberAccount(current);
  const write = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
    throw new DOMException('Storage full', 'QuotaExceededError');
  });
  try {
    await rememberAccount({ ...current, localUrl: 'http://lan' });
    expect(listSavedAccounts().map((a) => a.key)).toEqual(['alice@https://one']);
    expect(state.deleteCredentials).not.toHaveBeenCalled();
    expect(isPersonalDataOwner(current)).toBe(true);
  } finally {
    write.mockRestore();
  }
});

it('leaves live data untouched if the source snapshot cannot be saved', async () => {
  await rememberAccount(current);
  const target = { username: 'bob', url: 'https://two', key: 'bob@https://two', lastUsedAt: 1 };
  const failed = vi.spyOn(state.db, 'set').mockImplementationOnce(() => { throw Error('quota'); });
  try {
    await expect(switchToAccount(target, current)).rejects.toThrow('quota');
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.restore).not.toHaveBeenCalled();
    expect(state.unlock).toHaveBeenCalledOnce();
  } finally {
    failed.mockRestore();
  }
});
