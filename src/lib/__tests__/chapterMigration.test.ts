import { expect, it, vi } from 'vitest';
import { migrateBookChaptersPathIfNeeded, bookChaptersPath } from '../bookStorage';
import type { Book } from '../../types';
import type { StorageDirectory } from '../storageDirectory';

const files = vi.hoisted(() => ({
  fileExists: vi.fn(async ({ path }) => ({ exists: path === 'old.json' })),
  readTextFile: vi.fn(async () => ({ content: '[]' })),
  writeTextFile: vi.fn(), deleteFile: vi.fn(),
}));
vi.mock('../bookStoragePlugin', () => ({ BookStorage: files }));

it('keeps the existing chapter path until a migration succeeds', async () => {
  const book = { id: '123', chaptersPath: 'old.json' } as Book;
  const dir = { uri: 'tree' } as StorageDirectory;
  files.writeTextFile.mockRejectedValueOnce(Error('full'));
  expect(await migrateBookChaptersPathIfNeeded(dir, book)).toBe(book);
  expect(files.deleteFile).not.toHaveBeenCalled();
  expect((await migrateBookChaptersPathIfNeeded(dir, book)).chaptersPath).toBe(bookChaptersPath(book.id));
});
