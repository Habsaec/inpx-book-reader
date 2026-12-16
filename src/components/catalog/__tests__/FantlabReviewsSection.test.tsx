// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FantlabReviewsSection from '../FantlabReviewsSection';
import * as inpxClient from '../../../lib/inpxClient';
import type { FantlabResponse } from '../../../lib/inpxClient';
import type { ServerConfig } from '../../../types';

const serverConfig: ServerConfig = { url: 'http://192.168.1.30:3000', connectionStatus: 'connected' };

const linkedResponse: FantlabResponse = {
  status: 'linked',
  work: {
    workId: 42,
    name: 'Старое произведение',
    nameOrig: 'Old Work',
    type: 'novel',
    year: 2001,
    author: 'Автор',
    rating: 8,
    voters: 10,
    url: '',
    fetchedAt: '2026-01-01 00:00:00',
  },
  reviews: {
    page: 1,
    pageSize: 15,
    totalCount: 1,
    hasMore: false,
    sort: 'rating',
    items: [{
      id: 7,
      userName: 'Читатель',
      date: '2026-01-01',
      dateIso: '2026-01-01',
      mark: 9,
      votes: 0,
      textHtml: '<p>Старый отзыв</p>',
    }],
  },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('FantlabReviewsSection', () => {
  it('drops the stale linked work and reviews when the candidate GET fails after unlinking', async () => {
    const fetchSpy = vi.spyOn(inpxClient, 'fetchBookExternalReviews')
      .mockResolvedValueOnce(linkedResponse)
      .mockRejectedValueOnce(new Error('Сеть недоступна'));
    const unlinkSpy = vi.spyOn(inpxClient, 'unlinkBookExternalReviews').mockResolvedValue({ ok: true });

    render(
      <FantlabReviewsSection
        bookId="book-1"
        serverConfig={serverConfig}
        isAppDark={false}
        fantlabEnabled
        litresEnabled={false}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'FantLab' }));
    expect(await screen.findByText(/Старое произведение/)).toBeTruthy();
    expect(await screen.findByText('Старый отзыв')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Сменить произведение' }));

    expect(unlinkSpy).toHaveBeenCalledWith(serverConfig, 'book-1', 'fantlab');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Сеть недоступна');
    await waitFor(() => expect(screen.queryByText(/Старое произведение/)).toBeNull());
    expect(screen.queryByText('Старый отзыв')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Сменить произведение' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeTruthy();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1][3]).toMatchObject({ page: 1, sort: 'rating', auto: false });
  });
});
