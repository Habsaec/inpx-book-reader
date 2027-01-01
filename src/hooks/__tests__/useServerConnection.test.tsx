// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const { A_URL, A_LOCAL, A_ALT, B_URL, spy } = vi.hoisted(() => ({
  A_URL: 'http://192.168.1.10:3000',
  A_LOCAL: 'http://192.168.1.10:3000',
  A_ALT: 'https://a.example.ts.net',
  B_URL: 'https://b.example.com',
  spy: {
    tested: [] as string[],
    probed: [] as string[],
  },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async () => ({ remove: async () => {} }),
  },
}));

vi.mock('../../lib/platform', () => ({
  isAndroid: () => true,
  isNativeApp: () => true,
  isDevBrowser: () => false,
}));

vi.mock('../../lib/networkInfo', () => ({
  getNetworkStatus: async () => ({ ssid: 'HomeWifi', transport: 'wifi' }),
  subscribeNetworkChanges: () => () => {},
}));

vi.mock('../../lib/secureServerConfig', () => {
  const initial = () => ({
    url: A_URL,
    username: 'a',
    password: 'a',
    deviceToken: '',
    deviceTokenId: '',
    connectionStatus: 'connected' as const,
    autoSwitch: true,
    localSsid: 'HomeWifi',
    localUrl: A_LOCAL,
    alternateUrls: [A_ALT],
  });
  return {
    initialServerConfig: initial,
    loadServerConfig: async () => initial(),
    persistServerConfig: async () => {},
    shouldAutoReconnect: () => true,
  };
});

vi.mock('../../lib/inpxClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/inpxClient')>();
  return {
    ...actual,
    testConnection: vi.fn(async (cfg: { url: string }) => {
      spy.tested.push(cfg.url);
      return { ok: true };
    }),
    probeServerHealth: vi.fn(async (cfg: { url: string }) => {
      spy.probed.push(cfg.url);
      return true;
    }),
    exchangeDeviceToken: vi.fn(async () => ({ deviceToken: 'dt', deviceTokenId: 'id' })),
  };
});

import { useServerConnection } from '../useServerConnection';
import { testConnection } from '../../lib/inpxClient';

const A_SWITCH_FIELDS = {
  autoSwitch: true,
  localSsid: 'HomeWifi',
  localUrl: A_LOCAL,
  alternateUrls: [A_ALT],
};

const CLEARED_SWITCH_FIELDS = {
  autoSwitch: false,
  localSsid: '',
  localUrl: '',
  alternateUrls: [],
};

