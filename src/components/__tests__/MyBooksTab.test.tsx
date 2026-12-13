// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { consumeAppBack } from '../../hooks/useBackHandler';
import { PageTitleProvider, usePageTitleTop } from '../../ui/pageTitle';
import MyBooksTab from '../MyBooksTab';

function BackButton() {
  const page = usePageTitleTop();
  return page?.onBack ? <button onClick={page.onBack}>Назад</button> : null;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([false, true])('returns from a profile collection by toolbar or system Back (wide=%s)', (wide) => {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const result = matchMedia(query);
    if (query === '(min-width: 900px)') Object.defineProperty(result, 'matches', { value: wide });
    return result;
  });
  const actions = { onReturnToProfile: vi.fn() };
  const props: React.ComponentProps<typeof MyBooksTab> = {
    serverConfig: { url: '', username: '', password: '', connectionStatus: 'disconnected' },
    isAppDark: false,
    isOnline: false,
    canDownloadOnline: false,
    downloadedBookIds: [],
    localOfflineBooks: [],
    onOpenBook: vi.fn(),
    onContinueBook: vi.fn(),
    ...actions,
  };
  const view = (n?: number) => (
    <PageTitleProvider>
      <BackButton />
      <MyBooksTab {...props} openRequest={n ? { seg: 'read', n } : null} />
    </PageTitleProvider>
  );
  const { rerender } = render(view(1));

  // A request can arrive with the very first render of a lazily mounted tab.
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
  expect(actions.onReturnToProfile).toHaveBeenCalledTimes(1);

  rerender(view(2));
  act(() => { expect(consumeAppBack()).toBe(true); });
  expect(actions.onReturnToProfile).toHaveBeenCalledTimes(2);
});
