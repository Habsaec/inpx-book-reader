// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ServerNetworkSettings from '../ServerNetworkSettings';
import type { ServerConfig } from '../../types';

vi.mock('../../lib/platform', () => ({
  isAndroid: () => true,
  isNativeApp: () => true,
  isDevBrowser: () => false,
}));

vi.mock('../../lib/networkInfo', () => ({
  getNetworkStatus: vi.fn(async () => ({ transport: 'wifi', ssid: 'home' })),
  requestSsidAccess: vi.fn(async () => ({ transport: 'wifi', ssid: 'home' })),
  subscribeNetworkChanges: vi.fn(() => () => {}),
}));

afterEach(cleanup);

const config: ServerConfig = {
  url: 'http://192.168.1.10:3000',
  connectionStatus: 'connected',
  autoSwitch: true,
  localSsid: 'home',
  localUrl: 'http://192.168.1.10:3000',
  alternateUrls: ['https://a.example'],
};

describe('ServerNetworkSettings accessibility', () => {
  it('labels the auto-switch and network edit fields', () => {
    render(<ServerNetworkSettings serverConfig={config} onChangeServerConfig={vi.fn()} />);

    const autoSwitch = screen.getByRole('switch', { name: 'Автоматическая смена URL' });
    expect(autoSwitch.getAttribute('aria-labelledby')).toBe('server-auto-switch-label');
    expect(autoSwitch.getAttribute('aria-describedby')).toBe('server-auto-switch-desc');

    fireEvent.click(screen.getByRole('button', { name: 'Изменить Имя сети' }));
    expect(screen.getByLabelText('Имя сети')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    fireEvent.click(screen.getByRole('button', { name: 'Изменить Адрес сервера' }));
    expect(screen.getByLabelText('Адрес сервера')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    fireEvent.click(screen.getByRole('button', { name: 'https://a.example' }));
    expect(screen.getByLabelText('Альтернативный адрес')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));

    fireEvent.click(screen.getByRole('button', { name: 'Добавить адрес' }));
    expect(screen.getByLabelText('Альтернативный адрес')).toBeTruthy();
  });
});
