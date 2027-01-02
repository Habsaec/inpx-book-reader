/**
 * Обработка кнопки/жеста «Назад» на Android.
 *
 * 📱 ТОЛЬКО ANDROID. Использует Capacitor App API.
 *
 * @see AGENTS.md — приложение только для Android
 */

import React from 'react';
import { App as CapApp } from '@capacitor/app';
import { consumeAppBack } from './useBackHandler';
import { isNativeApp } from '../lib/platform';

const EXIT_WINDOW_MS = 4000;

/**
 * Системная кнопка / жест «Назад» (Capacitor) и клавиша Escape в браузере.
 * На корне: первый Back показывает подсказку (`onExitPrompt`), второй за EXIT_WINDOW_MS — выход.
 */
export function useAppBackButton(onExitPrompt?: () => (() => void) | undefined, onRootBack?: () => boolean) {
  const dismissPrompt = React.useRef<(() => void) | undefined>(undefined);
  const lastBackAt = React.useRef(0);
  const onExitPromptRef = React.useRef(onExitPrompt);
  onExitPromptRef.current = onExitPrompt;
  /** «Домашний экран»: Back on the root never leaves the app (a launcher has nowhere to exit to). */
  const onRootBackRef = React.useRef(onRootBack);
  onRootBackRef.current = onRootBack;

  // Сброс окна «ещё раз для выхода»: любая навигация/оверлей между двумя Back
  // означает, что второй Back — не подтверждение выхода.
  const resetExitPrompt = React.useCallback(() => {
    lastBackAt.current = 0;
    dismissPrompt.current?.();
    dismissPrompt.current = undefined;
  }, []);

  React.useEffect(() => {
    if (!isNativeApp()) return;

    document.addEventListener('pointerdown', resetExitPrompt, true);
    document.addEventListener('visibilitychange', resetExitPrompt);
    const subPromise = CapApp.addListener('backButton', () => {
      if (consumeAppBack()) {
        resetExitPrompt();
        return;
      }
      if (onRootBackRef.current?.()) {
        resetExitPrompt();
        return;
      }
      const now = Date.now();
      if (now - lastBackAt.current < EXIT_WINDOW_MS) {
        resetExitPrompt();
        // finish() внутри обработчика Back на Android 13+ часто игнорируется.
        window.setTimeout(() => {
          void CapApp.exitApp();
        }, 0);
        return;
      }
      lastBackAt.current = now;
      dismissPrompt.current = onExitPromptRef.current?.();
    });

    return () => {
      document.removeEventListener('pointerdown', resetExitPrompt, true);
      document.removeEventListener('visibilitychange', resetExitPrompt);
      void subPromise.then((handle) => handle.remove()).catch(() => {});
    };
  }, [resetExitPrompt]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (consumeAppBack()) {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return { resetExitPrompt };
}
