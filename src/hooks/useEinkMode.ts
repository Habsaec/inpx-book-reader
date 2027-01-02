import React from 'react';
import {
  APP_SETTING_KEYS,
  APP_SETTINGS_HYDRATED_EVENT,
  getAppSettingString,
  setAppSettingRaw,
} from '../lib/appSettings';
import {
  applyEinkDataset,
  detectEinkDevice,
  parseEinkModePref,
  resolveEinkActive,
  type DeviceIdentity,
  type EinkModePref,
} from '../lib/einkMode';
import { isAndroid } from '../lib/platform';
import { ReaderNative } from '../lib/readerNative';

function readEinkPref(): EinkModePref {
  return parseEinkModePref(getAppSettingString(APP_SETTING_KEYS.einkMode, 'auto'));
}

export function useEinkMode(libraryReady: boolean) {
  const [pref, setPrefState] = React.useState<EinkModePref>(readEinkPref);
  const [device, setDevice] = React.useState<DeviceIdentity | null>(null);
  const [deviceReady, setDeviceReady] = React.useState(() => !isAndroid());

  React.useEffect(() => {
    const sync = () => setPrefState(readEinkPref());
    // Hydration happens after the first render; a backup restore uses `inpx-settings`.
    window.addEventListener(APP_SETTINGS_HYDRATED_EVENT, sync);
    window.addEventListener('inpx-settings', sync);
    sync();
    return () => {
      window.removeEventListener(APP_SETTINGS_HYDRATED_EVENT, sync);
      window.removeEventListener('inpx-settings', sync);
    };
  }, []);

  React.useEffect(() => {
    if (!libraryReady || !isAndroid()) {
      setDeviceReady(true);
      return;
    }
    let cancelled = false;
    void ReaderNative.getDeviceInfo()
      .then((info) => {
        if (cancelled) return;
        if (info?.onyxDevice) {
          console.info('[eink] onyx frontlight', {
            ok: info.onyxFrontLight,
            status: info.onyxStatus,
            error: info.onyxError,
            writeSettings: info.writeSettings,
          });
        }
        setDevice({
          manufacturer: String(info?.manufacturer || ''),
          brand: String(info?.brand || ''),
          model: String(info?.model || ''),
        });
      })
      .catch(() => {
        if (!cancelled) setDevice(null);
      })
      .finally(() => {
        if (!cancelled) setDeviceReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [libraryReady]);

  const detected = React.useMemo(() => detectEinkDevice(device), [device]);
  const active = React.useMemo(() => resolveEinkActive(pref, device), [pref, device]);

  React.useEffect(() => {
    applyEinkDataset(active);
  }, [active]);

  const setPref = React.useCallback((next: EinkModePref) => {
    setPrefState(next);
    setAppSettingRaw(APP_SETTING_KEYS.einkMode, next);
  }, []);

  return {
    pref,
    setPref,
    active,
    detected,
    device,
    deviceReady,
  };
}
