// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';

const cache = vi.hoisted(() => ({
  calls: [] as Array<{ bookId: string; variant: string }>,
}));

vi.mock('../../lib/coverCache', () => ({
  peekCoverMemory: () => null,
  resolveCoverUrl: async ({ bookId, variant }: { bookId: string; variant?: string }) => {
    cache.calls.push({ bookId, variant: variant ?? 'thumb' });
    return document.documentElement.dataset.eink === '1' ? 'blob:hd-cover' : 'blob:sd-cover';
  },
}));

import BookCover from '../BookCover';

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.eink;
  cache.calls.length = 0;
});

describe('BookCover E-Ink refresh', () => {
  it('reloads the cover when html[data-eink] toggles', async () => {
    const { container } = render(<BookCover bookId="book-1" serverConfig={null} />);
    await waitFor(() => expect(cache.calls).toHaveLength(1));
    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:sd-cover');

    act(() => {
      document.documentElement.dataset.eink = '1';
    });
    await waitFor(() => expect(cache.calls).toHaveLength(2));
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:hd-cover'));
  });
});
