// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { consumeAppBack } from '../../hooks/useBackHandler';
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';
import ProfileScreen from '../ProfileScreen';
import { SnackbarProvider } from '../../ui/Snackbar';
import { DialogProvider } from '../../ui/Dialog';
import type { ServerConfig } from '../../types';
import * as inpxClient from '../../lib/inpxClient';
import type { InpxProfile, YearReview } from '../../lib/inpxClient';
import { getLocale, t } from '../../i18n';

const profile: InpxProfile = {
  user: { username: 'Habsaec', role: 'admin' },
  userStats: {
    readingCount: 4,
    bookmarkCount: 0,
    readBooksCount: 34,
    favoriteAuthorsCount: 2,
    favoriteSeriesCount: 1,
    shelvesCount: 3,
    readerBookmarksCount: 8,
    readerAnnotationsCount: 0,
    sentCount: 1,
    downloadedCount: 1,
    createdAt: '2024-03-02 12:00:00',
  },
  recentBooks: [],
  readerBookmarks: [],
  readerAnnotations: [],
};

const serverConfig: ServerConfig = {
  url: 'http://192.168.1.30:3000',
  username: 'Habsaec',
  password: '',
  connectionStatus: 'connected',
};

function settingsView(overrides: Partial<React.ComponentProps<typeof ProfileScreen>> = {}) {
  return (
    <DialogProvider>
    <SnackbarProvider>
      <ProfileScreen
        profile={null}
        loading
        error=""
        isOnline
        serverConfig={serverConfig}
        onChangeServerConfig={vi.fn()}
        onTestConnection={vi.fn()}
        onPairingLogin={vi.fn()}
        storageDirectory={null}
        onChangeStorageDirectory={vi.fn()}
        appearance="auto"
        onChangeAppearance={vi.fn()}
        colorSource="app"
        onChangeColorSource={vi.fn()}
        isAppDark={false}
        einkMode="off"
        onChangeEinkMode={vi.fn()}
        einkDetected={false}
        localBookCount={46}
        localInProgressCount={3}
        onOpenBook={vi.fn()}
        onOpenAuthor={vi.fn()}
        onOpenGenre={vi.fn()}
        onOpenSeries={vi.fn()}
        {...overrides}
      />
    </SnackbarProvider>
    </DialogProvider>
  );
}

function renderSettings(overrides: Partial<React.ComponentProps<typeof ProfileScreen>> = {}) {
  return render(settingsView(overrides));
}

vi.mock('../../lib/coverCache', () => ({
  peekCoverMemory: () => null,
  resolveCoverUrl: async () => null,
}));

