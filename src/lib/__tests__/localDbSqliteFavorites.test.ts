import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    authors: new Set<string>(),
    series: new Set<string>(),
    executeSetCalls: [] as Array<{ set: Array<{ statement: string; values: unknown[] }>; transaction: boolean }>,
    executeCalls: [] as string[],
  };
  const delay: { promise: Promise<void> | null } = { promise: null };
  const execute = vi.fn(async (sql: string) => {
    state.executeCalls.push(sql);
    if (sql === 'DELETE FROM favorites_authors') state.authors.clear();
    if (sql === 'DELETE FROM favorites_series') state.series.clear();
  });
  const run = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('INSERT OR IGNORE INTO favorites_authors')) state.authors.add(String(values[0]));
    if (sql.includes('INSERT OR IGNORE INTO favorites_series')) state.series.add(String(values[0]));
  });
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM favorites_authors')) return { values: [...state.authors].map((name) => ({ name })) };
    if (sql.includes('FROM favorites_series')) return { values: [...state.series].map((name) => ({ name })) };
    return { values: [] };
  });
  const executeSet = vi.fn(async (set: Array<{ statement: string; values: unknown[] }>, transaction = false) => {
    state.executeSetCalls.push({ set, transaction });
    if (delay.promise) await delay.promise;
    const authorsDelete = set.some((item) => item.statement === 'DELETE FROM favorites_authors');
    const seriesDelete = set.some((item) => item.statement === 'DELETE FROM favorites_series');
    // Apply the batch like one SQLite transaction: only after the deferred work succeeds.
    if (authorsDelete) state.authors.clear();
    if (seriesDelete) state.series.clear();
    for (const item of set) {
      if (item.statement.includes('INSERT OR IGNORE INTO favorites_authors')) state.authors.add(String(item.values[0]));
      if (item.statement.includes('INSERT OR IGNORE INTO favorites_series')) state.series.add(String(item.values[0]));
    }
  });
  const db = { open: vi.fn(async () => {}), close: vi.fn(async () => {}), execute, run, query, executeSet };
  return { state, delay, db };
});

vi.mock('@capacitor-community/sqlite', () => ({
  CapacitorSQLite: {},
  SQLiteConnection: class {
    async checkConnectionsConsistency() { return { result: false }; }
    async isConnection() { return { result: false }; }
    async createConnection() { return h.db; }
    async retrieveConnection() { return h.db; }
  },
}));
vi.mock('../platform', () => ({ isNativeApp: () => true }));
vi.mock('idb-keyval', () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => {}),
  del: vi.fn(async () => {}),
  keys: vi.fn(async () => []),
}));

describe('localDb SQLite favorites', () => {
  beforeEach(async () => {
    h.state.authors.clear();
    h.state.series.clear();
    h.state.executeSetCalls.length = 0;
    h.state.executeCalls.length = 0;
    h.delay.promise = null;
    vi.clearAllMocks();
    vi.stubGlobal('localStorage', {
      length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
    });
    const { __resetLocalDbForTests, initLocalDb } = await import('../localDb');
    await __resetLocalDbForTests();
    await initLocalDb();
    h.state.executeCalls.length = 0;
  });

  it('replaces SQLite favorite authors atomically and ignores writes after freeze', async () => {
    const {
      setFavoriteAuthors, getFavoriteAuthors, freezeLocalWrites,
    } = await import('../localDb');
    await setFavoriteAuthors(['Alice']);
    expect(await getFavoriteAuthors()).toEqual(['Alice']);
    expect(h.state.executeSetCalls).toHaveLength(1);
    expect(h.state.executeSetCalls[0].transaction).toBe(true);
    expect(h.state.executeSetCalls[0].set[0].statement).toBe('DELETE FROM favorites_authors');
    expect(h.state.executeCalls).toEqual([]);

    freezeLocalWrites();
    await setFavoriteAuthors([]);
    expect(await getFavoriteAuthors()).toEqual(['Alice']);
    expect(h.state.executeSetCalls).toHaveLength(1);
  });

  it('serializes overlapping SQLite favorite writes so the last submitted list wins', async () => {
    const { setFavoriteAuthors, setFavoriteSeries, getFavoriteSeries } = await import('../localDb');
    const gate: { release: (() => void) | null } = { release: null };
    h.delay.promise = new Promise<void>((resolve) => { gate.release = resolve; });
    const first = setFavoriteSeries(['First']);
    await vi.waitFor(() => expect(h.state.executeSetCalls).toHaveLength(1));
    const second = setFavoriteSeries(['Second']);
    expect(h.state.executeSetCalls).toHaveLength(1);
    const third = setFavoriteAuthors(['Unrelated']);
    expect(h.state.executeSetCalls).toHaveLength(1);
    gate.release!();
    h.delay.promise = null;
    await Promise.all([first, second, third]);
    expect(await getFavoriteSeries()).toEqual(['Second']);
    expect(await (await import('../localDb')).getFavoriteAuthors()).toEqual(['Unrelated']);
    expect(h.state.executeSetCalls).toHaveLength(3);
  });
});
