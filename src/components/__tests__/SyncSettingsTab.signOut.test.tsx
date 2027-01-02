// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

const { forgetAccountForConfig, clearServerCredentials, confirm, snackbarShow } = vi.hoisted(() => ({
  forgetAccountForConfig: vi.fn(async () => {}),
  clearServerCredentials: vi.fn(async () => {}),
  confirm: vi.fn(async () => true),
  snackbarShow: vi.fn(),
}));

vi.mock('../../ui/Dialog', () => ({
  useDialog: () => ({ confirm, dismiss: () => {} }),
}));

vi.mock('../../ui/Snackbar', () => ({
  useSnackbar: () => ({ show: snackbarShow }),
}));

vi.mock('../../lib/accounts', () => ({ forgetAccountForConfig }));

vi.mock('../../lib/secureServerConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/secureServerConfig')>();
  return { ...actual, clearServerCredentials };
});

vi.mock('../../lib/scanAppPairingQr', () => ({
  scanAppPairingQr: vi.fn(),
  isQrScanCanceled: () => false,
}));

vi.mock('../ServerNetworkSettings', () => ({
  default: () => null,
  canTestServerConnection: () => true,
}));

vi.mock('../HomeLayoutSettings', () => ({
  default: () => null,
  HomeDeviceBlocksSettings: () => null,
}));

vi.mock('../LauncherSettings', () => ({ default: () => null }));
vi.mock('../SleepScreenSettings', () => ({ default: () => null }));
vi.mock('../StoredBooksSettings', () => ({ default: () => null }));
vi.mock('../AppUpdateSection', () => ({ default: () => null }));

import * as client from '../../lib/inpxClient';
import { setDownloadFormat } from '../../lib/downloadFormatPreference';
import SyncSettingsTab from '../SyncSettingsTab';

const serverConfig = {
  url: 'http://192.168.1.10:3000',
  username: 'a',
  password: 'p',
  deviceToken: 'dt',
  deviceTokenId: 'id',
  connectionStatus: 'connected' as const,
  autoSwitch: true,
  localSsid: 'HomeWifi',
  localUrl: 'http://192.168.1.10:3000',
  alternateUrls: ['https://a.example.ts.net'],
};

function renderSettings(overrides: Partial<React.ComponentProps<typeof SyncSettingsTab>> = {}) {
  return render(
    <SyncSettingsTab
      embedded
      active
      storageDirectory={null}
      onChangeStorageDirectory={vi.fn()}
      appearance="auto"
      onChangeAppearance={vi.fn()}
      colorSource="app"
      onChangeColorSource={vi.fn()}
      isAppDark={false}
      einkMode="off"
      onChangeEinkMode={vi.fn()}
      einkDetected={false}
      serverConfig={serverConfig}
      onChangeServerConfig={vi.fn()}
      onTestConnection={vi.fn()}
      onPairingLogin={vi.fn()}
      onForgetServer={vi.fn()}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  confirm.mockImplementation(async () => true);
  clearServerCredentials.mockImplementation(async () => {});
  forgetAccountForConfig.mockImplementation(async () => {});
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('shows the web preference and restores it if saving the selected download format fails', async () => {
  const save = vi.spyOn(client, 'saveUserPreferences').mockRejectedValue(new Error('offline'));
  setDownloadFormat('azw3');
  try {
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: /Хранилище/ }));
    const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Формат скачивания' });
    expect(select.value).toBe('azw3');
    expect(Array.from(select.options, o => o.value)).toEqual(['azw3', '', 'epub2', 'epub3', 'kepub3', 'fb2zip']);
    fireEvent.change(select, { target: { value: 'fb2zip' } });
    expect(save).toHaveBeenCalledWith(serverConfig, { downloadFormat: 'fb2zip' });
    await waitFor(() => expect(select.value).toBe('azw3'));
    expect(select.disabled).toBe(false);
  } finally {
    cleanup();
    save.mockRestore();
    setDownloadFormat('');
  }
});

describe('SyncSettingsTab sign-out', () => {
  it('clears the signed-out server auto-switch addresses and home SSID', async () => {
    const onChangeServerConfig = vi.fn();
    const onForgetServer = vi.fn();
    renderSettings({ onChangeServerConfig, onForgetServer });

    fireEvent.click(await screen.findByRole('button', { name: /Подключение/ }));
    expect(await screen.findByText('Вы вошли как')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));

    await waitFor(() => expect(onChangeServerConfig).toHaveBeenCalledTimes(1));
    expect(onChangeServerConfig).toHaveBeenCalledWith({
      autoSwitch: false,
      localSsid: '',
      localUrl: '',
      alternateUrls: [],
      url: '',
      username: '',
      password: '',
      deviceToken: '',
      deviceTokenId: '',
      connectionStatus: 'disconnected',
    });
    await waitFor(() => expect(onForgetServer).toHaveBeenCalledTimes(1));
    expect(clearServerCredentials).toHaveBeenCalledTimes(1);
  });
});