beforeEach(() => {
  vi.spyOn(inpxClient, 'fetchYearReview').mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ProfileScreen', () => {
  it('lists settings sections and opens «Подключение» with who is signed in', () => {
    renderSettings();
    const connection = screen.getByRole('button', { name: /Подключение/ });
    expect(connection.textContent).toContain('Подключён · 192.168.1.30:3000');
    fireEvent.click(connection);
    expect(screen.getByRole('heading', { name: 'Сервер' })).toBeTruthy();
    expect(screen.getByText('Вы вошли как')).toBeTruthy();
    expect(screen.getByText('http://192.168.1.30:3000')).toBeTruthy();
    expect(screen.queryByLabelText('Адрес сервера')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Сменить сервер или аккаунт' }));
    expect(screen.getByDisplayValue('http://192.168.1.30:3000')).toBeTruthy();
    expect(document.querySelectorAll('.inpx-skeleton-pulse')).toHaveLength(0);
  });

  it('keeps the active connection unchanged when cancelling a server edit', () => {
    const onChangeServerConfig = vi.fn();
    const onTestConnection = vi.fn();
    renderSettings({ onChangeServerConfig, onTestConnection });
    fireEvent.click(screen.getByRole('button', { name: /Подключение/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Сменить сервер или аккаунт' }));
    fireEvent.change(screen.getByLabelText('Адрес сервера'), { target: { value: 'http://192.168.1.31:3000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onChangeServerConfig).not.toHaveBeenCalled();
    expect(onTestConnection).not.toHaveBeenCalled();
    expect(screen.getByText('http://192.168.1.30:3000')).toBeTruthy();
  });

  it('shows the login form when not connected', () => {
    renderSettings({ serverConfig: { ...serverConfig, connectionStatus: 'disconnected' } });
    fireEvent.click(screen.getByRole('button', { name: /Подключение/ }));
    expect(screen.getByLabelText('Адрес сервера')).toBeTruthy();
    expect(screen.queryByText('Вы вошли как')).toBeNull();
  });

  it('does not insert a loading placeholder that pushes the form down during connect', () => {
    renderSettings({
      isOnline: false,
      loading: true,
      serverConfig: { ...serverConfig, connectionStatus: 'testing' },
    });
    expect(screen.getByText('Подключение к серверу…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Подключение/ }));
    expect(screen.getByRole('heading', { name: 'Сервер' })).toBeTruthy();
    expect(document.querySelectorAll('.inpx-skeleton-pulse')).toHaveLength(0);
  });

  it('returns from settings to the same scroll position in the profile', () => {
    renderSettings({ profile, loading: false });
    const row = screen.getByRole('button', { name: /Внешний вид/ });
    const list = row.closest<HTMLElement>('.inpx-page-scroll')!;
    list.scrollTop = 850;
    fireEvent.click(row);
    expect(list.hidden).toBe(true);
    act(() => { expect(consumeAppBack()).toBe(true); });
    expect(list.hidden).toBe(false);
    expect(list.scrollTop).toBe(850);
    expect(list.contains(screen.getByRole('button', { name: /Внешний вид/ }))).toBe(true);
  });

  it('shows library stats from the profile next to the local counts', () => {
    renderSettings({ profile, loading: false });
    expect(screen.getByText('Habsaec')).toBeTruthy();
    expect(screen.getByText('Администратор')).toBeTruthy();
    expect(screen.getByText('в библиотеке с марта 2024')).toBeTruthy();
    const stats = screen.getByRole('button', { name: 'Статистика на сервере' });
    expect(stats.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(stats);
    expect(stats.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('34')).toBeTruthy();
    expect(screen.getByText('Прочитано')).toBeTruthy();
    expect(screen.getByText('8')).toBeTruthy();
    expect(screen.getByText('Закладки')).toBeTruthy();
  });

  it('shows the member-since month from the UTC SQLite timestamp in the device timezone', () => {
    const local = new Date('2023-12-31T23:30:00Z');
    const monthKeys = [
      'profileScreen.january', 'profileScreen.february', 'profileScreen.march',
      'profileScreen.april', 'profileScreen.may', 'profileScreen.june',
      'profileScreen.july', 'profileScreen.august', 'profileScreen.september',
      'profileScreen.october', 'profileScreen.november', 'profileScreen.december',
    ] as const;
    renderSettings({
      profile: {
        ...profile,
        userStats: { ...profile.userStats, createdAt: '2023-12-31 23:30:00' },
      },
      loading: false,
    });
    expect(screen.getByText(`в библиотеке с ${t(monthKeys[local.getMonth()])} ${local.getFullYear()}`)).toBeTruthy();
  });

  it('opens the matching «Мои книги» collection from a stat', () => {
    const onOpenLibrary = vi.fn();
    renderSettings({ profile, loading: false, onOpenLibrary });
    fireEvent.click(screen.getByRole('button', { name: /34\s*Прочитано/ }));
    expect(onOpenLibrary).toHaveBeenCalledWith('read');
  });

  it('allows closing the history when the latest response has zero downloads', async () => {
    vi.spyOn(inpxClient, 'fetchDownloadedBooks').mockResolvedValue({ count: 0, page: 1, pages: 1, items: [] });
    renderSettings({ profile, loading: false });
    fireEvent.click(screen.getByRole('button', { name: 'Статистика на сервере' }));
    fireEvent.click(screen.getByRole('button', { name: /История скачиваний с сервера\s*1/ }));
    const history = await screen.findByRole('button', { name: /История скачиваний с сервера\s*0/ });
    fireEvent.click(history);
    expect(history.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the expanded download history when returning from another tab', async () => {
    const fetch = vi.spyOn(inpxClient, 'fetchDownloadedBooks').mockResolvedValue({ count: 1, page: 1, pages: 1, items: [] });
    const view = renderSettings({ profile, loading: false });
    expect(screen.queryByRole('button', { name: /Закладки/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Статистика на сервере' }));
    const history = screen.getByRole('button', { name: /История скачиваний с сервера/ });
    fireEvent.click(history);
    view.rerender(settingsView({ profile, loading: false, isTabActive: false }));
    view.rerender(settingsView({ profile, loading: false, isTabActive: true }));
    expect(screen.getByRole('button', { name: /История скачиваний с сервера/ }).getAttribute('aria-expanded')).toBe('true');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('opens the downloaded-books history from the statistics block', async () => {
    vi.spyOn(inpxClient, 'fetchDownloadedBooks').mockResolvedValue({
      count: 1,
      page: 1,
      pages: 1,
      items: [{
        id: '1:21',
        title: 'Скачанная книга',
        authors: 'Иванов,Иван',
        format: 'fb2',
        series: '',
        downloadedAt: '2026-12-13 10:00:00',
      }],
    });
    renderSettings({ profile, loading: false });
    fireEvent.click(screen.getByRole('button', { name: 'Статистика на сервере' }));
    fireEvent.click(screen.getByRole('button', { name: /История скачиваний с сервера\s*1/ }));
    expect(await screen.findByText('Скачанная книга')).toBeTruthy();
  });

  it('shows the downloaded history date as the local calendar day of the UTC timestamp', async () => {
    vi.spyOn(inpxClient, 'fetchDownloadedBooks').mockResolvedValue({
      count: 1,
      page: 1,
      pages: 1,
      items: [{
        id: '1:22',
        title: 'Ночная загрузка',
        authors: 'Иванов,Иван',
        format: 'fb2',
        series: '',
        downloadedAt: '2026-12-13 23:30:00',
      }],
    });
    renderSettings({ profile, loading: false });
    fireEvent.click(screen.getByRole('button', { name: 'Статистика на сервере' }));
    fireEvent.click(screen.getByRole('button', { name: /История скачиваний с сервера\s*1/ }));
    const row = await screen.findByRole('button', { name: /Ночная загрузка/ });
    const expected = new Date('2026-12-13T23:30:00Z').toLocaleDateString(getLocale());
    expect(row.textContent).toContain(expected);
  });

  it('opens books, catalog pages and the read list from the year review', async () => {
    const year = new Date().getFullYear();
    const first = { id: '1:11', title: 'Первый роман', authors: 'Иванов,Иван' };
    const last = { id: '1:12', title: 'Последний роман', authors: 'Иванов,Иван' };
    const favorite = { id: '1:13', title: 'Лучший роман', authors: 'Иванов,Иван' };
    const review: YearReview = {
      year, allTime: false, total: 4, goal: 0, byMonth: Array(12).fill(0), busiestMonth: null,
      byYear: [], busiestYear: null, first, last, favorite, covers: [first, last, favorite],
      topAuthors: [{ name: 'иванов иван', displayName: 'Иванов Иван', count: 3 }],
      topGenres: [{ name: 'sf_space', displayName: 'Космос', count: 3 }],
      topSeries: [{ name: 'цикл', displayName: 'Цикл', count: 3 }],
      ratedCount: 1, averageRating: 5, years: [year, year - 1],
    };
    const fetchReview = vi.mocked(inpxClient.fetchYearReview).mockImplementation(async (_config, selected) =>
      selected === 'all'
        ? { ...review, year: 'all', allTime: true, byYear: [{ year: year - 1, count: 5 }], busiestYear: year - 1 }
        : { ...review, year: selected ?? year },
    );
    const actions = { onOpenBook: vi.fn(), onOpenAuthor: vi.fn(), onOpenGenre: vi.fn(), onOpenSeries: vi.fn(), onOpenLibrary: vi.fn() };
    renderSettings({ profile, loading: false, ...actions });

    const singles = await screen.findByRole('button', { name: /Отдельные произведения/ });
    expect(screen.queryByRole('button', { name: first.title })).toBeNull();
    fireEvent.click(singles);
    fireEvent.click(await screen.findByRole('button', { name: first.title }));
    fireEvent.click(screen.getByRole('button', { name: /Первая книга года.*Первый роман/ }));
    fireEvent.click(screen.getByRole('button', { name: /Последняя прочитанная.*Последний роман/ }));
    fireEvent.click(screen.getByRole('button', { name: /Ваша любимая.*Лучший роман/ }));
    expect(actions.onOpenBook.mock.calls).toEqual([[first], [first], [last], [favorite]]);

    fireEvent.click(screen.getByRole('button', { name: /^Иванов Иван/i }));
    fireEvent.click(screen.getByRole('button', { name: /Космос/ }));
    fireEvent.click(screen.getByRole('button', { name: /Цикл/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть прочитанное' }));
    expect(actions.onOpenAuthor).toHaveBeenCalledWith('иванов иван');
    expect(actions.onOpenGenre).toHaveBeenCalledWith('sf_space');
    expect(actions.onOpenSeries).toHaveBeenCalledWith('цикл');
    expect(actions.onOpenLibrary).toHaveBeenCalledWith('read');

    fireEvent.click(screen.getByRole('button', { name: 'Всё время' }));
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`Самый читающий год.*${year - 1}`) }));
    expect(fetchReview).toHaveBeenLastCalledWith(serverConfig, year - 1);
    expect(await screen.findByText(`Итоги ${year - 1} года`)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Всё время' }));
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${year - 1}:`) }));
    expect(await screen.findByText(`Итоги ${year - 1} года`)).toBeTruthy();

    fetchReview.mockResolvedValue({
      ...review, year: 'all', allTime: true, total: 0, covers: [], byYear: [], years: [],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Всё время' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Продолжить чтение' }));
    expect(actions.onOpenLibrary).toHaveBeenLastCalledWith('reading');
  });

  it('keeps a zero bookmark count visible', () => {
    renderSettings({
      profile: {
        ...profile,
        userStats: { ...profile.userStats, readerBookmarksCount: 0 },
      },
      loading: false,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Статистика на сервере' }));
    const bookmarks = screen.getByRole('button', { name: /Закладки/ });
    expect(bookmarks.textContent).toContain('0');
  });
});
