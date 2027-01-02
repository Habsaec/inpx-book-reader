import { expect, it, vi } from 'vitest';
import { removeBookFromDirectory } from '../bookStorage';
import { BookStorage } from '../bookStoragePlugin';

vi.mock('../bookStoragePlugin', () => ({ BookStorage: { deleteFile: vi.fn() } }));

it('reports a denied book deletion and preserves the companion file', async () => {
  vi.mocked(BookStorage.deleteFile).mockRejectedValueOnce(new Error('permission denied'));
  await expect(removeBookFromDirectory({ uri: 'content://library', label: 'Library' }, 'a.epub', 'a.json'))
    .rejects.toThrow('permission denied');
  expect(BookStorage.deleteFile).toHaveBeenCalledTimes(1);
});
