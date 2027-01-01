import React from 'react';
import { theme } from '../lib/appTheme';
import { Book, ServerConfig } from '../types';
import {
  CatalogBookSort,
  CatalogEntitySort,
  fetchGenres,
  fetchSearchGenres,
  fetchAllFacetBooks,
  fetchSeriesProgress,
  fetchSeriesInfo,
  fetchBookDetails,
  toggleSeriesWantApi,
  toggleSeriesReadApi,
  addSeriesToShelfApi,
  createServerShelf,
  type UiShelf,
  fetchBookMeta,
  type SeriesReadingProgress,
  type SeriesInfo,
  mapServerBook,
  displayCoverUrl,
  bookContentUrl,
  displayAuthorName,
  isAuthError,
  isUnreachableServerError,
  createSmartShelf,
  type SmartShelfQuery,
  fetchCollections,
  fetchReaderNotesSearch,
  type ServerReaderNoteItem,
} from '../lib/inpxClient';
import CollectionsPanel from './CollectionsPanel';
import { useBackHandler } from '../hooks/useBackHandler';
import { useHorizontalTabSwipe } from '../hooks/useHorizontalTabSwipe';
import { AlertCircle } from 'lucide-react';
import { BookListSkeleton } from '../ui/Skeleton';
import EmptyState from '../ui/EmptyState';
import { useCatalogSearch } from '../hooks/useCatalogSearch';
import { useSearchHistory } from '../hooks/useSearchHistory';
import { useBarHeight } from '../ui/useBarHeight';
import { useCatalogData } from '../hooks/useCatalogData';
import { useCatalogBookPool } from '../hooks/useCatalogBookPool';
import CatalogSearchHeader, { CatalogToolSlot } from './catalog/CatalogSearchHeader';
import CatalogBrowseLanding from './catalog/CatalogBrowseLanding';
import CatalogEntityLists from './catalog/CatalogEntityLists';
import CatalogDrilldownPanel from './catalog/CatalogDrilldownPanel';
import CatalogBooksView from './catalog/CatalogBooksView';
import CatalogSearchHintsBanner from './catalog/CatalogSearchHints';
import { pushRecentBrowse } from '../lib/recentBrowseHistory';
import {
  CATALOG_BROWSE_ROOT,
  CATALOG_BROWSE_TABS,
  CATALOG_SEARCH_TABS,
  type CatalogSubTab as SubTab,
  type DemoBookSort,
  type CatalogFormatFilter,
  type CatalogHasSeriesFilter,
} from './catalog/catalogTypes';
import { textStyles } from '../ui/tokens';
import { useSnackbar } from '../ui/Snackbar';
import { useOpenShellSearch } from '../ui/pageTitle';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import type { StorageDirectory } from '../lib/storageDirectory';
import type { CatalogFilterDraft, CatalogGenreOption } from './catalog/CatalogFilterSheet';
import { t, tn, formatNumber, intlLocale } from '../i18n';

/** INPX code (`popadancy`) → label from browse groups / `/api/browse/genres`. */
function genrePageLabel(
  selected: { parent: string; name: string },
  groups: Array<{ name: string; subgenres: Record<string, { name: string }> }>,
  options: CatalogGenreOption[],
): string {
  const fromTree = groups.find((g) => g.name === selected.parent)?.subgenres?.[selected.name]?.name?.trim();
  if (fromTree) return fromTree;
  const fromOpts = options.find((g) => g.name === selected.name)?.displayName?.trim();
  if (fromOpts) return fromOpts;
  return selected.name;
}

interface CatalogTabProps {
  serverConfig: ServerConfig;
  /** Server read marks changed outside the usual toggles (series «до тома N») — reload read ids. */
  onReadMarksChanged?: () => void;
  onEnqueueDownload: (book: Book) => void | Promise<void>;
  localBooks: Book[];
  downloadedBookIds: string[];
  downloadingId?: string | null;
  queuedBookIds?: Set<string>;
  onOpenBook: (book: Book) => void;
  favoriteAuthors: string[];
  onToggleFavoriteAuthor: (authorName: string) => void;
  /** «Не рекомендовать» authors; null hides the button (offline / older server). */
  notRecommendedAuthors?: string[] | null;
  onSetAuthorNotRecommended?: (authorName: string, on: boolean) => void | Promise<void>;
  favoriteSeries: string[];
  onToggleFavoriteSeries: (seriesName: string) => void;
  bookmarkIds?: Set<string>;
  readIds?: Set<string>;
  readingProgressByBookId?: Record<string, number>;
  onToggleBookBookmark?: (bookId: string) => void;
  onToggleRead?: (bookId: string) => void;
  isAppDark: boolean;
  storageDirectory?: StorageDirectory | null;

  subTab?: SubTab;
  onSubTabChange?: (subTab: SubTab) => void;
  selectedAuthor?: string | null;
  onSelectedAuthorChange?: (author: string | null) => void;
  selectedSeries?: string | null;
  onSelectedSeriesChange?: (series: string | null) => void;
  selectedSubgenre?: { parent: string; name: string } | null;
  onSelectedSubgenreChange?: (subgenre: { parent: string; name: string } | null) => void;
  isTabActive?: boolean;
  /** Still selected while the reader covers the catalog. */
  isTabSelected?: boolean;
  returnToPreviousTab?: string | null;
  onReturnToPreviousTab?: () => void;
  /** Clear cross-tab return target (search / filter clear / leaving deep-link). */
  onClearReturnTo?: () => void;
  /** External deep-link epoch — reset local search when bumped. */
  catalogNavEpoch?: number;
  /** Apply this query as catalog search (home bar). Survives first mount after a nav epoch bump. */
  pendingSearchQuery?: string | null;
  onConsumePendingSearch?: () => void;
  onBookLongPress?: (book: Book) => void;
  /** Catalog tap / suggest book → storefront card (App BookDetailsSheet). */
  onOpenDetails?: (book: Book) => void;
  onCloseDetails?: () => void;
  onAuthExpired?: () => void;
  onConnectionLost?: () => void;
  /** «На главной» for a collection (App: API + Home reload); → new state, null on error. Omitted offline. */
  onSetCollectionOnHome?: (slug: string, on: boolean) => Promise<boolean | null>;
  /** Drag in «Подборки» → `homeLayout.collectionOrder`. Omitted offline. */
  onReorderCollections?: (slugs: string[]) => void;
  /** Server shelves for the series «На полку» action; omitted offline. */
  shelves?: UiShelf[];
  /** A series was added to a (possibly new) shelf — reload the shelf list. */
  onShelvesChanged?: () => void;
}

