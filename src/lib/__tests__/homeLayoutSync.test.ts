// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../types';

const { saveUserPreferencesMock } = vi.hoisted(() => ({
  saveUserPreferencesMock: vi.fn(),
}));

vi.mock('../inpxClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../inpxClient')>();
  return { ...actual, saveUserPreferences: saveUserPreferencesMock };
});

import {
  getHomeLayout,
  getPendingHomeLayout,
  normalizeHomeLayout,
  setHomeLayout,
  setPendingHomeLayout,
} from '../homeLayout';
import {
  getPendingHomeLayoutFor,
  pushPendingHomeLayout,
  saveHomeLayoutChange,
} from '../homeLayoutSync';

function config(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    url: 'https://server-a.example',
    username: 'alice',
    password: '',
    connectionStatus: 'connected',
    ...overrides,
  };
}

function layoutWithHidden(hidden: string[]) {
  return normalizeHomeLayout({ hidden });
}

beforeEach(() => {
  localStorage.clear();
  setHomeLayout(null);
  saveUserPreferencesMock.mockReset();
});

describe('homeLayoutSync', () => {
  it('queues an offline edit and pushes it on reconnect', async () => {
    const offline = config({ connectionStatus: 'disconnected' });
    const next = layoutWithHidden(['recent']);

    const queued = await saveHomeLayoutChange(offline, next, false);

    expect(queued.status).toBe('queued');
    expect(saveUserPreferencesMock).not.toHaveBeenCalled();
    expect(getHomeLayout()).toEqual(next);
    expect(getPendingHomeLayoutFor(offline)).toEqual(next);

    saveUserPreferencesMock.mockResolvedValueOnce({ homeLayout: next });
    const pushed = await pushPendingHomeLayout(config());

    expect(pushed.pushed).toBe(true);
    expect(saveUserPreferencesMock).toHaveBeenCalledTimes(1);
    expect(saveUserPreferencesMock).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://server-a.example', username: 'alice' }),
      { homeLayout: next },
    );
    expect(getPendingHomeLayoutFor(config())).toBeNull();
    expect(getHomeLayout()).toEqual(next);
  });

  it('keeps the pending edit when the reconnect push fails, then retries', async () => {
    const cfg = config();
    const next = layoutWithHidden(['recommended']);
    saveUserPreferencesMock.mockRejectedValueOnce(new Error('network'));

    const result = await saveHomeLayoutChange(cfg, next, true);

    expect(result.status).toBe('failed');
    expect(getHomeLayout()).toEqual(next);
    expect(getPendingHomeLayoutFor(cfg)).toEqual(next);

    saveUserPreferencesMock.mockResolvedValueOnce({ homeLayout: next });
    const retried = await pushPendingHomeLayout(cfg);
    expect(retried.pushed).toBe(true);
    expect(getPendingHomeLayoutFor(cfg)).toBeNull();
    expect(getHomeLayout()).toEqual(next);
  });

  it('isolates pending edits by account and server, even with the same username', async () => {
    const serverA = config({ url: 'https://server-a.example' });
    const serverB = config({ url: 'https://server-b.example' });
    const next = layoutWithHidden(['following']);

    await saveHomeLayoutChange(serverA, next, false);

    expect(getPendingHomeLayoutFor(serverA)).toEqual(next);
    expect(getPendingHomeLayoutFor(serverB)).toBeNull();
    expect(getPendingHomeLayoutFor(config({
      url: 'https://server-a.example',
      username: 'bob',
    }))).toBeNull();

    const pushedB = await pushPendingHomeLayout(serverB);
    expect(pushedB.pushed).toBe(false);
    expect(saveUserPreferencesMock).not.toHaveBeenCalled();
    expect(getPendingHomeLayoutFor(serverA)).toEqual(next);
  });

  it('does not let an older response overwrite a newer edit', async () => {
    const cfg = config();
    const first = layoutWithHidden(['recent']);
    const second = layoutWithHidden(['novinki']);
    let resolveFirst: ((value: { homeLayout: unknown }) => void) | null = null;
    saveUserPreferencesMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveFirst = resolve; }),
    );
    saveUserPreferencesMock.mockResolvedValueOnce({ homeLayout: second });

    const firstSave = saveHomeLayoutChange(cfg, first, true);
    const secondSave = saveHomeLayoutChange(cfg, second, true);
    const secondResult = await secondSave;
    expect(secondResult.status).toBe('synced');
    expect(getHomeLayout()).toEqual(second);

    resolveFirst!({ homeLayout: first });
    const firstResult = await firstSave;
    expect(firstResult.status).toBe('superseded');
    expect(getHomeLayout()).toEqual(second);
    expect(getPendingHomeLayoutFor(cfg)).toBeNull();
  });

  it('stores pending changes per account in one personal-storage entry', () => {
    const serverA = config({ url: 'https://server-a.example' });
    const serverB = config({ url: 'https://server-b.example', username: 'bob' });
    const layoutA = layoutWithHidden(['recent']);
    const layoutB = layoutWithHidden(['shelves']);

    setPendingHomeLayout('alice@https://server-a.example', layoutA);
    setPendingHomeLayout('bob@https://server-b.example', layoutB);

    expect(getPendingHomeLayout('alice@https://server-a.example')).toEqual(layoutA);
    expect(getPendingHomeLayout('bob@https://server-b.example')).toEqual(layoutB);
    expect(getPendingHomeLayoutFor(serverA)).toEqual(layoutA);
    expect(getPendingHomeLayoutFor(serverB)).toEqual(layoutB);
  });
});