beforeEach(() => {
  spy.tested.length = 0;
  spy.probed.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

async function renderReady() {
  const view = renderHook(() => useServerConnection());
  await waitFor(() => expect(view.result.current.serverConfigReady).toBe(true));
  return view;
}

describe('server-scoped auto-switch settings on sign-in to another server', () => {
  it('tests a submitted draft without probing the previous server', async () => {
    const { result } = await renderReady();
    act(() => { result.current.handleTestConnection({ url: B_URL, username: 'b', password: 'b' }); });
    await waitFor(() => expect(spy.tested[0]).toBe(B_URL));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(result.current.serverConfig).toMatchObject({ url: B_URL, username: 'b', ...CLEARED_SWITCH_FIELDS });
    expect(spy.probed).toEqual([]);
  });

  it('clears the previous server LAN/alternate addresses when the URL changes to another server', async () => {
    const { result } = await renderReady();
    expect(result.current.serverConfig).toMatchObject({ url: A_URL, ...A_SWITCH_FIELDS });

    act(() => {
      result.current.handleServerConfigChange({ url: B_URL, username: 'b', password: 'b' });
    });
    // Typing is a draft: the old setup is cleared only when the user commits via Test/Connect.
    expect(result.current.serverConfig).toMatchObject({ url: B_URL, username: 'b', ...A_SWITCH_FIELDS });

    act(() => {
      result.current.handleTestConnection();
    });
    await waitFor(() => expect(spy.tested.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(result.current.serverConfig).toMatchObject({
      url: B_URL,
      username: 'b',
      ...CLEARED_SWITCH_FIELDS,
    });

    // The new server is verified directly; the old server's LAN/Tailscale URLs are never probed.
    expect(spy.tested[0]).toBe(B_URL);
    expect(spy.probed).toEqual([]);
    expect(result.current.serverConfig.url).toBe(B_URL);
  });

  it('does not clear auto-switch while the URL input is mid-edit and restored to the same server', async () => {
    const { result } = await renderReady();
    act(() => { result.current.handleServerConfigChange({ url: 'http://192.168.1.10:300' }); });
    expect(result.current.serverConfig).toMatchObject(A_SWITCH_FIELDS);
    act(() => { result.current.handleServerConfigChange({ url: A_URL }); });
    expect(result.current.serverConfig).toMatchObject({ url: A_URL, ...A_SWITCH_FIELDS });
  });

  it('keeps auto-switch setup when testing another server fails', async () => {
    const { result } = await renderReady();
    vi.mocked(testConnection).mockImplementationOnce(async (cfg: { url: string }) => {
      spy.tested.push(cfg.url);
      return { ok: false, error: 'unreachable' } as never;
    });
    act(() => { result.current.handleServerConfigChange({ url: B_URL, username: 'b', password: 'b' }); });
    act(() => { result.current.handleTestConnection(); });
    await waitFor(() => expect(spy.tested.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(result.current.serverConfig).toMatchObject({ url: B_URL, ...A_SWITCH_FIELDS });
  });

  it('keeps auto-switch after choosing a newly configured local URL and connecting again', async () => {
    const { result } = await renderReady();
    act(() => { result.current.handleServerConfigChange({ url: B_URL, username: 'b', password: 'b' }); });
    act(() => { result.current.handleTestConnection(); });
    await waitFor(() => expect(result.current.serverConfig.url).toBe(B_URL));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));

    act(() => { result.current.handleServerConfigChange({ autoSwitch: true, localSsid: 'HomeWifi', localUrl: A_URL, alternateUrls: [] }); });
    act(() => { result.current.handleTestConnection(); });
    await waitFor(() => expect(result.current.serverConfig.url).toBe(A_URL));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(result.current.serverConfig).toMatchObject({ autoSwitch: true, localUrl: A_URL });

    // A second Connect with the auto-selected address must not treat it as another server.
    act(() => { result.current.handleTestConnection(); });
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(result.current.serverConfig).toMatchObject({ autoSwitch: true, localUrl: A_URL, url: A_URL });
  });

  it('keeps auto-switch settings when only credentials change for the same server', async () => {
    const { result } = await renderReady();

    act(() => {
      result.current.handleServerConfigChange({ username: 'a2', password: 'p2' });
    });
    expect(result.current.serverConfig).toMatchObject({ url: A_URL, ...A_SWITCH_FIELDS });

    act(() => {
      result.current.handleTestConnection();
    });
    await waitFor(() => expect(spy.tested.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));

    // Auto-switch still picks the configured LAN address on the home Wi-Fi.
    expect(spy.probed).toContain(A_LOCAL);
    expect(spy.tested[0]).toBe(A_LOCAL);
  });

  it('keeps auto-switch settings when the URL is another configured address of the same server', async () => {
    const { result } = await renderReady();

    act(() => {
      result.current.handleServerConfigChange({ url: A_ALT });
    });

    expect(result.current.serverConfig).toMatchObject({ url: A_ALT, ...A_SWITCH_FIELDS });
  });

  it('clears auto-switch settings when QR sign-in targets another server', async () => {
    const { result } = await renderReady();

    act(() => {
      result.current.applyPairingLogin({
        url: B_URL,
        username: 'b',
        deviceToken: 'dt',
        deviceTokenId: 'id',
      });
    });

    expect(result.current.serverConfig).toMatchObject({ url: B_URL, connectionStatus: 'testing' });
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(result.current.serverConfig).toMatchObject({
      url: B_URL,
      ...CLEARED_SWITCH_FIELDS,
    });
    expect(spy.tested[0]).toBe(B_URL);
    expect(spy.probed).toEqual([]);
  });

  it('keeps auto-switch settings when QR sign-in is for the same server', async () => {
    const { result } = await renderReady();

    act(() => {
      result.current.applyPairingLogin({
        url: A_URL,
        username: 'a',
        deviceToken: 'dt',
        deviceTokenId: 'id',
      });
    });

    expect(result.current.serverConfig).toMatchObject({ url: A_URL, ...A_SWITCH_FIELDS });

    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(spy.probed).toContain(A_LOCAL);
    expect(spy.tested[0]).toBe(A_LOCAL);
  });
  it('treats the same hostname on another port as a different server (origin identity)', async () => {
    const { result } = await renderReady();
    act(() => { result.current.handleServerConfigChange({ url: 'http://192.168.1.10:8080', username: 'b', password: 'b' }); });
    act(() => { result.current.handleTestConnection(); });
    await waitFor(() => expect(spy.tested.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(spy.tested[0]).toBe('http://192.168.1.10:8080');
    expect(spy.probed).toEqual([]);
    expect(result.current.serverConfig).toMatchObject({ url: 'http://192.168.1.10:8080', ...CLEARED_SWITCH_FIELDS });
  });

  it('allows updating known localUrl when active URL shares the same origin with a different path', async () => {
    const { result } = await renderReady();
    const sameOriginSubpath = `${A_URL}/sub`;
    const newLocal = 'http://192.168.1.99:8080';

    act(() => {
      result.current.handleServerConfigChange({ url: sameOriginSubpath });
    });
    act(() => {
      result.current.handleServerConfigChange({ localUrl: newLocal });
    });
    act(() => {
      result.current.handleServerConfigChange({ url: newLocal });
    });
    act(() => {
      result.current.handleTestConnection();
    });

    await waitFor(() => expect(spy.tested.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.serverConfig.connectionStatus).not.toBe('testing'));
    expect(result.current.serverConfig).toMatchObject({
      autoSwitch: true,
      localSsid: 'HomeWifi',
      localUrl: newLocal,
      alternateUrls: [A_ALT],
    });
  });
});
