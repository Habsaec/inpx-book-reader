// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SnackbarProvider } from '../../ui/Snackbar';
import CatalogTab from '../CatalogTab';
import type { Book, ServerConfig } from '../../types';

afterEach(cleanup);

it('lists downloaded authors without a prior server search when offline', () => {
  render(<SnackbarProvider><CatalogTab
    serverConfig={{ url: '', connectionStatus: 'disconnected' } as ServerConfig}
    subTab="authors" isAppDark={false}
    localBooks={[{ id: '1', author: 'Fixture Reader', title: 'Local' } as Book]}
    downloadedBookIds={['1']} favoriteAuthors={[]} favoriteSeries={[]}
    onOpenBook={vi.fn()} onEnqueueDownload={vi.fn()}
    onToggleFavoriteAuthor={vi.fn()} onToggleFavoriteSeries={vi.fn()}
  /></SnackbarProvider>);
  expect(screen.getByText('Fixture Reader')).toBeTruthy();
});
