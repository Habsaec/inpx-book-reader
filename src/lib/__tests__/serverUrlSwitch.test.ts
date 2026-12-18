import { describe, expect, it } from 'vitest';
import {
  candidateServerUrls,
  clearedServerSwitchFields,
  firstReachableUrl,
  isConfiguredServerUrl,
  isLocalServerUrl,
  looksLikeHomeLanUrl,
  normalizeSsid,
  seedAutoSwitchFromCurrent,
} from '../serverUrlSwitch';
import type { ServerConfig } from '../../types';

const base: ServerConfig = {
  url: 'http://192.168.10.69:8096',
  connectionStatus: 'disconnected',
  autoSwitch: true,
  localSsid: 'inWlan',
  localUrl: 'http://192.168.10.69:8096',
  alternateUrls: ['https://immich.tailscale.ts.net'],
};

describe('candidateServerUrls', () => {
  it('uses only the active URL when auto-switch is off', () => {
    expect(candidateServerUrls({ ...base, autoSwitch: false }, 'inWlan')).toEqual([
      'http://192.168.10.69:8096',
    ]);
  });

  it('puts the LAN URL first on the home Wi-Fi', () => {
    expect(candidateServerUrls(base, 'inWlan')[0]).toBe('http://192.168.10.69:8096');
  });

  it('tries Tailscale before LAN when not on home Wi-Fi', () => {
    const urls = candidateServerUrls(base, 'CoffeeShop');
    expect(urls[0]).toBe('https://immich.tailscale.ts.net');
    expect(urls).toContain('http://192.168.10.69:8096');
  });

  it('tries LAN first when the current SSID is unknown', () => {
    expect(candidateServerUrls(base, '')[0]).toBe('http://192.168.10.69:8096');
  });

  it('tries the external URL first after Wi-Fi is turned off', () => {
    const urls = candidateServerUrls(base, '', 'cellular');
    expect(urls[0]).toBe('https://immich.tailscale.ts.net');
    expect(urls).toContain('http://192.168.10.69:8096');
  });
});

describe('firstReachableUrl', () => {
  it('waits for a higher-priority URL that answers after a faster fallback', async () => {
    const picked = await firstReachableUrl(['http://lan', 'http://away'], async (url) => {
      if (url.endsWith('away')) return true;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return true;
    });
    expect(picked).toBe('http://lan');
  });

  it('uses the next URL when the preferred one is down', async () => {
    const picked = await firstReachableUrl(['http://dead', 'http://alive'], async (url) => url.endsWith('alive'));
    expect(picked).toBe('http://alive');
  });

  it('returns null when every probe fails', async () => {
    await expect(firstReachableUrl(['http://a', 'http://b'], async () => false)).resolves.toBeNull();
  });
});

describe('normalizeSsid', () => {
  it('strips Android quoted SSIDs', () => {
    expect(normalizeSsid('"inWlan"')).toBe('inWlan');
  });
});

describe('isConfiguredServerUrl', () => {
  it('accepts the active, local and alternate addresses of the same server', () => {
    expect(isConfiguredServerUrl(base, base.url)).toBe(true);
    expect(isConfiguredServerUrl(base, base.localUrl || '')).toBe(true);
    expect(isConfiguredServerUrl(base, 'https://immich.tailscale.ts.net/')).toBe(true);
  });

  it('rejects an address of another server', () => {
    expect(isConfiguredServerUrl(base, 'https://other.example.com')).toBe(false);
    expect(isConfiguredServerUrl(base, '')).toBe(false);
  });
});

describe('clearedServerSwitchFields', () => {
  it('resets all server-scoped auto-switch fields', () => {
    expect(clearedServerSwitchFields()).toEqual({
      autoSwitch: false,
      localSsid: '',
      localUrl: '',
      alternateUrls: [],
    });
  });
});

describe('looksLikeHomeLanUrl', () => {
  it('accepts RFC1918 LAN addresses', () => {
    expect(looksLikeHomeLanUrl('http://192.168.10.69:3000')).toBe(true);
    expect(looksLikeHomeLanUrl('10.0.0.5:3000')).toBe(true);
  });

  it('rejects Tailscale CGNAT and MagicDNS', () => {
    expect(looksLikeHomeLanUrl('http://100.64.1.2:3000')).toBe(false);
    expect(looksLikeHomeLanUrl('https://server.tailxxxxx.ts.net')).toBe(false);
  });
});

describe('isLocalServerUrl', () => {
  it('treats a LAN IP as local', () => {
    expect(isLocalServerUrl('http://192.168.10.69:3000')).toBe(true);
  });

  it('treats Tailscale as external', () => {
    expect(isLocalServerUrl('https://library.tailxxxxx.ts.net')).toBe(false);
    expect(isLocalServerUrl('http://100.64.1.2:3000')).toBe(false);
  });

  it('treats the configured local slot as local even if the host is a name', () => {
    expect(isLocalServerUrl('http://nas:3000', 'http://nas:3000')).toBe(true);
  });
});

describe('seedAutoSwitchFromCurrent', () => {
  it('puts a LAN URL into the home slot', () => {
    const patch = seedAutoSwitchFromCurrent({
      url: 'http://192.168.1.10:3000',
      connectionStatus: 'connected',
    });
    expect(patch.autoSwitch).toBe(true);
    expect(patch.localUrl).toBe('http://192.168.1.10:3000');
    expect(patch.alternateUrls).toBeUndefined();
  });

  it('puts a Tailscale URL into the away slot', () => {
    const patch = seedAutoSwitchFromCurrent({
      url: 'https://library.tailxxxxx.ts.net',
      connectionStatus: 'connected',
    });
    expect(patch.alternateUrls).toEqual(['https://library.tailxxxxx.ts.net']);
    expect(patch.localUrl).toBeUndefined();
  });
});
