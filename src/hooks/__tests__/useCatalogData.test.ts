// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { ApiError } from '../../lib/inpxClient';

const facetMock = vi.fn();
const searchCatalogMock = vi.fn();

vi.mock('../../lib/inpxClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/inpxClient')>();
  return {
    ...actual,
    fetchFacetBooks: (...args: unknown[]) => facetMock(...args),
    searchCatalog: (...args: unknown[]) => searchCatalogMock(...args),
  };
});

import { useCatalogData, type UseCatalogDataOptions } from '../useCatalogData';

const serverConfig = {
  url: 'http://192.168.1.10:8080',
  username: 'user',
  password: 'pass',
  connectionStatus: 'connected' as const,
};

afterEach(() => {
  cleanup();
});

it('requests only page one when the series filter changes on page two', async () => {
  const options: UseCatalogDataOptions = {
    serverConfig, isServerConnected: true, subTab: 'books', debouncedSearch: '', searchInput: '',
    catalogSort: 'title', entitySort: 'name', selectedAuthor: null, selectedSeries: 'Series', selectedSubgenre: null,
  };
  facetMock.mockResolvedValue({ items: [], total: 60, pageSize: 24 });
  const { result, rerender } = renderHook(useCatalogData, { initialProps: options });
  await act(async () => { result.current.setFacetPage(2); });
  expect(facetMock.mock.calls.at(-1)?.[3]).toBe(2);
  facetMock.mockClear();
  await act(async () => { rerender({ ...options, minRating: 4 }); });
  expect(facetMock.mock.calls.map(args => args[3])).toEqual([1]);
});

describe('useCatalogData auth errors', () => {
  beforeEach(() => {
    searchCatalogMock.mockReset();
  });

  it('calls onAuthExpired when catalog fetch returns 401', async () => {
    const onAuthExpired = vi.fn();
    searchCatalogMock.mockRejectedValue(new ApiError('Сессия устройства устарела', 401));

    const { result } = renderHook(() =>
      useCatalogData({
        serverConfig,
        isServerConnected: true,
        subTab: 'books',
        debouncedSearch: '',
        searchInput: '',
        catalogSort: 'title',
        entitySort: 'name',
        selectedAuthor: null,
        selectedSeries: null,
        selectedSubgenre: null,
        onAuthExpired,
      }),
    );

    await waitFor(() => {
      expect(searchCatalogMock).toHaveBeenCalledWith(serverConfig, expect.objectContaining({ q: '', field: 'books', page: 1, pageSize: 24 }));
      expect(onAuthExpired).toHaveBeenCalled();
      expect(result.current.error).toMatch(/устарела/i);
    });
  });
});

describe('useCatalogData pause resume', () => {
  it('does not issue two identical list fetches when leaving the paused landing and starting a search', async () => {
    const options: UseCatalogDataOptions = {
      serverConfig,
      isServerConnected: true,
      subTab: 'books',
      debouncedSearch: '',
      searchInput: '',
      catalogSort: 'title',
      entitySort: 'name',
      selectedAuthor: null,
      selectedSeries: null,
      selectedSubgenre: null,
    };
    searchCatalogMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 24 } as never);
    const { rerender } = renderHook(
      (props: UseCatalogDataOptions) => useCatalogData(props),
      { initialProps: { ...options, pauseListFetch: true } },
    );
    await act(async () => { await Promise.resolve(); });
    searchCatalogMock.mockClear();
    expect(searchCatalogMock).not.toHaveBeenCalled();

    rerender({
      ...options,
      pauseListFetch: false,
      debouncedSearch: 'abc',
      searchInput: 'abc',
    });
    await waitFor(() => expect(searchCatalogMock).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(searchCatalogMock).toHaveBeenCalledTimes(1);
  });

  it('still runs the skipped list fetch once when returning from a pause', async () => {
    const options: UseCatalogDataOptions = {
      serverConfig,
      isServerConnected: true,
      subTab: 'books',
      debouncedSearch: '',
      searchInput: '',
      catalogSort: 'title',
      entitySort: 'name',
      selectedAuthor: null,
      selectedSeries: null,
      selectedSubgenre: null,
    };
    searchCatalogMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 24 } as never);
    const { rerender } = renderHook(
      (props: UseCatalogDataOptions) => useCatalogData(props),
      { initialProps: { ...options, pauseListFetch: true } },
    );
    await act(async () => { await Promise.resolve(); });
    searchCatalogMock.mockClear();

    rerender({ ...options, pauseListFetch: false });
    await waitFor(() => expect(searchCatalogMock).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(searchCatalogMock).toHaveBeenCalledTimes(1);
  });
});

it('drops the previous total while a different query is loading', async () => {
  const options: UseCatalogDataOptions = {
    serverConfig, isServerConnected: true, subTab: 'books', debouncedSearch: 'one', searchInput: 'one',
    catalogSort: 'title', entitySort: 'name', selectedAuthor: null, selectedSeries: null, selectedSubgenre: null,
  };
  searchCatalogMock.mockResolvedValueOnce({ items: [], total: 25, pageSize: 24 });
  const { result, rerender } = renderHook(useCatalogData, { initialProps: options });
  await waitFor(() => expect(result.current.listTotal).toBe(25));
  searchCatalogMock.mockReturnValueOnce(new Promise(() => {}));
  rerender({ ...options, debouncedSearch: 'two', searchInput: 'two' });
  expect(result.current.listTotal).toBe(0);
});
