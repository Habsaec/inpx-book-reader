// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { consumeAppBack } from '../../hooks/useBackHandler';
import { PageTitleProvider, usePageTitleTop } from '../../ui/pageTitle';
import LibraryCollections from '../mybooks/LibraryCollections';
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

it('keeps shelf names distinguishable alongside share, export and home controls', () => {
  const shelves = [1, 2].map(id => ({ id, name: 'Long shelf name with a common prefix ' + id }));
  const select = vi.fn();
  const share = vi.fn();
  render(<LibraryCollections seg="shelves" activeShelfKey={null} highlightCurrent={false}
    counts={{}} shelves={shelves} onSelect={vi.fn()} onSelectShelf={select}
    onToggleShelfShared={share} onExportShelfInpx={vi.fn()} onToggleShelfHome={vi.fn()} />);
  const label = screen.getByText(shelves[1].name);
  expect(label.classList.contains('truncate')).toBe(false);
  fireEvent.click(label);
  expect(select).toHaveBeenCalledWith(shelves[1]);
  expect(share).not.toHaveBeenCalled();
});
