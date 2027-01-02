// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { useAppBackButton } from '../useAppBackButton';

const native = vi.hoisted(() => ({ back: () => {}, exitApp: vi.fn() }));
vi.mock('../../lib/platform', () => ({ isNativeApp: () => true }));
vi.mock('@capacitor/app', () => ({
  App: {
    exitApp: native.exitApp,
    addListener: async (_: string, handler: () => void) => {
      native.back = handler;
      return { remove: vi.fn() };
    },
  },
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it.each(['pointerdown', 'visibilitychange'])('cancels the prompt and pending exit on %s', (event) => {
  vi.useFakeTimers();
  const dismiss = vi.fn();
  const show = vi.fn(() => dismiss);
  renderHook(() => useAppBackButton(show));
  native.back();
  document.dispatchEvent(new Event(event));
  expect(dismiss).toHaveBeenCalledOnce();
  native.back();
  vi.runOnlyPendingTimers();
  expect(show).toHaveBeenCalledTimes(2);
  expect(native.exitApp).not.toHaveBeenCalled();
  native.back();
  vi.runOnlyPendingTimers();
  expect(native.exitApp).toHaveBeenCalledOnce();
});