export default function CatalogTab({
  serverConfig,
  onReadMarksChanged,
  shelves,
  onShelvesChanged,
  onEnqueueDownload,
  localBooks,
  downloadedBookIds,
  downloadingId = null,
  queuedBookIds,
  onOpenBook,
  favoriteAuthors,
  onToggleFavoriteAuthor,
  notRecommendedAuthors = null,
  onSetAuthorNotRecommended,
  favoriteSeries,
  onToggleFavoriteSeries,
  bookmarkIds,
  readIds,
  readingProgressByBookId,
  onToggleBookBookmark,
  onToggleRead,
  isAppDark,
  storageDirectory,

  subTab: propSubTab,
  onSubTabChange,
  selectedAuthor: propSelectedAuthor,
  onSelectedAuthorChange,
  selectedSeries: propSelectedSeries,
  onSelectedSeriesChange,
  selectedSubgenre: propSelectedSubgenre,
  onSelectedSubgenreChange,
  isTabActive = true,
  isTabSelected = isTabActive,
  returnToPreviousTab = null,
  onReturnToPreviousTab,
  onClearReturnTo,
  catalogNavEpoch = 0,
  pendingSearchQuery = null,
  onConsumePendingSearch,
  onBookLongPress,
  onOpenDetails,
  onCloseDetails,
  onAuthExpired,
  onConnectionLost,
  onSetCollectionOnHome,
  onReorderCollections,
}: CatalogTabProps) {
  /**
   * Catalog surfaces (keep this machine explicit — don't collapse into extra flags):
   * 1. landing — no query, no author/series/genre: search + Авторы/Серии/Жанры + Недавние.
   *    Keep the landing free of book results and catalog requests.
   * 2. browse  — authors|series|genres section list. Search stays. Back → landing.
   * 3. search  — committed query; chips Книги|Авторы|Серии. Clear → landing.
   * 4. entity  — author/series/genre page. Sticky Back+title; Android back peels the stack,
   *    then search or landing, or returnToPreviousTab (Главная / Мои книги).
   */
  const [localSubTab, setLocalSubTab] = React.useState<SubTab>(CATALOG_BROWSE_ROOT);
  const subTab = propSubTab !== undefined ? propSubTab : localSubTab;
  const setSubTab = onSubTabChange || setLocalSubTab;
  const [setToolSlot, catalogToolH, toolSlot] = useBarHeight();
  const openShellSearch = useOpenShellSearch();

  const isServerConnectedEarly =
    Boolean(serverConfig.url) && serverConfig.connectionStatus === 'connected';

  const {
    searchInput,
    setSearchInput,
    liveQuery,
    submitSearch,
    clearSearch,
    isSearchActive,
  } = useCatalogSearch(serverConfig, isServerConnectedEarly, subTab);
  const { history: searchHistory, addQuery: addSearchQuery, removeQuery: removeSearchQuery, clearHistory: clearSearchHistory } = useSearchHistory();

  const incomingSearch = pendingSearchQuery?.trim() ?? '';

  /** idle → results (books + field chips; no search hub) */
  const [searchPhase, setSearchPhase] = React.useState<'idle' | 'results'>('idle');
  const [searchNotes, setSearchNotes] = React.useState<{ items: ServerReaderNoteItem[]; total: number }>({ items: [], total: 0 });
  const [searchNotesOpen, setSearchNotesOpen] = React.useState(false);

  const searchMode = (searchPhase === 'results' && isSearchActive) || incomingSearch.length > 0;

  // Live list filter: browse filters current section; in search mode keeps results in sync while typing.
  const listQuery = searchMode
    ? (liveQuery || incomingSearch)
    : subTab === 'authors' || subTab === 'series' || subTab === 'genres'
      ? liveQuery
      : '';

  // Clearing the box in search mode returns to catalog landing immediately —
  // don't wait for liveQuery debounce (avoids a spurious empty-query catalog fetch).
  React.useEffect(() => {
    if (searchPhase !== 'results') return;
    if (searchInput.trim()) return;
    clearSearch();
    setSearchPhase('idle');
    setSubTab(CATALOG_BROWSE_ROOT);
    setMinRating(0);
    setFormatFilter('all');
    setGenreFilters([]);
    setYearFilter(0);
    setHasSeriesFilter('any');
    onClearReturnTo?.();
  }, [searchInput, searchPhase, clearSearch, setSubTab, onClearReturnTo]);

  const [seriesDownloadBusy, setSeriesDownloadBusy] = React.useState(false);
  const catalogScrollRef = React.useRef<HTMLDivElement>(null);
  const snackbar = useSnackbar();

  // Filtering & Sorting states (серверные сортировки — как /lite/catalog)
  const [catalogSort, setCatalogSort] = React.useState<CatalogBookSort>('title');
  const [entitySort, setEntitySort] = React.useState<CatalogEntitySort>('name');
  const [sortBy, setSortBy] = React.useState<'rating' | 'downloads' | 'title' | 'year' | 'size'>('rating');
  const [minRating, setMinRating] = React.useState<number>(0);
  const [formatFilter, setFormatFilter] = React.useState<'all' | 'fb2' | 'epub' | 'txt'>('all');
  const [genreFilters, setGenreFilters] = React.useState<string[]>([]);
  const [yearFilter, setYearFilter] = React.useState(0);
  const [hasSeriesFilter, setHasSeriesFilter] = React.useState<CatalogHasSeriesFilter>('any');
  const [genreOptions, setGenreOptions] = React.useState<CatalogGenreOption[]>([]);
  // Author / Series / Genre selections for drilldown views
  const [localSelectedAuthor, setLocalSelectedAuthor] = React.useState<string | null>(null);
  const selectedAuthor = propSelectedAuthor !== undefined ? propSelectedAuthor : localSelectedAuthor;
  const setSelectedAuthor = onSelectedAuthorChange || setLocalSelectedAuthor;

  const [localSelectedSeries, setLocalSelectedSeries] = React.useState<string | null>(null);
  const selectedSeries = propSelectedSeries !== undefined ? propSelectedSeries : localSelectedSeries;
  const setSelectedSeries = onSelectedSeriesChange || setLocalSelectedSeries;

  const [localSelectedSubgenre, setLocalSelectedSubgenre] = React.useState<{ parent: string; name: string } | null>(null);
  const selectedSubgenre = propSelectedSubgenre !== undefined ? propSelectedSubgenre : localSelectedSubgenre;
  const setSelectedSubgenre = onSelectedSubgenreChange || setLocalSelectedSubgenre;

  // Sorting for aggregation lists (демо / локальный режим)
  const [authorSortBy, setAuthorSortBy] = React.useState<'rating' | 'count' | 'name'>('count');
  const [seriesSortBy, setSeriesSortBy] = React.useState<'rating' | 'count' | 'name'>('count');

  const [expandedGenres, setExpandedGenres] = React.useState<Record<string, boolean>>({
    'Художественная литература': true,
    'Развлекательное': true
  });

  const isServerConnected = isServerConnectedEarly;

  React.useEffect(() => {
    if (!isServerConnected || !isTabActive) {
      if (!isServerConnected) setGenreOptions([]);
      return;
    }
    let cancelled = false;
    void fetchGenres(serverConfig)
      .then((data) => {
        if (cancelled) return;
        const flat =
          data.items.length > 0
            ? data.items
            : data.groups.flatMap((g) => g.items);
        setGenreOptions(
          flat
            .map((g) => ({ name: g.name, displayName: g.displayName }))
            .sort((a, b) =>
              (a.displayName || a.name || '').localeCompare(b.displayName || b.name || '', intlLocale(), {
                sensitivity: 'base',
              }),
            ),
        );
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (isAuthError(e)) onAuthExpired?.();
        else if (isUnreachableServerError(e)) onConnectionLost?.();
        // Keep previous options on transient errors — clearing looks like "no genres".
      });
    return () => {
      cancelled = true;
    };
  }, [isServerConnected, isTabActive, serverConfig.url, serverConfig.deviceToken, serverConfig.username, serverConfig.password]);

  const validYearFilter = yearFilter >= 1800 && yearFilter <= 2100 ? yearFilter : 0;
  const hasBookFilters =
    minRating > 0 ||
    formatFilter !== 'all' ||
    Boolean(genreFilters.length) ||
    validYearFilter > 0 ||
    hasSeriesFilter !== 'any';
  const catalogDrillDown = Boolean(selectedAuthor || selectedSeries || selectedSubgenre);

  React.useEffect(() => {
    const q = listQuery.trim();
    if (!isServerConnected || !searchMode || catalogDrillDown || q.length < 2) {
      setSearchNotes({ items: [], total: 0 });
      setSearchNotesOpen(false);
      return;
    }
    let cancelled = false;
    setSearchNotes({ items: [], total: 0 });
    void fetchReaderNotesSearch(serverConfig, q, 1, 5)
      .then((res) => { if (!cancelled) setSearchNotes(res); })
      .catch(error => { if (!cancelled && isAuthError(error)) onAuthExpired?.(); });
    return () => { cancelled = true; };
  }, [isServerConnected, searchMode, catalogDrillDown, listQuery, serverConfig, onAuthExpired]);
  const isLandingSurface =
    !searchMode &&
    !catalogDrillDown &&
    !hasBookFilters &&
    subTab === CATALOG_BROWSE_ROOT;

  const handleCatalogReconnectReset = React.useCallback(() => {
    setSelectedAuthor(null);
    setSelectedSeries(null);
    setSelectedSubgenre(null);
    clearSearch();
    setSearchPhase('idle');
  }, [clearSearch, setSelectedAuthor, setSelectedSeries, setSelectedSubgenre]);

  /** Catalog books search (with or without text): its filters can become a smart shelf, as on the web. */
  const canSaveSmartShelf = isServerConnected && subTab === 'books';
  const handleSaveSmartShelf = React.useCallback(
    async (draft: CatalogFilterDraft, name: string): Promise<boolean> => {
      const q = listQuery.trim();
      const query: SmartShelfQuery = {
        q: q || undefined,
        genre: draft.genreFilters.length ? draft.genreFilters : undefined,
        format: draft.formatFilter !== 'all' ? draft.formatFilter : undefined,
        year: draft.yearFilter >= 1800 && draft.yearFilter <= 2100 ? draft.yearFilter : undefined,
        minRate: draft.minRating >= 1 ? Math.floor(draft.minRating) : undefined,
        hasSeries: draft.hasSeriesFilter === 'yes' ? 1 : draft.hasSeriesFilter === 'no' ? 0 : undefined,
        sort: catalogSort,
      };
      try {
        await createSmartShelf(serverConfig, name, query);
        snackbar.show(t('catalogTab.smartShelfSaved', { name }));
        onShelvesChanged?.();
        return true;
      } catch (err) {
        snackbar.show(err instanceof Error ? err.message : t('catalogTab.couldNotSaveTheSmart'), undefined, 'error');
        return false;
      }
    },
    [listQuery, catalogSort, serverConfig, snackbar, onShelvesChanged],
  );

  const catalog = useCatalogData({
    serverConfig,
    isServerConnected,
    subTab,
    debouncedSearch: listQuery,
    searchInput,
    catalogSort,
    entitySort,
    selectedAuthor,
    selectedSeries,
    selectedSubgenre,
    minRating,
    formatFilter,
    genreFilter: genreFilters,
    yearFilter,
    hasSeriesFilter,
    // Hidden tab stays mounted — do not hit browse/catalog APIs until visible.
    pauseListFetch: !isTabActive || isLandingSurface,
    onReconnectReset: handleCatalogReconnectReset,
    onAuthExpired,
    onConnectionLost,
  });

  const {
    booksLoading,
    booksLoadingMore,
    browseLoading,
    booksList,
    searchHints,
    listPage,
    listTotal,
    listPageSize,
    facetPage,
    setFacetPage,
    facetTotal,
    facetPageSize,
    error,
    serverAuthors,
    serverSeries,
    serverGenreGroups,
    facetBooks,
    authorGrouped,
    authorOutsideSeries,
    setAuthorOutsideSeries,
    facetLoading,
    isRefreshing,
    hasMoreBooks,
    loadMoreBooks,
    refreshCatalog,
    handleListPageChange: changeListPage,
  } = catalog;

  const scrollCatalogToTop = (behavior: ScrollBehavior = 'smooth') => {
    catalogScrollRef.current?.scrollTo({ top: 0, behavior });
  };

  const handleListPageChange = React.useCallback((p: number) => {
    changeListPage(p);
    scrollCatalogToTop();
  }, [changeListPage]);

  const scrollStorageKey = [
    'inpx_catalog_scroll',
    subTab,
    selectedAuthor || '',
    selectedSeries || '',
    selectedSubgenre?.name || '',
    authorOutsideSeries ? 'out' : '',
  ].join('|');

  React.useEffect(() => {
    const el = catalogScrollRef.current;
    if (!el || !isTabActive) return;
    // sessionStorage is synchronous: writing it on every scroll event made scrolling stutter.
    let timer = 0;
    let pending = false;
    const flush = () => {
      timer = 0;
      if (!pending) return;
      pending = false;
      sessionStorage.setItem(scrollStorageKey, String(el.scrollTop));
    };
    const onScroll = () => {
      pending = true;
      if (!timer) timer = window.setTimeout(flush, 250);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (timer) window.clearTimeout(timer);
      flush();
    };
  }, [scrollStorageKey, isTabActive]);

  React.useEffect(() => {
    if (!isTabActive) return;
    const saved = sessionStorage.getItem(scrollStorageKey);
    // Always reset when key has no saved position — otherwise previous list scroll sticks.
    requestAnimationFrame(() => {
      catalogScrollRef.current?.scrollTo({ top: saved ? Number(saved) : 0 });
    });
  }, [isTabActive, scrollStorageKey]);

  const catalogNavEpochRef = React.useRef(catalogNavEpoch);
  React.useLayoutEffect(() => {
    const pending = pendingSearchQuery?.trim() ?? '';
    const epochChanged = catalogNavEpoch !== catalogNavEpochRef.current;
    if (!epochChanged && !pending) return;
    catalogNavEpochRef.current = catalogNavEpoch;

    setMinRating(0);
    setFormatFilter('all');
    setGenreFilters([]);
    setYearFilter(0);
    setHasSeriesFilter('any');
    onCloseDetails?.();
    setAuthorOutsideSeries(false);

    if (pending) {
      submitSearch(pending);
      setSubTab('books');
      setSearchPhase('results');
      onConsumePendingSearch?.();
      return;
    }

    // External deep-link / catalog root entry — drop leftover search UI.
    clearSearch();
    setSearchPhase('idle');
    // Match openAuthorPage / openSeriesPage sort defaults for deep-links.
    if (selectedSeries) setCatalogSort('series');
    else if (selectedAuthor) setCatalogSort('title');
    else if (selectedSubgenre) setCatalogSort('rating');
  }, [
    catalogNavEpoch,
    pendingSearchQuery,
    submitSearch,
    setSubTab,
    onConsumePendingSearch,
    clearSearch,
    setAuthorOutsideSeries,
    selectedAuthor,
    selectedSeries,
    selectedSubgenre,
  ]);

  /** Genre to restore when Back from series/author opened from a genre book card. */
  const entityReturnGenreRef = React.useRef<{ parent: string; name: string } | null>(null);
  /** catalogSort before entering series/author — restore on step-back. */
  const drillSortReturnRef = React.useRef<CatalogBookSort | null>(null);

  const restoreDrillSort = React.useCallback((fallback: CatalogBookSort) => {
    const prev = drillSortReturnRef.current;
    drillSortReturnRef.current = null;
    setCatalogSort(prev || fallback);
  }, []);

  const handleDrillDownBack = React.useCallback(() => {
    // Outside-series is only meaningful on the author hub (no series open).
    if (authorOutsideSeries && !selectedSeries) {
      setAuthorOutsideSeries(false);
      setCatalogSort('title');
      return;
    }
    // Серия внутри страницы автора — один шаг вверх по drill-down.
    if (selectedSeries && selectedAuthor) {
      setSelectedSeries(null);
      setAuthorOutsideSeries(false);
      // Страница автора знает только «Название» / «Количество».
      const prev = drillSortReturnRef.current;
      drillSortReturnRef.current = null;
      setCatalogSort(prev === 'count' ? 'count' : 'title');
      return;
    }
    // Пришли из избранного/другой вкладки — не оставлять на списке «Авторы»/«Серии».
    if (returnToPreviousTab && (selectedSeries || selectedAuthor || selectedSubgenre)) {
      entityReturnGenreRef.current = null;
      drillSortReturnRef.current = null;
      onReturnToPreviousTab?.();
      return;
    }
    if (selectedSeries) {
      setSelectedSeries(null);
      setAuthorOutsideSeries(false);
      const returnGenre = entityReturnGenreRef.current;
      entityReturnGenreRef.current = null;
      if (returnGenre) {
        setSelectedSubgenre(returnGenre);
        restoreDrillSort('rating');
      } else {
        restoreDrillSort('title');
      }
      return;
    }
    if (selectedAuthor) {
      setSelectedAuthor(null);
      setAuthorOutsideSeries(false);
      const returnGenre = entityReturnGenreRef.current;
      entityReturnGenreRef.current = null;
      if (returnGenre) {
        setSelectedSubgenre(returnGenre);
        restoreDrillSort('rating');
      } else {
        restoreDrillSort('rating');
      }
      return;
    }
    if (selectedSubgenre) {
      setSelectedSubgenre(null);
    }
  }, [
    authorOutsideSeries,
    selectedSeries,
    selectedAuthor,
    selectedSubgenre,
    returnToPreviousTab,
    onReturnToPreviousTab,
    setSelectedAuthor,
    setSelectedSeries,
    setSelectedSubgenre,
    setAuthorOutsideSeries,
    restoreDrillSort,
  ]);

  useBackHandler(() => {
    if (!isTabActive) return false;
    if (selectedAuthor || selectedSeries || selectedSubgenre || authorOutsideSeries) {
      handleDrillDownBack();
      return true;
    }
    if (searchPhase === 'results' && isSearchActive) {
      if (returnToPreviousTab) {
        onReturnToPreviousTab?.();
        return true;
      }
      clearSearch();
      setSearchPhase('idle');
      setSubTab(CATALOG_BROWSE_ROOT);
      setMinRating(0);
      setFormatFilter('all');
      setGenreFilters([]);
      setYearFilter(0);
      setHasSeriesFilter('any');
      onClearReturnTo?.();
      return true;
    }
    if (subTab !== CATALOG_BROWSE_ROOT) {
      setSubTab(CATALOG_BROWSE_ROOT);
      return true;
    }
    return false;
  }, isTabActive);

  const searchPlaceholder = isServerConnected
    ? t('common.bookAuthorOrSeries')
    : t('catalogTab.searchByTitleAuthorSeries');

  const handleDownloadSeries = async (seriesName: string, author?: string | null) => {
    if (!isServerConnected) {
      snackbar.show(t('common.connectToTheServerIn'), undefined, 'error');
      return;
    }
    if (!seriesName || seriesDownloadBusy) return;
    setSeriesDownloadBusy(true);
    try {
      const items = await fetchAllFacetBooks(serverConfig, 'series', seriesName, {
        author: author || undefined,
        sort: 'series',
      });
      const books = items.map(
        (item) => mapServerBook(item, serverConfig, { preferredSeries: seriesName }) as Book,
      );
      const queued = queuedBookIds || new Set<string>();
      const pending = books.filter(
        (book) => !downloadedBookIds.includes(book.id) && !queued.has(book.id),
      );
      if (!pending.length) {
        snackbar.show(t('catalogTab.allBooksOfTheSeries'));
        return;
      }
      let added = 0;
      for (const book of pending) {
        try {
          await onEnqueueDownload(book);
          added += 1;
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : t('catalogTab.couldNotAddToThe');
          snackbar.show(message, undefined, 'error');
          break;
        }
      }
      if (added > 0) {
        snackbar.show(tn('catalogTab.queuedBooks', added));
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('catalogTab.couldNotGetTheSeries');
      snackbar.show(message, undefined, 'error');
    } finally {
      setSeriesDownloadBusy(false);
    }
  };

  const applyCatalogFilters = React.useCallback((next: CatalogFilterDraft) => {
    setMinRating(next.minRating);
    setFormatFilter(next.formatFilter);
    setGenreFilters(Array.isArray(next.genreFilters) ? next.genreFilters : []);
    setYearFilter(next.yearFilter);
    setHasSeriesFilter(next.hasSeriesFilter);
    setSortBy(next.sortBy);
  }, []);

  const resolveFilterGenreOptions = React.useCallback(async (): Promise<CatalogGenreOption[]> => {
    if (!isServerConnected) return genreOptions;

    const year =
      yearFilter >= 1800 && yearFilter <= 2100 ? yearFilter : undefined;
    const hasScope =
      Boolean(listQuery.trim()) ||
      formatFilter !== 'all' ||
      Boolean(year) ||
      minRating >= 1 ||
      hasSeriesFilter !== 'any';

    if (!hasScope) return genreOptions;

    try {
      const data = await fetchSearchGenres(serverConfig, {
        q: listQuery.trim() || undefined,
        format: formatFilter !== 'all' ? formatFilter : undefined,
        year,
        minRate: minRating >= 1 ? minRating : undefined,
        hasSeries:
          hasSeriesFilter === 'yes' ? 1 : hasSeriesFilter === 'no' ? 0 : undefined,
      });
      let items: CatalogGenreOption[] = (data.items || []).map((g) => ({
        name: g.name,
        displayName: g.displayName,
        bookCount: g.bookCount,
      }));
      for (const code of genreFilters) {
        if (!items.some((g) => g.name === code)) {
          const fromAll = genreOptions.find((g) => g.name === code);
          items = [
            {
              name: code,
              displayName: fromAll?.displayName || code,
            },
            ...items,
          ];
        }
      }
      return items.length ? items : genreOptions;
    } catch {
      return genreOptions;
    }
  }, [
    isServerConnected,
    genreOptions,
    listQuery,
    formatFilter,
    yearFilter,
    minRating,
    hasSeriesFilter,
    genreFilters,
    serverConfig,
  ]);

  const clearBookFilters = React.useCallback(() => {
    setMinRating(0);
    setFormatFilter('all');
    setGenreFilters([]);
    setYearFilter(0);
    setHasSeriesFilter('any');
  }, []);

  const clearAllFilters = React.useCallback(() => {
    clearBookFilters();
    // «Вне серий» empty CTA — step back to author hub, don't wipe the author.
    if (authorOutsideSeries && selectedAuthor && !selectedSeries) {
      setAuthorOutsideSeries(false);
      return;
    }
    // On a genre page keep the genre; only reset book filters.
    if (selectedSubgenre && !selectedAuthor && !selectedSeries) return;
    setSelectedAuthor(null);
    setSelectedSeries(null);
    setSelectedSubgenre(null);
    entityReturnGenreRef.current = null;
    drillSortReturnRef.current = null;
    setAuthorOutsideSeries(false);
    onClearReturnTo?.();
  }, [
    clearBookFilters,
    authorOutsideSeries,
    selectedSubgenre,
    selectedAuthor,
    selectedSeries,
    setSelectedAuthor,
    setSelectedSeries,
    setSelectedSubgenre,
    setAuthorOutsideSeries,
    onClearReturnTo,
  ]);

  const handleBookClick = (book: Book) => {
    onOpenDetails?.(book);
  };

  /* «Прочитано N из M» on the series page (signed-in users; null on older servers / offline).
     Refetched when read marks change so the counter follows «Прочитано» toggles. */
  const [seriesProgress, setSeriesProgress] = React.useState<SeriesReadingProgress | null>(null);
  const readCount = readIds?.size ?? 0;
  React.useEffect(() => {
    setSeriesProgress(null);
    if (!selectedSeries || !isServerConnected) return;
    let cancelled = false;
    fetchSeriesProgress(serverConfig, selectedSeries)
      .then((p) => { if (!cancelled) setSeriesProgress(p); })
      .catch(() => { /* optional block: hide on any error */ });
    return () => { cancelled = true; };
  }, [selectedSeries, isServerConnected, serverConfig, readCount]);

  /* Authors / genres / languages / years of the open series (null on older servers / offline).
     Not keyed on read marks: the facts do not change when a volume is marked read. */
  const [seriesInfo, setSeriesInfo] = React.useState<SeriesInfo | null>(null);
  React.useEffect(() => {
    setSeriesInfo(null);
    if (!selectedSeries || !isServerConnected) return;
    let cancelled = false;
    fetchSeriesInfo(serverConfig, selectedSeries)
      .then((info) => { if (!cancelled) setSeriesInfo(info); })
      .catch(() => { /* optional block: hide on any error */ });
    return () => { cancelled = true; };
  }, [selectedSeries, isServerConnected, serverConfig]);

  /* Prefer the series description to the annotation of its first volume. */
  const [seriesAnnotation, setSeriesAnnotation] = React.useState<{ text: string; html: boolean } | null>(null);
  React.useEffect(() => {
    if (seriesInfo?.description) {
      setSeriesAnnotation({ text: seriesInfo.description, html: false });
      return;
    }
    setSeriesAnnotation(null);
    const firstBookId = seriesInfo?.firstBookId;
    if (!firstBookId || !isServerConnected) return;
    let cancelled = false;
    fetchBookDetails(serverConfig, firstBookId)
      .then((d) => {
        const text = String(d?.annotation || '').trim();
        if (!cancelled && text) setSeriesAnnotation({ text, html: Boolean(d.annotationIsHtml) });
      })
      .catch(() => { /* optional */ });
    return () => { cancelled = true; };
  }, [seriesInfo, isServerConnected, serverConfig]);

  /* Series action row: хочу → прочитано → избранное → полка (same order as the book sheet and the web). */
  const [seriesActionBusy, setSeriesActionBusy] = React.useState(false);
  const runSeriesAction = async (action: (series: string) => Promise<void>) => {
    if (!selectedSeries || seriesActionBusy) return;
    setSeriesActionBusy(true);
    try {
      await action(selectedSeries);
    } catch (e) {
      if (isAuthError(e)) onAuthExpired?.();
      else snackbar.show(t('catalogTab.couldNotUpdateTheSeries'), undefined, 'error');
    } finally {
      setSeriesActionBusy(false);
    }
  };

  const toggleSeriesWant = () => runSeriesAction(async (series) => {
    const res = await toggleSeriesWantApi(serverConfig, series);
    setSeriesProgress((p) => (p ? { ...p, want: res.want } : p));
    snackbar.show(res.want
      ? tn('catalogTab.wantAdded', res.added)
      : res.removed > 0 ? t('catalogTab.theSeriesWasRemovedFrom') : t('catalogTab.noUnreadBooksInThe'));
    onReadMarksChanged?.();
  });

  const toggleSeriesRead = () => runSeriesAction(async (series) => {
    const res = await toggleSeriesReadApi(serverConfig, series);
    snackbar.show(res.read
      ? (res.added > 0 ? t('catalogTab.markedAsRead', { added: res.added }) : t('catalogTab.theSeriesIsAlreadyRead'))
      : t('catalogTab.readMarkRemoved', { removed: res.removed }));
    // readIds refresh re-fetches the progress (it keys on the read count).
    onReadMarksChanged?.();
    const p = await fetchSeriesProgress(serverConfig, series).catch(() => null);
    if (p) setSeriesProgress(p);
  });

  const addSeriesToShelf = (shelfId: number | string) => runSeriesAction(async (series) => {
    const added = await addSeriesToShelfApi(serverConfig, Number(shelfId), series);
    snackbar.show(added > 0 ? t('catalogTab.addedToTheShelf', { added }) : t('catalogTab.theSeriesBooksAreAlready'));
    onShelvesChanged?.();
  });

  const createShelfForSeries = async (name: string): Promise<boolean> => {
    let ok = false;
    await runSeriesAction(async (series) => {
      const id = await createServerShelf(serverConfig, name);
      const added = await addSeriesToShelfApi(serverConfig, id, series);
      snackbar.show(t('catalogTab.shelfCreatedAdded', { name, added }));
      onShelvesChanged?.();
      ok = true;
    });
    return ok;
  };

  const openSeriesNextBook = async (bookId: string) => {
    const loaded = currentBooks.find((b) => b.id === bookId);
    if (loaded) {
      onOpenDetails?.(loaded);
      return;
    }
    try {
      const meta = await fetchBookMeta(serverConfig, bookId);
      if (meta) onOpenDetails?.(mapServerBook(meta, serverConfig, { preferredSeries: selectedSeries || undefined }) as Book);
    } catch (e) {
      if (isAuthError(e)) return;
    }
  };

  const openAuthorPage = (authorName: string) => {
    onCloseDetails?.();
    setSelectedSeries(null);
    entityReturnGenreRef.current = selectedSubgenre
      ? { parent: selectedSubgenre.parent, name: selectedSubgenre.name }
      : null;
    setSelectedSubgenre(null);
    setAuthorOutsideSeries(false);
    clearBookFilters();
    drillSortReturnRef.current = catalogSort;
    setCatalogSort('title');
    setSelectedAuthor(authorName);
    scrollCatalogToTop('auto');
    pushRecentBrowse({ kind: 'author', name: authorName });
  };

  /**
   * Open a series entity page.
   * @param filterAuthor - if passed (incl. null), replace selectedAuthor; if omitted, keep current.
   */
  const openSeriesPage = (seriesName: string, filterAuthor?: string | null) => {
    onCloseDetails?.();
    setAuthorOutsideSeries(false);
    if (selectedSubgenre) {
      entityReturnGenreRef.current = {
        parent: selectedSubgenre.parent,
        name: selectedSubgenre.name,
      };
    }
    setSelectedSubgenre(null);
    setSelectedSeries(seriesName);
    clearBookFilters();
    drillSortReturnRef.current = catalogSort;
    setCatalogSort('series');
    if (filterAuthor !== undefined) {
      setSelectedAuthor(filterAuthor);
    }
    scrollCatalogToTop('auto');
    pushRecentBrowse({ kind: 'series', name: seriesName });
  };

  // Build Aggregations (Authors, Series, Genres) for demo/offline mode
  const { authors, series, genres, currentBooks, isServerBrowse } = useCatalogBookPool({
    isServerConnected,
    isSearchActive,
    subTab,
    searchInput: listQuery,
    selectedAuthor,
    selectedSeries,
    selectedSubgenre,
    minRating,
    formatFilter,
    genreFilter: genreFilters,
    yearFilter,
    hasSeriesFilter,
    sortBy,
    booksList: isServerConnected ? booksList : localBooks,
    facetBooks,
    authorGrouped,
    authorOutsideSeries,
    authorSortBy,
    seriesSortBy,
    serverAuthors,
    serverSeries,
    serverGenreGroups,
  });

  const showBooksSpinner =
    subTab === 'books' &&
    booksLoading &&
    booksList.length === 0 &&
    !selectedAuthor &&
    !selectedSeries &&
    !selectedSubgenre;
  const showBrowseSpinner =
    browseLoading &&
    !selectedAuthor &&
    !selectedSeries &&
    !selectedSubgenre &&
    (
      (subTab === 'authors' && serverAuthors.length === 0) ||
      (subTab === 'series' && serverSeries.length === 0) ||
      (subTab === 'genres' && serverGenreGroups.length === 0)
    );
  // While a search/filter request is in flight with no rows yet, keep the skeleton —
  // otherwise CatalogBooksView flashes «Ничего не найдено».
  const showSearchPending =
    searchMode &&
    subTab === 'books' &&
    !selectedAuthor &&
    !selectedSeries &&
    !selectedSubgenre &&
    (booksLoading || isRefreshing || !isSearchActive) &&
    booksList.length === 0;
  const hasCatalogRows = catalogDrillDown || subTab === 'books'
    ? currentBooks.length > 0 || Boolean(authorGrouped)
    : subTab === 'authors' ? authors.length > 0 : subTab === 'series' ? series.length > 0 : genres.length > 0;
  const showContentSpinner =
    !catalogDrillDown &&
    (showBooksSpinner || showBrowseSpinner || showSearchPending);

  const toggleGenreExpand = (name: string) => {
    setExpandedGenres(prev => ({ ...prev, [name]: !prev[name] }));
  };

  const themeTextMuted = theme.textMuted;
  // Entity browse hides the book grid; book search results must keep CatalogBooksView.
  const entityBrowseActive =
    !catalogDrillDown &&
    (subTab === 'authors' || subTab === 'series' || subTab === 'genres');

  const clearDrilldownSelection = React.useCallback(() => {
    setSelectedAuthor(null);
    setSelectedSeries(null);
    setSelectedSubgenre(null);
    entityReturnGenreRef.current = null;
    drillSortReturnRef.current = null;
    setAuthorOutsideSeries(false);
    onClearReturnTo?.();
  }, [setSelectedAuthor, setSelectedSeries, setSelectedSubgenre, setAuthorOutsideSeries, onClearReturnTo]);

  const resetSearch = React.useCallback(() => {
    clearSearch();
    setSearchPhase('idle');
    setSubTab(CATALOG_BROWSE_ROOT);
    setMinRating(0);
    setFormatFilter('all');
    setGenreFilters([]);
    setYearFilter(0);
    setHasSeriesFilter('any');
    onClearReturnTo?.();
  }, [clearSearch, onClearReturnTo, setSubTab]);

  /** Header ← in search results — same target as Android Back. */
  const leaveSearch = React.useCallback(() => {
    if (returnToPreviousTab) {
      onReturnToPreviousTab?.();
      return;
    }
    resetSearch();
  }, [returnToPreviousTab, onReturnToPreviousTab, resetSearch]);

  const handleSubmitSearch = React.useCallback(() => {
    const q = submitSearch();
    if (!q) return;
    addSearchQuery(q);
    clearDrilldownSelection();
    setSubTab('books');
    setSearchPhase('results');
  }, [submitSearch, addSearchQuery, clearDrilldownSelection, setSubTab]);

  const handleSubTabChange = React.useCallback(
    (tab: SubTab) => {
      clearDrilldownSelection();
      if (tab === 'genres' && (searchPhase === 'results' || isSearchActive)) {
        resetSearch();
      }
      setSubTab(tab);
    },
    [clearDrilldownSelection, searchPhase, isSearchActive, resetSearch, setSubTab],
  );

  const headerMode: 'landing' | 'browse' | 'search' | 'entity' = catalogDrillDown
    ? 'entity'
    : searchMode
      ? 'search'
      : entityBrowseActive
        ? 'browse'
        : 'landing';

  const browseTitle =
    subTab === 'authors' ? t('common.authors') : subTab === 'series' ? t('common.seriesPlural') : subTab === 'genres' ? t('common.genres') : undefined;

  // `selectedSeries` is the lowercase lookup key; the page's books carry the readable name.
  const selectedSeriesDisplay = React.useMemo(() => {
    if (!selectedSeries) return '';
    return currentBooks.find((book) => book.series === selectedSeries && book.seriesDisplay?.trim())
      ?.seriesDisplay?.trim() || '';
  }, [currentBooks, selectedSeries]);

  // Catalog landing «Недавние» shows the readable name once the series page has loaded it.
  React.useEffect(() => {
    if (!selectedSeries || !selectedSeriesDisplay) return;
    pushRecentBrowse({ kind: 'series', name: selectedSeries, displayName: selectedSeriesDisplay });
  }, [selectedSeries, selectedSeriesDisplay]);

  const entityTitle = authorOutsideSeries && selectedAuthor && !selectedSeries
    ? t('common.outsideSeries')
    : selectedSeries
      ? selectedSeriesDisplay || selectedSeries
      : selectedAuthor
        ? displayAuthorName(authorGrouped?.authorName || selectedAuthor)
        : selectedSubgenre
          ? genrePageLabel(selectedSubgenre, genres, genreOptions)
          : '';

  const pullRefresh = usePullToRefresh(isServerConnected ? () => refreshCatalog() : undefined);

  // Search: Книги→Авторы→Серии. Browse lists: Авторы→Серии→Жанры. Landing does not swipe.
  const swipeTabs = searchMode ? CATALOG_SEARCH_TABS : CATALOG_BROWSE_TABS;
  const catalogSwipe = useHorizontalTabSwipe(swipeTabs, subTab, handleSubTabChange, {
    enabled: isTabActive && !catalogDrillDown && swipeTabs.includes(subTab) && headerMode !== 'landing',
  });

  /** «Подборки» (server 2.13+): the landing shows the row only when the server has collections. */
  const [hasCollections, setHasCollections] = React.useState(false);
  const [collectionsOpen, setCollectionsOpen] = React.useState(false);
  React.useEffect(() => {
    if (!isServerConnected) {
      setHasCollections(false);
      return undefined;
    }
    let cancelled = false;
    fetchCollections(serverConfig)
      .then((items) => {
        if (!cancelled) setHasCollections(items.length > 0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [serverConfig, isServerConnected]);
  const closeCollections = React.useCallback(() => setCollectionsOpen(false), []);

  if (collectionsOpen) {
    return (
      <div className="flex-1 min-h-0 flex flex-col h-full overflow-hidden">
        <CollectionsPanel
          serverConfig={serverConfig}
          storageDirectory={storageDirectory}
          downloadedBookIds={downloadedBookIds}
          readingProgressByBookId={readingProgressByBookId}
          readIds={readIds}
          isAppDark={isAppDark}
          isTabActive={isTabActive}
          isTabSelected={isTabSelected}
          onClose={closeCollections}
          onOpenDetails={onOpenDetails}
          onBookLongPress={onBookLongPress}
          onAuthExpired={onAuthExpired}
          onConnectionLost={onConnectionLost}
          onSetOnHome={onSetCollectionOnHome}
          onReorder={onReorderCollections}
          onSearch={(q) => {
            setCollectionsOpen(false);
            clearDrilldownSelection();
            setSearchInput(q);
            const next = submitSearch(q);
            if (!next) return;
            addSearchQuery(next);
            setSubTab('books');
            setSearchPhase('results');
          }}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col h-full overflow-hidden">
      <CatalogToolSlot.Provider value={toolSlot}>
      <div
        className="relative flex-1 min-h-0 overflow-hidden"
        style={{ ['--inpx-tool' as string]: `${catalogToolH}px` }}
        {...catalogSwipe}
      >
      {pullRefresh.indicator}
      <div
        ref={catalogScrollRef}
        {...pullRefresh.bind}
        className="absolute inset-0 overflow-y-auto inpx-page-scroll px-5 py-4 landscape:max-[500px]:px-4 landscape:max-[500px]:py-3 flex flex-col"
      >
      <CatalogSearchHeader
          mode={headerMode}
          subTab={subTab}
          onSubTabChange={handleSubTabChange}
          isServerConnected={isServerConnected}
          searchInput={searchInput}
          onSearchInputChange={setSearchInput}
          onSubmitSearch={handleSubmitSearch}
          onClearSearch={leaveSearch}
          searchPlaceholder={searchPlaceholder}
          showSearchHistory={searchHistory.length > 0}
          searchHistory={searchHistory}
          onSelectHistoryQuery={(q) => {
            clearDrilldownSelection();
            const next = submitSearch(q);
            if (!next) return;
            addSearchQuery(next);
            setSubTab('books');
            setSearchPhase('results');
          }}
          onRemoveHistoryQuery={removeSearchQuery}
          onClearSearchHistory={clearSearchHistory}
          entitySort={entitySort}
          onEntitySortChange={setEntitySort}
          browseTitle={browseTitle}
          onBrowseBack={() => setSubTab(CATALOG_BROWSE_ROOT)}
          entityTitle={entityTitle}
          entityBackLabel={t('common.back')}
          onEntityBack={handleDrillDownBack}
          active={isTabActive}
          serverConfig={serverConfig}
          onPickAuthor={(name) => {
            clearSearch();
            setSearchPhase('idle');
            setSubTab(CATALOG_BROWSE_ROOT);
            openAuthorPage(name);
          }}
          onPickSeries={(name) => {
            clearSearch();
            setSearchPhase('idle');
            setSubTab(CATALOG_BROWSE_ROOT);
            openSeriesPage(name, null);
          }}
          onPickBook={(row) => {
            handleBookClick(mapServerBook(row, serverConfig));
          }}
        />

        {error && isServerConnected ? (
          <EmptyState
            compact
            tone="error"
            icon={AlertCircle}
            title={t('common.couldNotLoadTheCatalog')}
            description={t('common.checkTheConnectionToThe')}
            actionLabel={isServerConnected ? t('common.retry') : undefined}
            actionVariant="secondary"
            onAction={isServerConnected ? () => void refreshCatalog() : undefined}
          />
        ) : null}

        {isRefreshing && (
          <p className={`mb-2 ${textStyles.caption} ${themeTextMuted}`} role="status">{t('catalogTab.updating')}</p>
        )}

        {((searchPhase === 'results' || hasBookFilters) && listTotal > 0 && !catalogDrillDown) && (
          <p className={`mb-2 ${textStyles.micro} ${themeTextMuted}`}>
            {t('common.found')} <strong>{formatNumber(listTotal)}</strong>
          </p>
        )}

        {isLandingSurface ? (
          <CatalogBrowseLanding
            onOpenAuthor={openAuthorPage}
            onOpenSeries={(name) => openSeriesPage(name, null)}
            onBrowseTab={(tab) => {
              clearDrilldownSelection();
              setSubTab(tab);
            }}
            onOpenCollections={hasCollections ? () => setCollectionsOpen(true) : undefined}
          />
        ) : error && isServerConnected && !hasCatalogRows ? null : showContentSpinner ? (
          <BookListSkeleton count={6} />
        ) : (
          <div className="flex-1 flex flex-col">
            {searchPhase === 'results' && isSearchActive && !catalogDrillDown ? (
              <CatalogSearchHintsBanner
                hints={searchHints}
                onDidYouMean={(q) => {
                  setSearchInput(q);
                  const next = submitSearch(q);
                  if (!next) return;
                  addSearchQuery(next);
                  clearDrilldownSelection();
                  setSubTab('books');
                  setSearchPhase('results');
                }}
              />
            ) : null}

            <CatalogDrilldownPanel
              seriesProgress={selectedSeries ? seriesProgress : null}
              onOpenSeriesNext={(bookId) => void openSeriesNextBook(bookId)}
              seriesInfo={selectedSeries ? seriesInfo : null}
              seriesAnnotation={selectedSeries ? seriesAnnotation : null}
              onOpenAuthor={openAuthorPage}
              onOpenFullSeries={selectedSeries && selectedAuthor ? () => setSelectedAuthor(null) : undefined}
              onToggleSeriesWant={isServerConnected ? () => void toggleSeriesWant() : undefined}
              onToggleSeriesRead={isServerConnected ? () => void toggleSeriesRead() : undefined}
              shelves={shelves}
              onAddSeriesToShelf={isServerConnected && shelves ? addSeriesToShelf : undefined}
              onCreateShelfForSeries={isServerConnected && shelves ? createShelfForSeries : undefined}
              seriesActionBusy={seriesActionBusy}
              selectedAuthor={selectedAuthor}
              selectedSeries={selectedSeries}
              selectedSeriesDisplay={selectedSeriesDisplay}
              selectedSubgenre={selectedSubgenre}
              authorOutsideSeries={authorOutsideSeries}
              authorGrouped={authorGrouped}
              currentBooksCount={
                selectedSubgenre || selectedSeries || selectedAuthor
                  ? facetTotal || authorGrouped?.total || currentBooks.length
                  : currentBooks.length
              }
              isServerBrowse={isServerBrowse}
              isAppDark={isAppDark}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              favoriteAuthors={favoriteAuthors}
              favoriteSeries={favoriteSeries}
              onDrillDownBack={handleDrillDownBack}
              showBackBar={false}
              onToggleFavoriteAuthor={onToggleFavoriteAuthor}
              notRecommendedAuthors={notRecommendedAuthors}
              onSetAuthorNotRecommended={onSetAuthorNotRecommended}
              onToggleFavoriteSeries={onToggleFavoriteSeries}
              onDownloadSeries={
                selectedSeries
                  ? () => void handleDownloadSeries(selectedSeries, selectedAuthor)
                  : undefined
              }
              seriesDownloadBusy={seriesDownloadBusy}
            />

            {searchMode && !catalogDrillDown && searchNotes.total > 0 ? (
              <div className={`mb-4 rounded-xl ${theme.cardSecondary} overflow-hidden`}>
                <button
                  type="button"
                  onClick={() => setSearchNotesOpen((v) => !v)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 text-left ${theme.rowPress}`}
                >
                  <span className={`text-sm font-semibold ${theme.text}`}>
                    {t('catalogTab.notesMatches', { n: searchNotes.total })}
                  </span>
                  <span className={`text-xs ${theme.textMuted}`}>{searchNotesOpen ? '▲' : '▼'}</span>
                </button>
                {searchNotesOpen ? (
                  <div className={`divide-y ${theme.divider} border-t ${theme.divider}`}>
                    {searchNotes.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          void handleBookClick({
                            id: item.bookId,
                            title: item.bookTitle || '',
                            author: displayAuthorName(item.authors || ''),
                            ext: item.ext || 'fb2',
                          });
                        }}
                        className={`w-full text-left px-3.5 py-2.5 ${theme.rowPress}`}
                      >
                        {item.text ? (
                          <p className={`text-sm ${theme.text} line-clamp-2`}>«{item.text}»</p>
                        ) : null}
                        {item.note ? (
                          <p className={`text-xs ${theme.textMuted} mt-0.5 line-clamp-2`}>{item.note}</p>
                        ) : null}
                        <p className={`text-xs ${theme.accentText} mt-1 truncate`}>
                          {item.bookTitle}
                        </p>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {catalogDrillDown && facetLoading ? (
              <BookListSkeleton count={6} />
            ) : !entityBrowseActive ? (
            <CatalogBooksView
              subTab={subTab}
              isServerBrowse={isServerBrowse}
              isServerConnected={isServerConnected}
              isAppDark={isAppDark}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              selectedAuthor={selectedAuthor}
              selectedSeries={selectedSeries}
              selectedSubgenre={selectedSubgenre}
              authorGrouped={authorGrouped}
              authorOutsideSeries={authorOutsideSeries}
              currentBooks={currentBooks}
              minRating={minRating}
              onMinRatingChange={setMinRating}
              formatFilter={formatFilter as CatalogFormatFilter}
              onFormatFilterChange={setFormatFilter}
              genreFilters={genreFilters}
              onGenreFiltersChange={setGenreFilters}
              genreOptions={genreOptions}
              resolveGenreOptions={resolveFilterGenreOptions}
              yearFilter={yearFilter}
              onYearFilterChange={setYearFilter}
              hasSeriesFilter={hasSeriesFilter}
              onHasSeriesFilterChange={setHasSeriesFilter}
              sortBy={sortBy as DemoBookSort}
              onSortByChange={setSortBy}
              onApplyFilters={applyCatalogFilters}
              onClearAllFilters={clearAllFilters}
              onSaveSmartShelf={canSaveSmartShelf && !catalogDrillDown ? handleSaveSmartShelf : undefined}
              smartShelfHasBase={listQuery.trim().length > 0}
              smartShelfDefaultName={listQuery.trim()}
              showFilters={
                (subTab === 'books' && !catalogDrillDown) ||
                Boolean(selectedSeries) ||
                Boolean(selectedSubgenre && !selectedAuthor && !selectedSeries) ||
                authorOutsideSeries
              }
              showGenrePicker={!(selectedSubgenre && !selectedAuthor && !selectedSeries)}
              showBookSortBar={
                (subTab === 'books' && !catalogDrillDown) ||
                Boolean(selectedSeries) ||
                Boolean(selectedSubgenre && !selectedAuthor && !selectedSeries) ||
                Boolean(selectedAuthor && !selectedSubgenre) ||
                authorOutsideSeries
              }
              bookSort={catalogSort}
              onBookSortChange={setCatalogSort}
              onEditQuery={() => {
                const el = document.getElementById('catalog-search') as HTMLInputElement | null;
                if (el) el.focus();
                else openShellSearch();
              }}
              onGoLanding={resetSearch}
              filterCount={
                (minRating > 0 ? 1 : 0) +
                (formatFilter !== 'all' ? 1 : 0) +
                (selectedSubgenre && !selectedAuthor && !selectedSeries ? 0 : genreFilters.length) +
                (validYearFilter > 0 ? 1 : 0) +
                (hasSeriesFilter !== 'any' ? 1 : 0)
              }
              onClearAuthor={() => setSelectedAuthor(null)}
              onClearSeries={() => setSelectedSeries(null)}
              onClearSubgenre={() => setSelectedSubgenre(null)}
              downloadedBookIds={downloadedBookIds}
              downloadingId={downloadingId}
              queuedBookIds={queuedBookIds}
              readIds={readIds}
              readingProgressByBookId={readingProgressByBookId}
              onBookClick={handleBookClick}
              onBookLongPress={onBookLongPress}
              onOpenSeries={(name, author) => openSeriesPage(name, author)}
              onDownloadSeries={(name) => void handleDownloadSeries(name, selectedAuthor)}
              seriesDownloadBusy={seriesDownloadBusy}
              onOpenOutsideSeries={() => {
                setCatalogSort('rating');
                setAuthorOutsideSeries(true);
                scrollCatalogToTop('auto');
              }}
              booksListLength={booksList.length}
              listTotal={listTotal}
              booksLoadingMore={booksLoadingMore}
              onLoadMoreBooks={loadMoreBooks}
              facetBooksLength={facetBooks.length}
              facetPage={facetPage}
              facetPageSize={facetPageSize}
              facetTotal={facetTotal}
              onFacetPageChange={setFacetPage}
              onScrollToTop={scrollCatalogToTop}
            />
            ) : null}

            {(subTab === 'authors' || subTab === 'series' || subTab === 'genres') && !catalogDrillDown && (
              <CatalogEntityLists
                subTab={subTab}
                isServerBrowse={isServerBrowse}
                isAppDark={isAppDark}
                serverConfig={serverConfig}
                storageDirectory={storageDirectory}
                authors={authors}
                series={series}
                genres={genres}
                authorSortBy={authorSortBy}
                seriesSortBy={seriesSortBy}
                onAuthorSortChange={setAuthorSortBy}
                onSeriesSortChange={setSeriesSortBy}
                expandedGenres={expandedGenres}
                onToggleGenreExpand={toggleGenreExpand}
                onSelectSubgenre={(parent, name) => {
                  setCatalogSort('rating');
                  clearBookFilters();
                  entityReturnGenreRef.current = null;
                  drillSortReturnRef.current = null;
                  setSelectedSubgenre({ parent, name });
                  scrollCatalogToTop('auto');
                }}
                listPage={listPage}
                listPageSize={listPageSize}
                listTotal={listTotal}
                onListPageChange={handleListPageChange}
              onOpenAuthor={openAuthorPage}
              onOpenSeries={(key) => openSeriesPage(key, null)}
              selectedAuthor={selectedAuthor}
              selectedSeries={selectedSeries}
              selectedSubgenre={selectedSubgenre}
              onGoLanding={searchMode ? undefined : resetSearch}
              onEditQuery={searchMode ? openShellSearch : undefined}
              />
            )}


          </div>
        )}
      </div>
      <div
        ref={setToolSlot}
        className="inpx-chrome inpx-chrome-top absolute inset-x-0 z-20 px-5 py-1 empty:hidden pointer-events-none [&>*]:pointer-events-auto"
        style={{ top: 'var(--app-header-offset, 4rem)' }}
      />
      </div>
      </CatalogToolSlot.Provider>
    </div>
  );
}
