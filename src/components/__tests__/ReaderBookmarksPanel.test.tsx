// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ReaderBookmarksPanel from '../mybooks/ReaderBookmarksPanel';
import type { LocalReaderBookmarkItem } from '../../lib/offlineReaderStore';
import type { ServerConfig } from '../../types';

afterEach(cleanup);

const serverConfig: ServerConfig = {
  url: 'http://127.0.0.1:3000',
  connectionStatus: 'connected',
};

const bookmark: LocalReaderBookmarkItem = {
  id: 7,
  bookId: 'b1',
  bookTitle: 'Книга',
  label: 'Закладка',
  position: '10',
  ext: 'fb2',
};

it('opens the bookmark from the whole card and renames via the explicit edit button', () => {
  const onOpenBookmark = vi.fn();
  const onRenameBookmark = vi.fn(async () => {});
  render(
    <ReaderBookmarksPanel
      bookmarks={[bookmark]}
      serverConfig={serverConfig}
      onOpenBookmark={onOpenBookmark}
      onRemoveBookmark={vi.fn()}
      onRenameBookmark={onRenameBookmark}
    />,
  );

  const open = screen.getByRole('button', { name: 'Открыть закладку «Закладка»' });
  expect(open.textContent).toContain('Книга');
  expect(open.textContent).toContain('Закладка');

  fireEvent.click(screen.getByText('Закладка'));
  expect(onOpenBookmark).toHaveBeenCalledTimes(1);
  expect(onOpenBookmark).toHaveBeenCalledWith(
    'b1',
    '10',
    expect.objectContaining({ id: 'b1', title: 'Книга' }),
  );
  expect(screen.queryByRole('textbox')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Изменить название закладки' }));
  const input = screen.getByLabelText('Название закладки') as HTMLInputElement;
  expect(input.value).toBe('');
  fireEvent.change(input, { target: { value: 'Новое имя' } });
  expect(screen.getByRole('button', { name: 'Сохранить' })).toBeTruthy();
  fireEvent.submit(input.form!);
  expect(onRenameBookmark).toHaveBeenCalledWith('b1', 7, 'Новое имя');
});
