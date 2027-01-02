// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ServerConfig } from '../../../types';

const api = vi.hoisted(() => ({
  calls: [] as Array<{ kind: string; prefix: string; url: string }>,
}));

vi.mock('../../../lib/inpxClient', () => ({
  displayAuthorName: (name: string) => name,
  fetchAlphaIndex: async (config: ServerConfig, kind: 'authors' | 'series', prefix: string) => {
    api.calls.push({ kind, prefix, url: config.url });
    if (!prefix) {
      return { kind, prefix: '', total: 2, groups: [{ prefix: 'к', count: 2 }], items: [] };
    }
    return {
      kind,
      prefix,
      total: 1,
      groups: [],
      items: [{ name: 'Книга', displayName: 'Книга', bookCount: 1 }],
    };
  },
}));

import AlphaIndexPanel from '../AlphaIndexPanel';

const serverA: ServerConfig = { url: 'http://a', username: 'u1', connectionStatus: 'connected' };
const serverB: ServerConfig = { url: 'http://b', username: 'u1', connectionStatus: 'connected' };

afterEach(() => {
  cleanup();
  api.calls.length = 0;
});

describe('AlphaIndexPanel prefix scope', () => {
  it('does not leak an open authors prefix into series or another server', async () => {
    const { rerender } = render(
      <AlphaIndexPanel kind="authors" serverConfig={serverA} onOpen={vi.fn()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'К' }));
    await waitFor(() => expect(api.calls.some((c) => c.kind === 'authors' && c.prefix === 'к')).toBe(true));

    api.calls.length = 0;
    rerender(<AlphaIndexPanel kind="series" serverConfig={serverA} onOpen={vi.fn()} />);
    await waitFor(() => expect(api.calls.some((c) => c.kind === 'series' && c.prefix === '')).toBe(true));
    expect(api.calls.some((c) => c.prefix === 'к')).toBe(false);

    api.calls.length = 0;
    rerender(<AlphaIndexPanel kind="authors" serverConfig={serverB} onOpen={vi.fn()} />);
    await waitFor(() => expect(api.calls.some((c) => c.url === 'http://b' && c.prefix === '')).toBe(true));
    expect(api.calls.some((c) => c.prefix === 'к')).toBe(false);
  });
});
