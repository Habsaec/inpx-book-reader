// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const store = vi.hoisted(() => ({
  value: 'auto',
  writes: [] as string[],
}));

vi.mock('../../lib/platform', () => ({
  isAndroid: () => false,
}));

vi.mock('../../lib/appSettings', () => ({
  APP_SETTING_KEYS: { einkMode: 'eink_mode' },
  APP_SETTINGS_HYDRATED_EVENT: 'inpx-app-settings-hydrated',
  getAppSettingString: () => store.value,
  setAppSettingRaw: (_key: string, value: string) => {
    store.writes.push(value);
    store.value = value;
  },
}));

import { useEinkMode } from '../useEinkMode';

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.eink;
  store.value = 'auto';
  store.writes.length = 0;
});

describe('useEinkMode', () => {
  it('re-reads the saved mode after settings hydration without overwriting it', () => {
    const { result } = renderHook(() => useEinkMode(true));
    expect(result.current.pref).toBe('auto');
    expect(store.writes).toEqual([]);

    store.value = 'on';
    act(() => {
      window.dispatchEvent(new Event('inpx-app-settings-hydrated'));
    });
    expect(result.current.pref).toBe('on');
    expect(result.current.active).toBe(true);
    expect(store.writes).toEqual([]);
  });

  it('persists only explicit changes and follows backup restore events', () => {
    const { result } = renderHook(() => useEinkMode(true));
    act(() => {
      result.current.setPref('off');
    });
    expect(store.writes).toEqual(['off']);
    expect(result.current.pref).toBe('off');

    store.value = 'on';
    act(() => {
      window.dispatchEvent(new Event('inpx-settings'));
    });
    expect(result.current.pref).toBe('on');
    expect(store.writes).toEqual(['off']);
  });
});
