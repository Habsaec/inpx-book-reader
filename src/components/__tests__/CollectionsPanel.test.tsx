// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CollectionsPanel from '../CollectionsPanel';
import { fetchCollection } from '../../lib/inpxClient';

vi.mock('../../lib/inpxClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/inpxClient')>(),
  fetchCollections: vi.fn(async () => [{ slug: 'classic', title: 'Классика мировой литературы', description: 'Список книг', found: 5, total: 10 }]),
  fetchCollection: vi.fn(async () => null),
}));

it('keeps the collection name readable and limits the preview to two lines', async () => {
  const serverConfig = { url: 'http://localhost:3000', connectionStatus: 'connected' as const };
  const view = render(<CollectionsPanel serverConfig={serverConfig} downloadedBookIds={[]} onClose={vi.fn()} />);
  const title = await screen.findByText('Классика мировой литературы');
  expect(title.classList.contains('truncate')).toBe(false);
  const preview = screen.getByText('Список книг');
  expect(preview.classList.contains('line-clamp-2')).toBe(true);
  expect(preview.classList.contains('block')).toBe(false);
  fireEvent.click(title);
  expect(fetchCollection).toHaveBeenCalledWith(serverConfig, 'classic');
  view.unmount();
});

it('preserves the collection beneath the reader and closes it on a tab switch', async () => {
  const onClose = vi.fn();
  const panel = (active: boolean, selected: boolean) => (
    <CollectionsPanel serverConfig={{ url: 'http://localhost:3000', connectionStatus: 'connected' }}
      downloadedBookIds={[]} onClose={onClose} isTabActive={active} isTabSelected={selected} />
  );
  const view = render(panel(true, true));
  fireEvent.click(await screen.findByText('Классика мировой литературы'));
  view.rerender(panel(false, true));
  view.rerender(panel(true, true));
  expect(onClose).not.toHaveBeenCalled();
  view.rerender(panel(false, false));
  expect(onClose).toHaveBeenCalledOnce();
  view.unmount();
});
