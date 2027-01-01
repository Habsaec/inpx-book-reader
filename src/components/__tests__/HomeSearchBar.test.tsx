// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import HomeSearchBar from '../HomeSearchBar';
import type { ServerConfig } from '../../types';

vi.mock('../../lib/inpxClient', () => ({
  fetchSearchSuggestions: async () => ({ authors: [{ name: 'First author' }] }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('hides previous suggestions immediately when the search changes', async () => {
  render(<HomeSearchBar serverConfig={{} as ServerConfig} isOnline
    onPickBook={vi.fn()} onPickSeries={vi.fn()} onPickAuthor={vi.fn()} onSubmitSearch={vi.fn()} />);
  const field = document.querySelector('input')!;
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: 'First' } });
  await screen.findByText('First author');
  fireEvent.change(field, { target: { value: 'Second' } });
  expect(screen.queryByText('First author')).toBeNull();
});

it('keeps the results scrollable above the Android keyboard when the viewport shrinks', async () => {
  const viewport = Object.assign(new EventTarget(), { height: 600, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
  render(<HomeSearchBar serverConfig={{} as ServerConfig} isOnline
    onPickBook={vi.fn()} onPickSeries={vi.fn()} onPickAuthor={vi.fn()} onSubmitSearch={vi.fn()} />);
  const field = document.querySelector('input')!;
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: 'First' } });
  const panel = (await screen.findByText('First author')).closest('button')!.parentElement!;
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ top: 150 } as DOMRect);
  viewport.height = 380;
  viewport.dispatchEvent(new Event('resize'));
  expect(panel.style.maxHeight).toContain('222px');
});
