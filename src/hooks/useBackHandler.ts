import React from 'react';

type BackHandler = () => boolean;

export const BackScopeActive = React.createContext(true);

const stack: BackHandler[] = [];

/** Вызвать зарегистрированные обработчики (последний добавленный — первый). */
export function consumeAppBack(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i]()) return true;
  }
  return false;
}

/** Регистрирует обработчик «Назад». Верните true, если событие обработано. */
export function useBackHandler(handler: () => boolean, enabled = true) {
  const active = React.useContext(BackScopeActive);
  // Keep the registration order when switching tabs, including nested dialogs.
  const handlerRef = React.useRef(handler);
  handlerRef.current = active ? handler : () => false;

  React.useEffect(() => {
    if (!enabled) return;

    const wrapped = () => handlerRef.current();
    stack.push(wrapped);
    return () => {
      const idx = stack.indexOf(wrapped);
      if (idx >= 0) stack.splice(idx, 1);
    };
  }, [enabled]);
}

/** Закрыть оверлей/шит по Android Back. */
export function useOverlayBackHandler(open: boolean, onClose: () => void) {
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  useBackHandler(() => {
    onCloseRef.current();
    return true;
  }, open);
}
