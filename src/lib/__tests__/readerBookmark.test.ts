import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

it('rejects a saved bookmark only at the same position, including after reload', () => {
  const path = fileURLToPath(new URL('../../../public/inpx-reader/reader.js', import.meta.url));
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('const pendingBookmarks =');
  const end = source.indexOf('async function removeBookmark', start);
  const api = vi.fn(async () => ({ ok: false }));
  const toast = vi.fn();
  const view = { lastLocation: { cfi: 'a', tocItem: { label: 'Chapter' } } };
  const add = new Function('view', 'api', 'toast', 'bookmarksData', `
    const annotationGoTarget = x => x, readerPositionFromLocation = x => x;
    const rt = x => x, fb2TocLabel = x => x;
    ${source.slice(start, end)}
    return addBookmark;
  `)(view, api, toast, [{ position: 'a', title: 'Chapter' }]);
  add();
  expect(toast).toHaveBeenCalledWith('readerJs.bookmarkExists');
  expect(api).not.toHaveBeenCalled();
  view.lastLocation.cfi = 'b';
  add();
  add();
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith('POST', '/bookmarks', { position: 'b', title: 'Chapter' });
});
