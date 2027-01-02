import React from 'react';
import { bindLegacyPersonalOwner } from '../lib/accounts';
import { App as CapApp } from '@capacitor/app';
import { isAndroid, isNativeApp } from '../lib/platform';
import {
  initialServerConfig,
  loadServerConfig,
  persistServerConfig,
  shouldAutoReconnect,
} from '../lib/secureServerConfig';
import {
  testConnection,
  CONNECTION_TIMEOUT_MS,
  exchangeDeviceToken,
  probeServerHealth,
  normalizeBaseUrl,
} from '../lib/inpxClient';
import {
  candidateServerUrls,
  clearedServerSwitchFields,
  firstReachableUrl,
  normalizeSsid,
} from '../lib/serverUrlSwitch';
import { getNetworkStatus, subscribeNetworkChanges } from '../lib/networkInfo';
import type { ServerConfig } from '../types';
import { t } from '../i18n';

export function useServerConnection() {
  const [serverConfig, setServerConfig] = React.useState<ServerConfig>(initialServerConfig);
  React.useEffect(() => { bindLegacyPersonalOwner(initialServerConfig()); }, []);
  const [serverConfigReady, setServerConfigReady] = React.useState(false);
  const [connectionError, setConnectionError] = React.useState<string | null>(null);
  const connectionVerifyIdRef = React.useRef(0);
  const urlSwitchGenRef = React.useRef(0);
  const reconnectAttemptRef = React.useRef(0);
  const draftBackup = React.useRef<ServerConfig | null>(null);
  const serverConfigRef = React.useRef(serverConfig);
  serverConfigRef.current = serverConfig;
  /** URLs known to belong to the configured server (primary/local/alternate). */
  const knownServerUrlsRef = React.useRef<Set<string>>(new Set());
  /** Canonical primary URL of the current server; auto-switch may temporarily change config.url. */
  const primaryServerUrlRef = React.useRef('');
  /** True while Connect/QR targets another server; stays set through failures/reconnects until a known URL or success. */
  const explicitServerSwitchRef = React.useRef(false);

  const applyActiveUrl = React.useCallback((url: string) => {
    const next = normalizeBaseUrl(url);
    if (!next) return;
    setServerConfig((prev) => {
      if (normalizeBaseUrl(prev.url) === next) return prev;
      return { ...prev, url: next };
    });
  }, []);

  const pickReachableUrl = React.useCallback(async (
    config: ServerConfig,
    ssid?: string | null,
    transport?: string | null,
  ) => {
    const urls = candidateServerUrls(config, ssid, transport);
    const probe = (url: string) => probeServerHealth({ ...config, url }, CONNECTION_TIMEOUT_MS);
    const picked = await firstReachableUrl(urls, probe);
    if (picked) return picked;
    // A sleeping host often drops the first SYN and answers the next one.
    const preferred = urls[0];
    if (preferred) {
      await new Promise((resolve) => window.setTimeout(resolve, 1200));
      if (await probe(preferred)) return preferred;
    }
    return normalizeBaseUrl(config.url);
  }, []);

  const markServerDisconnected = React.useCallback(() => {
    if (draftBackup.current && serverConfigRef.current.connectionStatus === 'testing') {
      setServerConfig(draftBackup.current);
      draftBackup.current = null;
      explicitServerSwitchRef.current = false;
      return;
    }
    setServerConfig((prev) =>
      prev.connectionStatus === 'connected' || prev.connectionStatus === 'testing'
        ? { ...prev, connectionStatus: 'disconnected' }
        : prev,
    );
  }, []);

  /**
   * A request failed in a way that looks like «no server» (timeout, network error). One slow
   * endpoint used to switch the whole app to offline, so the server is asked once more through
   * `/health` (no database work there) and only a silent one is marked disconnected.
   */
  const lostProbeRef = React.useRef<Promise<void> | null>(null);
  const reportConnectionLost = React.useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      markServerDisconnected();
      return;
    }
    if (lostProbeRef.current) return;
    const snapshot = serverConfigRef.current;
    if (snapshot.connectionStatus !== 'connected') return;
    lostProbeRef.current = probeServerHealth(snapshot, 4000)
      .then((alive) => {
        if (alive) return;
        // Only if the app still talks to the same address.
        if (serverConfigRef.current.url === snapshot.url) markServerDisconnected();
      })
      .finally(() => {
        lostProbeRef.current = null;
      });
  }, [markServerDisconnected]);

  const markAuthExpired = React.useCallback(() => {
    setConnectionError(t('common.theDeviceSessionHasExpired'));
    reconnectAttemptRef.current = 0;
    const next: ServerConfig = {
      ...serverConfigRef.current,
      connectionStatus: 'disconnected',
      password: '',
      deviceToken: '',
      deviceTokenId: '',
    };
    setServerConfig(next);
    void persistServerConfig(next).catch(() => {
      setConnectionError(t('serverConnection.couldNotSaveTheCredentials'));
    });
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    void loadServerConfig()
      .then((loaded) => {
        if (cancelled) return;
        setServerConfig(loaded);
      })
      .catch((err) => {
        console.warn('[useServerConnection] loadServerConfig failed:', err);
        if (!cancelled) setServerConfig(initialServerConfig);
      })
      .finally(() => {
        if (!cancelled) setServerConfigReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    if (!serverConfigReady || (draftBackup.current && serverConfig.connectionStatus === 'testing')) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void persistServerConfig(serverConfig).catch(() => {
        if (!cancelled) {
          setConnectionError(t('serverConnection.couldNotSaveTheCredentials'));
        }
      });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [serverConfig, serverConfigReady]);

  React.useEffect(() => {
    if (!serverConfigReady || serverConfig.connectionStatus !== 'testing') return;

    const explicitSwitch = explicitServerSwitchRef.current;
    const configSnapshot: ServerConfig = {
      url: serverConfig.url,
      username: serverConfig.username,
      password: serverConfig.password,
      deviceToken: serverConfig.deviceToken,
      deviceTokenId: serverConfig.deviceTokenId,
      connectionStatus: 'testing',
      autoSwitch: serverConfig.autoSwitch,
      localSsid: serverConfig.localSsid,
      localUrl: serverConfig.localUrl,
      alternateUrls: serverConfig.alternateUrls,
    };

    const verifyId = ++connectionVerifyIdRef.current;
    // Health probes run in parallel, then one wake retry, then testConnection (health + profile).
    const safetyTimer = window.setTimeout(() => {
      if (connectionVerifyIdRef.current !== verifyId) return;
      markServerDisconnected();
    }, 4 * CONNECTION_TIMEOUT_MS + 20_000);

    void (async () => {
      try {
        let working = configSnapshot;
        if (configSnapshot.autoSwitch && isNativeApp() && !explicitSwitch) {
          const net = await getNetworkStatus();
          if (connectionVerifyIdRef.current !== verifyId) return;
          const picked = await pickReachableUrl(configSnapshot, net.ssid, net.transport);
          if (connectionVerifyIdRef.current !== verifyId) return;
          if (picked) {
            working = { ...configSnapshot, url: picked };
            applyActiveUrl(picked);
          }
        }
        const result = await testConnection(working);
        if (connectionVerifyIdRef.current !== verifyId) return;
        if (!result.ok && draftBackup.current && working.deviceToken !== draftBackup.current.deviceToken) {
          setServerConfig(draftBackup.current);
          draftBackup.current = null;
          explicitServerSwitchRef.current = false;
          setConnectionError(result.error || t('common.couldNotConnect'));
          return;
        }
        draftBackup.current = null;
        if (result.authExpired) {
          markAuthExpired();
          return;
        }
        if (result.authFailed) {
          reconnectAttemptRef.current = 0;
          setConnectionError(result.error || t('common.couldNotConnect'));
          const rejected: ServerConfig = {
            ...serverConfigRef.current,
            connectionStatus: 'disconnected',
            password: '',
            deviceToken: '',
            deviceTokenId: '',
          };
          setServerConfig(rejected);
          void persistServerConfig(rejected).catch(() => {
            setConnectionError(t('serverConnection.couldNotSaveTheCredentials'));
          });
          return;
        }
        setConnectionError(result.ok ? null : result.error || t('common.couldNotConnect'));
        if (result.ok) {
          const connectedUrl = normalizeBaseUrl(working.url) || normalizeBaseUrl(configSnapshot.url);
          if (explicitSwitch) {
            primaryServerUrlRef.current = connectedUrl;
            knownServerUrlsRef.current = new Set(connectedUrl ? [connectedUrl] : []);
            explicitServerSwitchRef.current = false;
          } else {
            const live = serverConfigRef.current;
            const freshIdentity = primaryServerUrlRef.current === '';
            if (!primaryServerUrlRef.current) {
              primaryServerUrlRef.current = normalizeBaseUrl(configSnapshot.url) || connectedUrl;
            }
            knownServerUrlsRef.current = new Set([
              primaryServerUrlRef.current, connectedUrl,
              normalizeBaseUrl(live.url || ''),
              normalizeBaseUrl(live.localUrl || ''),
              ...(live.alternateUrls || []).map((url) => normalizeBaseUrl(url || '')),
              ...(freshIdentity ? [normalizeBaseUrl(configSnapshot.url || '')] : []),
            ].filter(Boolean));
          }
        }
        const clearSwitchFields = result.ok && explicitSwitch;
        if (result.ok && isAndroid() && working.username?.trim() && working.password) {
          try {
            const exchanged = await exchangeDeviceToken(working);
            if (connectionVerifyIdRef.current !== verifyId) return;
            reconnectAttemptRef.current = 0;
            setServerConfig((prev) => ({
              ...prev,
              ...(clearSwitchFields ? clearedServerSwitchFields() : {}),
              connectionStatus: 'connected',
              deviceToken: exchanged.deviceToken,
              deviceTokenId: exchanged.deviceTokenId,
              password: '',
            }));
            return;
          } catch {
            /* keep basic auth */
          }
        }
        if (result.ok) reconnectAttemptRef.current = 0;
        setServerConfig((prev) => ({
          ...prev,
          ...(clearSwitchFields ? clearedServerSwitchFields() : {}),
          connectionStatus: result.ok ? 'connected' : 'disconnected',
        }));
      } catch {
        if (connectionVerifyIdRef.current !== verifyId) return;
        markServerDisconnected();
      } finally {
        window.clearTimeout(safetyTimer);
      }
    })();

    return () => {
      connectionVerifyIdRef.current += 1;
      window.clearTimeout(safetyTimer);
    };
  }, [
    applyActiveUrl,
    markAuthExpired,
    markServerDisconnected,
    pickReachableUrl,
    serverConfig.autoSwitch,
    serverConfig.connectionStatus,
    serverConfig.deviceToken,
    serverConfig.password,
    serverConfig.username,
    // url намеренно не в зависимостях: applyActiveUrl меняет его в середине пробы,
    // и повторный запуск эффекта отменял уже выбранный адрес.
    serverConfigReady,
  ]);

  React.useEffect(() => {
    if (!serverConfigReady) return;
    primaryServerUrlRef.current = normalizeBaseUrl(serverConfig.url) || '';
    for (const value of [serverConfig.url, serverConfig.localUrl, ...(serverConfig.alternateUrls || [])]) {
      const url = normalizeBaseUrl(value || '');
      if (url) knownServerUrlsRef.current.add(url);
    }
  }, [serverConfigReady]);

  const isKnownServerTarget = React.useCallback((url: string): boolean => {
    const target = normalizeBaseUrl(url);
    if (!target) return false;
    const known = knownServerUrlsRef.current;
    if (known.has(target)) return true;
    try {
      const origin = new URL(target).origin;
      for (const candidate of known) {
        try { if (new URL(candidate).origin === origin) return true; } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    return false;
  }, []);

  const handleServerConfigChange = React.useCallback((updatedFields: Partial<ServerConfig>) => {
    const known = knownServerUrlsRef.current;
    const previous = serverConfigRef.current;
    const activeUrl = normalizeBaseUrl(previous.url);
    // Signing out clears URL + local/alternate + autoSwitch together in one update: start a fresh
    // identity so the next server's blank-URL setup cannot inherit the old server's known URLs.
    const signingOut = updatedFields.url === '' && updatedFields.localUrl === ''
      && Array.isArray(updatedFields.alternateUrls) && updatedFields.alternateUrls.length === 0
      && updatedFields.autoSwitch === false;
    if (signingOut) {
      draftBackup.current = null;
      known.clear();
      primaryServerUrlRef.current = '';
      explicitServerSwitchRef.current = false;
    }
    // Edits while the URL is still the known server (or the URL field is blank, e.g. after
    // sign-out) can update its identity set. During a draft switch to an unknown origin,
    // newly typed local/alternate values belong to the new server and stay out of the old set.
    const canEditKnown = !activeUrl || isKnownServerTarget(activeUrl);
    const oldLocal = normalizeBaseUrl(previous.localUrl || '');
    const oldAlternates = (previous.alternateUrls || []).map((url) => normalizeBaseUrl(url || '')).filter(Boolean);
    const nextUrl = updatedFields.url !== undefined ? normalizeBaseUrl(updatedFields.url) : activeUrl;
    const nextUsername = updatedFields.username !== undefined
      ? String(updatedFields.username || '').trim().toLowerCase()
      : String(previous.username || '').trim().toLowerCase();
    const identityChanged = (updatedFields.url !== undefined && nextUrl !== activeUrl)
      || (updatedFields.username !== undefined
        && nextUsername !== String(previous.username || '').trim().toLowerCase());
    const passwordProvided = updatedFields.password !== undefined && updatedFields.password !== '';
    if (canEditKnown && updatedFields.localUrl !== undefined) {
      const local = normalizeBaseUrl(updatedFields.localUrl || '');
      if (oldLocal && oldLocal !== local && oldLocal !== activeUrl && oldLocal !== primaryServerUrlRef.current && !oldAlternates.includes(oldLocal)) known.delete(oldLocal);
      if (local) known.add(local);
    }
    if (canEditKnown && updatedFields.alternateUrls !== undefined) {
      const nextAlternates = updatedFields.alternateUrls.map((url) => normalizeBaseUrl(url || '')).filter(Boolean);
      for (const old of oldAlternates) {
        if (!nextAlternates.includes(old) && old !== activeUrl && old !== primaryServerUrlRef.current && old !== oldLocal) known.delete(old);
      }
      for (const alternate of nextAlternates) known.add(alternate);
    }
    if (updatedFields.url !== undefined) {
      explicitServerSwitchRef.current = Boolean(nextUrl) && known.size > 0 && !isKnownServerTarget(nextUrl);
    } else if (canEditKnown && (updatedFields.localUrl !== undefined || updatedFields.alternateUrls !== undefined)) {
      explicitServerSwitchRef.current = false;
    }
    setServerConfig((prev) => {
      const next = { ...prev, ...updatedFields };
      // Draft forms open with an empty password: an unchanged identity keeps the working token /
      // saved password instead of clearing a valid session just by pressing Connect.
      if (!signingOut && !identityChanged && updatedFields.password === '') {
        next.password = previous.password || '';
        next.deviceToken = previous.deviceToken || '';
        next.deviceTokenId = previous.deviceTokenId || '';
      }
      if (identityChanged && updatedFields.password === undefined) next.password = '';
      if (identityChanged || passwordProvided) {
        next.deviceToken = '';
        next.deviceTokenId = '';
      }
      if (
        updatedFields.url !== undefined ||
        updatedFields.username !== undefined ||
        updatedFields.password !== undefined
      ) {
        next.connectionStatus = 'disconnected';
        setConnectionError(null);
      }
      return next;
    });
  }, [isKnownServerTarget]);

  const handleTestConnection = React.useCallback((draft?: Pick<ServerConfig, 'url' | 'username' | 'password'>) => {
    const prev = { ...serverConfigRef.current, ...draft };
    const fallback =
      normalizeBaseUrl(prev.url) ||
      normalizeBaseUrl(prev.localUrl || '') ||
      normalizeBaseUrl((prev.alternateUrls || [])[0] || '');
    if (!fallback) {
      setServerConfig((cur) => ({ ...cur, connectionStatus: 'disconnected' }));
      setConnectionError(t('serverConnection.enterTheServerAddress'));
      return;
    }
    if (draft) {
      if (serverConfigRef.current.deviceToken) draftBackup.current = serverConfigRef.current;
      handleServerConfigChange(draft);
    }
    setConnectionError(null);
    // A test of an address that belongs to another server must probe that address directly
    // (not the old LAN/alternate candidates); clear the old setup only after it succeeds.
    const targetUrl = normalizeBaseUrl(prev.url) || fallback;
    explicitServerSwitchRef.current = knownServerUrlsRef.current.size > 0 && !isKnownServerTarget(targetUrl);
    setServerConfig((cur) => ({
      ...cur,
      url: normalizeBaseUrl(cur.url) || fallback,
      connectionStatus: 'testing',
    }));
  }, [isKnownServerTarget, handleServerConfigChange]);

  const tryAutoReconnect = React.useCallback(() => {
    const prev = serverConfigRef.current;
    if (prev.connectionStatus === 'connected' || prev.connectionStatus === 'testing') return;
    if (!shouldAutoReconnect(prev)) return;
    setConnectionError(null);
    setServerConfig((cur) =>
      cur.connectionStatus === 'connected' || cur.connectionStatus === 'testing'
        ? cur
        : { ...cur, connectionStatus: 'testing' },
    );
  }, []);

  const maybeSwitchServerUrl = React.useCallback(async (net?: { ssid?: string | null; transport?: string | null }) => {
    const prev = serverConfigRef.current;
    if (!prev.autoSwitch || !isNativeApp()) return;
    if (prev.connectionStatus === 'testing') return;
    if (prev.connectionStatus !== 'connected' && !shouldAutoReconnect(prev)) return;
    const ssid = net?.ssid;
    const transport = net?.transport;
    const gen = ++urlSwitchGenRef.current;
    const current = normalizeBaseUrl(prev.url);
    const urls = candidateServerUrls(prev, ssid, transport);
    const preferred = urls[0] || current;
    const leftHome = transport === 'cellular' || transport === 'none'
      || (normalizeSsid(prev.localSsid) && normalizeSsid(ssid || '') && normalizeSsid(prev.localSsid) !== normalizeSsid(ssid || ''));
    // On the home Wi-Fi the LAN URL is already active — don't probe on every signal change.
    // Leaving Wi-Fi often keeps status "connected" and an empty SSID, which used to look
    // like "already on the right URL" and skipped the external address until the next launch.
    if (!leftHome && preferred === current && prev.connectionStatus === 'connected') return;
    const picked = await pickReachableUrl(prev, ssid, transport);
    if (urlSwitchGenRef.current !== gen) return;
    if (!picked || (picked === current && prev.connectionStatus === 'connected')) return;
    // Auto-switch picked a member of the old server: a draft URL or a failed Connect cannot
    // turn that successful connection into an explicit server switch that clears the setup.
    if (isKnownServerTarget(picked)) explicitServerSwitchRef.current = false;
    setConnectionError(null);
    setServerConfig((cur) => ({
      ...cur,
      url: picked,
      connectionStatus: 'testing',
    }));
  }, [isKnownServerTarget, pickReachableUrl]);

  // Foreground resume: server may have come back after a failed boot probe.
  React.useEffect(() => {
    if (!serverConfigReady || !isNativeApp()) return;
    const sub = CapApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) return;
      const prev = serverConfigRef.current;
      if (prev.autoSwitch) {
        void getNetworkStatus().then((net) => void maybeSwitchServerUrl(net));
        return;
      }
      tryAutoReconnect();
    });
    return () => {
      void sub.then((h) => h.remove()).catch(() => {});
    };
  }, [maybeSwitchServerUrl, serverConfigReady, tryAutoReconnect]);

  // WebView получает online/offline из ConnectivityManager — статус в шапке
  // реагирует мгновенно, а не после первого упавшего запроса.
  React.useEffect(() => {
    if (!serverConfigReady || !isNativeApp()) return;
    const onOffline = () => markServerDisconnected();
    const onOnline = () => {
      const prev = serverConfigRef.current;
      if (prev.autoSwitch) {
        void getNetworkStatus().then((net) => void maybeSwitchServerUrl(net));
        return;
      }
      tryAutoReconnect();
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [maybeSwitchServerUrl, serverConfigReady, markServerDisconnected, tryAutoReconnect]);

  React.useEffect(() => {
    if (!serverConfigReady || !isNativeApp()) return;
    if (!serverConfig.autoSwitch) return;
    let timer = 0;
    const unsub = subscribeNetworkChanges((status) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void maybeSwitchServerUrl(status);
      }, 400);
    });
    return () => {
      window.clearTimeout(timer);
      unsub();
    };
  }, [maybeSwitchServerUrl, serverConfig.autoSwitch, serverConfigReady]);

  // Самолечение «застрял офлайн»: transient-ошибка boot-пробы или упавший запрос
  // без последующего события online не должны оставлять приложение офлайн навсегда.
  React.useEffect(() => {
    if (!serverConfigReady || !isNativeApp()) return;
    if (serverConfig.connectionStatus !== 'disconnected') return;
    if (!shouldAutoReconnect(serverConfig)) return;
    const attempt = reconnectAttemptRef.current;
    const delay = [2_000, 5_000, 15_000, 30_000][Math.min(attempt, 3)];
    const timer = window.setTimeout(() => {
      reconnectAttemptRef.current = attempt + 1;
      tryAutoReconnect();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [serverConfigReady, serverConfig, tryAutoReconnect]);

  const applyPairingLogin = React.useCallback((result: {
    url: string;
    username: string;
    deviceToken: string;
    deviceTokenId: string;
  }) => {
    setConnectionError(null);
    explicitServerSwitchRef.current = knownServerUrlsRef.current.size > 0
      && !isKnownServerTarget(result.url);
    setServerConfig((prev) => ({
      ...prev,
      url: result.url,
      username: result.username,
      password: '',
      deviceToken: result.deviceToken,
      deviceTokenId: result.deviceTokenId,
      connectionStatus: 'testing',
    }));
  }, [isKnownServerTarget]);

  const isVerifyingConnection = serverConfig.connectionStatus === 'testing';

  return {
    serverConfig,
    setServerConfig,
    serverConfigReady,
    connectionError,
    setConnectionError,
    markServerDisconnected,
    reportConnectionLost,
    markAuthExpired,
    handleServerConfigChange,
    handleTestConnection,
    applyPairingLogin,
    isVerifyingConnection,
  };
}
