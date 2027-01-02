import { isFolderLocalBookId } from '../lib/importExternalBook';
import React from 'react';
import { BookOpen, AlertCircle, ChevronRight, Download, ExternalLink, MoreVertical, Loader2, PinOff } from 'lucide-react';
import { isAppReaderFormat } from '../lib/bookFormats';
import { theme } from '../lib/appTheme';
import { InpxProfile, mapServerBook, fetchLibraryView, fetchHomeShelves, isAuthError, isUnreachableServerError } from '../lib/inpxClient';
import { Book, ServerConfig } from '../types';
import type { StorageDirectory } from '../lib/storageDirectory';
import { mergeRecentReadingLists, withoutFinishedReading, type LocalRecentReadingItem } from '../lib/localReadingProgress';
import { isRecentHiddenLocally, recentItemToBook, serverRecentItem } from '../lib/recentReadingBooks';
import { isBookDownloadInFlight, isBookFinished, resolveBookPrimaryAction, type BookPrimaryKind } from '../lib/bookOpenPolicy';
import ReadMark from './ReadMark';
import BookCover from './BookCover';
import CoverRatingBadge from './CoverRatingBadge';
import ReadProgressBar from './ReadProgressBar';
import BookShelfGrid from './BookShelfGrid';
import CatalogBookList from './catalog/CatalogBookList';
import LibrarySectionPanel, { type LibrarySectionView } from './LibrarySectionPanel';
import HomeShelfPanel, { type HomeShelfRef } from './HomeShelfPanel';
import Skeleton, { BookListSkeleton, BookShelfSkeleton } from '../ui/Skeleton';
import EmptyState from '../ui/EmptyState';
import IconButton from '../ui/IconButton';
import { useCatalogViewMode } from '../hooks/useCatalogViewMode';
import { useBookDownloadProgress, useDownloadQueue } from '../hooks/useDownloadQueue';
import { useLongPress } from '../hooks/useLongPress';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { textStyles, motion, radii, spacing } from '../ui/tokens';
import { bookTitleWithoutVolume, displayBookTitle, seriesLabel, seriesVolumeLabel } from '../lib/seriesLabel';
import { getHomeRecentMode } from '../lib/appSettings';
import { isHomeSectionVisible, orderShelves, useHomeLayout, type HomeSectionId } from '../lib/homeLayout';
import type { CatalogViewMode } from '../lib/catalogViewMode';
import { homeDownloadedBooks, useHomeDeviceBlocks } from '../lib/homeDeviceBlocks';
import { defaultLibraryFolder, readLibraryFolders } from '../lib/libraryFolders';
import { FolderCells } from './mybooks/LocalFolderBrowser';
import { LauncherAppsPanel } from './LauncherApps';
import { t } from '../i18n';

function HomeSectionHeader({
  title,
  actionLabel,
  onAction,
  onUnpin,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Pinned shelf: «Убрать с главной». */
  onUnpin?: () => void;
}) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 -mb-1">
      <h3 className={`min-w-0 truncate ${textStyles.sectionLabel} ${theme.text}`}>
        {title}
      </h3>
      {onUnpin ? (
        <IconButton label={t('homeTab.removeFromTheHomeScreen', { title })} className={`ml-auto -mr-1 ${theme.textMuted}`} onClick={onUnpin}>
          <PinOff className="w-5 h-5" aria-hidden />
        </IconButton>
      ) : null}
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className={`${textStyles.labelBold} min-h-10 -mr-1 px-3 rounded-full inline-flex items-center gap-0.5 ${theme.accentText} hover:bg-[var(--app-panel-soft)] ${theme.focusRing} ${motion.press} shrink-0`}
        >
          {actionLabel}
          <ChevronRight className="w-4 h-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

function HeroActionIcon({ kind }: { kind: BookPrimaryKind }) {
  if (kind === 'downloading') return <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden />;
  if (kind === 'download') return <Download className="w-4 h-4 shrink-0" aria-hidden />;
  if (kind === 'open-external') return <ExternalLink className="w-4 h-4 shrink-0" aria-hidden />;
  return <BookOpen className="w-[1.125rem] h-[1.125rem] shrink-0" aria-hidden />;
}

/** Wide Home (landscape tablets): two more books in progress sit beside «Продолжить чтение». */
const WIDE_HERO_QUERY = '(min-width: 1000px)';

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = React.useState(() => window.matchMedia(query).matches);
  React.useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

function SideRecentBook({
  book,
  progress,
  serverConfig,
  storageDirectory,
  onOpen,
  onLongPress,
}: {
  book: Book;
  progress: number;
  serverConfig: ServerConfig;
  storageDirectory?: StorageDirectory | null;
  onOpen: () => void;
  onLongPress?: () => void;
}) {
  const press = useLongPress(onOpen, onLongPress);
  return (
    <button
      type="button"
      {...press}
      className={`w-full flex items-center gap-3.5 py-2 text-left select-none ${theme.rowPress} ${theme.focusRing} ${motion.press}`}
    >
      <span className="book-cover w-14 shrink-0">
        <span className="book-cover-inner">
          <BookCover
            bookId={book.id}
            serverConfig={serverConfig}
            storageDirectory={storageDirectory}
            title={bookTitleWithoutVolume(book)}
            className="absolute inset-0 w-full h-full object-cover"
          />
        </span>
        {Number(book.rating) > 0 ? <CoverRatingBadge rating={Number(book.rating)} coverWidthPx={56} /> : null}
      </span>
      <span className="flex-1 min-w-0 space-y-1">
        <span className={`${textStyles.bodyBold} ${theme.text} line-clamp-2`}>{displayBookTitle(book)}</span>
        {book.author ? <span className={`block ${textStyles.caption} ${theme.textMuted} truncate`}>{book.author}</span> : null}
        <ReadProgressBar value={progress} showLabel className="w-full" />
      </span>
    </button>
  );
}

function HomeBookPreview({
  books,
  viewMode,
  serverConfig,
  storageDirectory,
  readingProgressByBookId,
  downloadedBookIds,
  readIds,
  loading = false,
  onBookClick,
  onBookLongPress,
  emptyLabel,
  maxRows = 1,
}: {
  books: Book[];
  maxRows?: number;
  viewMode: CatalogViewMode;
  serverConfig: ServerConfig;
  storageDirectory?: StorageDirectory | null;
  readingProgressByBookId?: Record<string, number>;
  downloadedBookIds: string[];
  readIds?: Set<string>;
  loading?: boolean;
  onBookClick: (book: Book) => void;
  onBookLongPress?: (book: Book) => void;
  emptyLabel?: string;
}) {
  if (viewMode === 'list') {
    if (loading) {
      return <BookListSkeleton count={5} />;
    }
    if (books.length === 0) {
      if (!emptyLabel) return null;
      return <p className={`${textStyles.caption} ${theme.textMuted} py-2`}>{emptyLabel}</p>;
    }
    return (
      <CatalogBookList
        books={books}
        viewMode="list"
        serverConfig={serverConfig}
        storageDirectory={storageDirectory}
        downloadedBookIds={downloadedBookIds}
        readingProgressByBookId={readingProgressByBookId}
        readIds={readIds}
        virtualizeList={false}
        onBookClick={onBookClick}
        onBookLongPress={onBookLongPress}
      />
    );
  }

  return (
    <BookShelfGrid
      books={books}
      serverConfig={serverConfig}
      storageDirectory={storageDirectory}
      readingProgressByBookId={readingProgressByBookId}
      downloadedBookIds={downloadedBookIds}
      readIds={readIds}
      loading={loading}
      maxRows={maxRows}
      onBookClick={onBookClick}
      onBookLongPress={onBookLongPress}
      emptyLabel={emptyLabel}
    />
  );
}

interface HomeTabProps {
  profile: InpxProfile | null;
  loading: boolean;
  serverConfig: ServerConfig;
  isAppDark: boolean;
  isOnline: boolean;
  downloadedBookIds: string[];
  localRecentReading: LocalRecentReadingItem[];
  readingProgressByBookId: Record<string, number>;
  storageDirectory?: StorageDirectory | null;
  onOpenBook: (book: Book) => void;
  downloadingId?: string | null;
  queuedBookIds?: Set<string>;
  fetchSectionBooks?: (section: 'recent' | 'recommended', page?: number) => Promise<import('../lib/inpxClient').InpxBookItem[]>;
  onRefresh?: () => void | Promise<void>;
  onGoCatalog?: () => void;
  onGoProfile?: () => void;
  onSearchSubmit?: (query: string) => void;
  onSearchAuthor?: (name: string) => void;
  onSearchSeries?: (name: string) => void;
  onSearchBook?: (book: { id: string; title: string; authors?: string; authorsDisplay?: string }) => void;
  /** `fromReading`: the book is in «Читаю» — the sheet offers «Убрать из «Читаю»». */
  onBookLongPress?: (book: Book, context?: { fromReading?: boolean }) => void;
  /** Shelf tap → storefront card (same as catalog). */
  onOpenDetails?: (book: Book) => void;
  isTabActive?: boolean;
  /** Bumped when Home tab is selected again — close «Показать всё» lists. */
  homeRootEpoch?: number;
  /** Bumped when the server shelf list changes — reload pinned home shelves. */
  homeShelvesEpoch?: number;
  /** «Убрать с главной» on a pinned shelf header. */
  onUnpinShelf?: (shelf: HomeShelfRef) => void;
  readIds?: Set<string>;
  onAuthExpired?: () => void;
  onConnectionLost?: () => void;
  /** Library name from the server, shown in the home header. */
  siteName: string;
  /**
   * «Домашний экран» (the app is the device launcher): the same home as in the app; «Новое у любимых» shows its last list when offline.
   */
  /**
   * «Скачанные» / «Папки» (Профиль → «Блоки главной», device-only switches): what is on this device,
   * shown right after «Продолжить чтение»; no network needed.
   */
  device?: {
    downloadedBooks: Book[];
    onGoDownloaded: () => void;
    onGoFolders: () => void;
    onOpenFolder: (folderId: string) => void;
  };
  launcher?: {
    /** «Все приложения» (bottom tab «Приложения»): owned by App so the tab bar can open it. */
    appsOpen: boolean;
    onAppsOpenChange: (open: boolean) => void;
    /** «Профиль и настройки» row at the top of the apps list. */
    onOpenProfile: () => void;
  } | null;
}

type HomeBlockId = HomeSectionId | 'downloaded' | 'folders';

export default function HomeTab({
  profile,
  loading,
  serverConfig,
  isAppDark,
  isOnline,
  downloadedBookIds,
  localRecentReading,
  readingProgressByBookId,
  storageDirectory,
  onOpenBook,
  downloadingId = null,
  queuedBookIds,
  fetchSectionBooks,
  onRefresh,
  onGoCatalog,
  onGoProfile,
  onBookLongPress,
  onOpenDetails,
  isTabActive = true,
  homeRootEpoch = 0,
  homeShelvesEpoch = 0,
  onUnpinShelf,
  readIds,
  onAuthExpired,
  onConnectionLost,
  launcher = null,
  device,
}: HomeTabProps) {
  const deviceBlocks = useHomeDeviceBlocks();
  const appsOpen = Boolean(launcher?.appsOpen);
  const onAppsOpenChange = launcher?.onAppsOpenChange;
  const setAppsOpen = React.useCallback((open: boolean) => onAppsOpenChange?.(open), [onAppsOpenChange]);
  const [recommended, setRecommended] = React.useState<Book[]>([]);
  /** «Новое у любимых»; stays empty on servers without `/api/library/following`. */
  const [following, setFollowing] = React.useState<Book[]>([]);
  const [recLoading, setRecLoading] = React.useState(true);
  const [recError, setRecError] = React.useState(false);
  /** The server is still building the pool after the polls ran out (not an error). */
  const [recPending, setRecPending] = React.useState(false);
  const [recentServer, setRecentServer] = React.useState<Book[]>([]);
  const [recentLoading, setRecentLoading] = React.useState(false);
  const [recentError, setRecentError] = React.useState(false);
  const [homeShelves, setHomeShelves] = React.useState<Array<{ key: string; ref: HomeShelfRef; books: Book[] }>>([]);
  const [openShelf, setOpenShelf] = React.useState<HomeShelfRef | null>(null);
  const [sectionKey, setSectionKey] = React.useState(0);
  const [sectionView, setSectionView] = React.useState<LibrarySectionView | null>(null);
  const { viewMode } = useCatalogViewMode('home');
  const [recentMode, setRecentMode] = React.useState(getHomeRecentMode);
  React.useEffect(() => {
    const onChange = () => setRecentMode(getHomeRecentMode());
    window.addEventListener('inpx-settings', onChange);
    return () => window.removeEventListener('inpx-settings', onChange);
  }, []);
  // Account «Главная страница» (shared with the web profile): order and hidden blocks.
  const homeLayout = useHomeLayout();
  // Launcher mode uses the same account layout («Блоки главной») as the app home.
  const showContinue = isHomeSectionVisible(homeLayout, 'continue');
  const showNovinki = isHomeSectionVisible(homeLayout, 'novinki') && recentMode !== 'off';
  const showRecommended = isHomeSectionVisible(homeLayout, 'recommended');
  const showFollowing = isHomeSectionVisible(homeLayout, 'following');
  const showShelves = isHomeSectionVisible(homeLayout, 'shelves');
  /** Pinned collections come in the same `/api/home/shelves` response, shown as their own block. */
  const showCollections = isHomeSectionVisible(homeLayout, 'collections');
  /** The server orders `/api/home/shelves` by `shelfOrder`: reload when it changes. */
  const shelfOrderKey = homeLayout.shelfOrder.join('|');
  const downloadJobs = useDownloadQueue();
  const homeRootEpochSeen = React.useRef(homeRootEpoch);

  const scrollRef = React.useRef<HTMLDivElement>(null);

  // Re-tap on «Главная»: close «Все» lists; already at the root — scroll up and reload.
  React.useEffect(() => {
    if (homeRootEpochSeen.current === homeRootEpoch) return;
    homeRootEpochSeen.current = homeRootEpoch;
    if (sectionView || openShelf || appsOpen) {
      setSectionView(null);
      setOpenShelf(null);
      setAppsOpen(false);
      return;
    }
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    if (!isOnline) return;
    setSectionKey((k) => k + 1);
    void onRefresh?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to the re-tap only
  }, [homeRootEpoch]);

  const handleCatalogBookTap = React.useCallback(
    (book: Book) => {
      if (onOpenDetails) {
        onOpenDetails(book);
        return;
      }
      onOpenBook(book);
    },
    [onOpenBook, onOpenDetails],
  );

  const mergedRecent = React.useMemo(() => {
    const fromProfile = (profile?.recentBooks ?? [])
      .map((b) => serverRecentItem(b))
      .filter((item) => !isRecentHiddenLocally(item));
    return withoutFinishedReading(
      mergeRecentReadingLists(fromProfile, localRecentReading),
      readIds,
      readingProgressByBookId,
    );
  }, [profile, localRecentReading, readIds, readingProgressByBookId]);

  const readAuthorKeys = React.useMemo(() => {
    const set = new Set<string>();
    for (const item of mergedRecent) {
      for (const part of (item.authorsDisplay || '').split(/[,:]/)) {
        const name = part.trim().toLowerCase();
        if (name) set.add(name);
      }
    }
    return set;
  }, [mergedRecent]);
  const visibleRecent = (recentMode === 'fav'
    ? recentServer.filter((book) => {
        const author = (book.author || '').toLowerCase();
        if (!author || readAuthorKeys.size === 0) return false;
        for (const name of readAuthorKeys) {
          if (author.includes(name)) return true;
        }
        return false;
      })
    : recentServer).slice(0, 8);

  const hero = mergedRecent[0];
  const heroProgress = hero ? (readingProgressByBookId[hero.id] ?? hero.readProgress ?? 0) : 0;
  const heroFinished = hero ? isBookFinished(heroProgress, readIds?.has(hero.id)) : false;
  const heroBook = React.useMemo(
    () => (hero ? recentItemToBook(hero, serverConfig) : null),
    [hero, serverConfig],
  );
  const wideHero = useMediaQuery(WIDE_HERO_QUERY);
  // With «Продолжить чтение» hidden, «Недавно читали» starts from the current book.
  const recentBooks = React.useMemo(
    () => mergedRecent.slice(showContinue ? 1 : 0, showContinue ? 11 : 10).map((item) => recentItemToBook(item, serverConfig)),
    [mergedRecent, serverConfig, showContinue],
  );
  const sideRecent = wideHero && showContinue ? recentBooks.slice(0, 2) : [];
  const moreRecent = wideHero && showContinue ? recentBooks.slice(2) : recentBooks;
  const heroDownloading = Boolean(
    hero && isBookDownloadInFlight(hero.id, downloadingId, queuedBookIds),
  );
  const heroHasFile = Boolean(hero && downloadedBookIds.includes(hero.id));
  const heroAction = hero
    ? resolveBookPrimaryAction({
        hasFile: heroHasFile,
        isDownloading: heroDownloading,
        progress: heroProgress,
        isRead: readIds?.has(hero.id),
        readable: isAppReaderFormat(hero.ext),
      })
    : null;
  const heroDownloadJob = hero
    ? downloadJobs.find(
        (job) =>
          job.id === hero.id &&
          (job.status === 'queued' || job.status === 'downloading' || job.status === 'saving'),
      )
    : undefined;
  const heroDownloadProgress = useBookDownloadProgress(hero?.id ?? '', Boolean(heroDownloadJob));
  const handleHeroTap = React.useCallback(() => {
    if (!heroBook || heroAction?.disabled) return;
    onOpenBook(heroBook);
  }, [heroBook, heroAction?.disabled, onOpenBook]);
  const handleHeroLongPress = React.useCallback(() => {
    if (heroBook) onBookLongPress?.(heroBook, { fromReading: true });
  }, [heroBook, onBookLongPress]);
  const heroPress = useLongPress(handleHeroTap, onBookLongPress ? handleHeroLongPress : undefined);

  React.useEffect(() => {
    if (!fetchSectionBooks || !isOnline || !showRecommended) return;
    let cancelled = false;
    let pollTimer: number | undefined;
    setRecLoading(true);
    setRecError(false);
    setRecPending(false);

    const load = async (attempt = 0) => {
      let waitingForPoll = false;
      try {
        const res = await fetchLibraryView(serverConfig, 'recommended', 1, 24);
        if (cancelled) return;
        if (res.computing) {
          setRecLoading(true);
          if (attempt < 15) {
            waitingForPoll = true;
            pollTimer = window.setTimeout(() => {
              pollTimer = undefined;
              void load(attempt + 1);
            }, 2000);
            return;
          }
          setRecommended([]);
          setRecPending(true);
          return;
        }
        setRecPending(false);
        setRecommended((res.items || []).slice(0, 8).map((b) => mapServerBook(b, serverConfig)));
        setRecError(false);
      } catch (e) {
        if (cancelled) return;
        setRecommended([]);
        setRecError(true);
        if (isAuthError(e)) onAuthExpired?.();
        else if (isUnreachableServerError(e)) onConnectionLost?.();
      } finally {
        if (!cancelled && !waitingForPoll) setRecLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (pollTimer) window.clearTimeout(pollTimer);
    };
  }, [fetchSectionBooks, isOnline, showRecommended, serverConfig, sectionKey, onAuthExpired, onConnectionLost]);

  React.useEffect(() => {
    if (!fetchSectionBooks || !isOnline || !showFollowing) return;
    let cancelled = false;
    fetchLibraryView(serverConfig, 'following', 1, 24)
      .then((res) => {
        if (!cancelled) setFollowing((res.items || []).slice(0, 8).map((b) => mapServerBook(b, serverConfig)));
      })
      .catch(() => {
        // Older server (404) or no favorites yet: the section simply stays hidden, like on the web.
        if (!cancelled) setFollowing([]);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchSectionBooks, isOnline, showFollowing, serverConfig, sectionKey, homeShelvesEpoch]);

  React.useEffect(() => {
    if (!fetchSectionBooks || !isOnline || (!showShelves && !showCollections)) return;
    let cancelled = false;
    fetchHomeShelves(serverConfig)
      .then((shelves) => {
        if (cancelled) return;
        const next = shelves.map((shelf) => ({
          key: `${shelf.kind}:${shelf.id}`,
          ref: { id: shelf.id, kind: shelf.kind, title: shelf.title, slug: shelf.slug },
          books: shelf.items.map((b) => mapServerBook(b, serverConfig)),
        }));
        setHomeShelves(next);
        setOpenShelf((current) => (
          current && next.some((shelf) => shelf.key === `${current.kind}:${current.id}`) ? current : null
        ));
      })
      .catch(() => {
        // Как на веб-главной: недоступные полки просто не показываются.
        if (!cancelled) setHomeShelves([]);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchSectionBooks, isOnline, showShelves, showCollections, serverConfig, sectionKey, homeShelvesEpoch, shelfOrderKey]);

  React.useEffect(() => {
    if (!fetchSectionBooks || !isOnline || !showNovinki) return;
    let cancelled = false;
    setRecentLoading(true);
    setRecentError(false);
    fetchSectionBooks('recent', 1)
      .then((items) => {
        if (cancelled) return;
        // Keep the whole first page: «Мои авторы» filters it before the preview is cut to 8.
        setRecentServer(items.map((b) => mapServerBook(b, serverConfig)));
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setRecentServer([]);
        setRecentError(true);
        if (isAuthError(e)) onAuthExpired?.();
        else if (isUnreachableServerError(e)) onConnectionLost?.();
      })
      .finally(() => {
        if (!cancelled) setRecentLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchSectionBooks, isOnline, serverConfig, sectionKey, showNovinki, onAuthExpired, onConnectionLost]);

  const pullRefresh = usePullToRefresh(
    isOnline
      ? () => {
          setSectionKey((k) => k + 1);
          return onRefresh?.();
        }
      : undefined,
  );

  const closeSectionView = React.useCallback(() => setSectionView(null), []);
  const closeShelf = React.useCallback(() => setOpenShelf(null), []);
  const closeApps = React.useCallback(() => setAppsOpen(false), [setAppsOpen]);

  if (launcher && appsOpen) {
    return (
      <LauncherAppsPanel
        isTabActive={isTabActive}
        onClose={closeApps}
        onOpenProfile={launcher.onOpenProfile}
      />
    );
  }

  if (openShelf) {
    return (
      <HomeShelfPanel
        shelf={openShelf}
        serverConfig={serverConfig}
        storageDirectory={storageDirectory}
        downloadedBookIds={downloadedBookIds}
        readingProgressByBookId={readingProgressByBookId}
        readIds={readIds}
        isAppDark={isAppDark}
        isTabActive={isTabActive}
        onClose={closeShelf}
        onOpenBook={onOpenBook}
        onOpenDetails={onOpenDetails}
        onBookLongPress={onBookLongPress}
        onAuthExpired={onAuthExpired}
        onConnectionLost={onConnectionLost}
      />
    );
  }

  if (sectionView) {
    return (
      <LibrarySectionPanel
        view={sectionView}
        serverConfig={serverConfig}
        storageDirectory={storageDirectory}
        downloadedBookIds={downloadedBookIds}
        readingProgressByBookId={readingProgressByBookId}
        readIds={readIds}
        isAppDark={isAppDark}
        isTabActive={isTabActive}
        onClose={closeSectionView}
        onOpenBook={onOpenBook}
        onOpenDetails={onOpenDetails}
        onBookLongPress={onBookLongPress}
        onAuthExpired={onAuthExpired}
        onConnectionLost={onConnectionLost}
      />
    );
  }

  // Full-page skeleton only when there is nothing local to show yet.
  // During connection check / fast sync, hero from localRecent must appear immediately.
  if (loading && mergedRecent.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div data-large-title="" className="flex-1 overflow-y-auto inpx-page-scroll px-5 py-5 space-y-8" aria-busy aria-label={t('homeTab.loadingTheHomeScreen')}>
          <Skeleton className="w-[7.5rem] aspect-[2/3]" />
          <div className="space-y-3">
            <Skeleton variant="block" blockSize="lg" className="max-w-[30%]" />
            {viewMode === 'list' ? <BookListSkeleton count={4} /> : <BookShelfSkeleton count={4} />}
          </div>
          <div className="space-y-3">
            <Skeleton variant="block" blockSize="lg" className="max-w-[35%]" />
            {viewMode === 'list' ? <BookListSkeleton count={4} /> : <BookShelfSkeleton count={4} />}
          </div>
        </div>
      </div>
    );
  }

  const heroSeriesName = hero ? seriesLabel(hero) : '';
  const heroVolume = hero ? seriesVolumeLabel(hero) : '';

  const offlineStart = !isOnline && !hero && device?.downloadedBooks.some(
    (book) => book.localFileName?.trim() && !isFolderLocalBookId(book.id),
  );
  const downloadedHome = device && (deviceBlocks.downloaded || offlineStart)
    ? homeDownloadedBooks(device.downloadedBooks, mergedRecent.map((item) => item.id))
    : [];
  const folderSet = device && deviceBlocks.folders ? readLibraryFolders(storageDirectory ?? null) : null;
  const homeFolders = folderSet
    ? folderSet.folders.filter((f) => !(folderSet.hideDefaultInLocal && f.id === defaultLibraryFolder(folderSet).id))
    : [];

  const homeBlocks: Record<HomeBlockId, React.ReactNode> = {
    downloaded: device && (deviceBlocks.downloaded || offlineStart) ? (
      <section className="space-y-4">
        <HomeSectionHeader title={t('common.onTheDevice')} actionLabel={t('common.all')} onAction={device.onGoDownloaded} />
        <HomeBookPreview
          books={downloadedHome}
          maxRows={2}
          viewMode={viewMode}
          serverConfig={serverConfig}
          storageDirectory={storageDirectory}
          readingProgressByBookId={readingProgressByBookId}
          downloadedBookIds={downloadedBookIds}
          readIds={readIds}
          onBookClick={onOpenBook}
          onBookLongPress={onBookLongPress}
          emptyLabel={t('homeTab.noDownloadedBooks')}
        />
      </section>
    ) : null,
    folders: device && deviceBlocks.folders ? (
      <section className="space-y-4">
        <HomeSectionHeader title={t('libraryCollections.folders')} actionLabel={t('common.all')} onAction={device.onGoFolders} />
        {homeFolders.length ? (
          <FolderCells
            viewMode={viewMode}
            items={homeFolders.map((f) => ({ key: f.id, label: f.label, onClick: () => device.onOpenFolder(f.id) }))}
          />
        ) : (
          <p className={`${textStyles.caption} ${theme.textMuted} py-2`}>{t('homeTab.noFolders')}</p>
        )}
      </section>
    ) : null,
    continue: (
    <>
      <div className={sideRecent.length > 0 ? 'grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-10 items-start' : ''}>
      {hero && heroBook && heroAction ? (
        <section
          className={`inpx-hero-card relative flex w-full min-w-0 max-w-full items-center gap-5 min-[400px]:gap-6 pb-6`}
          aria-label={t('homeTab.continueReading', { hero: displayBookTitle(hero) })}
        >
          <button
            type="button"
            className={`w-[36%] max-w-[8.125rem] min-[600px]:max-w-[9.5rem] shrink-0 select-none touch-manipulation ${theme.focusRing} ${motion.press} disabled:opacity-70`}
            disabled={heroAction.disabled}
            aria-label={`${heroAction.kind === 'reread' ? t('homeTab.readAgain') : heroAction.label}: ${displayBookTitle(hero)}`}
            {...heroPress}
          >
            <span className="book-cover w-full">
              <span className="book-cover-inner">
                <BookCover
                  bookId={hero.id}
                  serverConfig={serverConfig}
                  storageDirectory={storageDirectory}
                  variant="full"
                  title={bookTitleWithoutVolume(hero)}
                  className="absolute inset-0 w-full h-full object-cover"
                />
                {heroFinished ? <ReadMark /> : null}
              </span>
              {Number(heroBook.rating) > 0 ? <CoverRatingBadge rating={Number(heroBook.rating)} coverWidthPx={128} /> : null}
            </span>
          </button>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-start justify-between gap-2">
              <p className={`${textStyles.microCaps} ${theme.accentText}`}>{t('common.continueReading')}</p>
              {onBookLongPress ? (
                <IconButton
                  label={t('common.moreActions')}
                  className="-my-3 -mr-3 shrink-0"
                  onClick={() => onBookLongPress(heroBook, { fromReading: true })}
                >
                  <MoreVertical className="w-5 h-5" aria-hidden />
                </IconButton>
              ) : null}
            </div>
            <h3 className={`mt-1.5 ${textStyles.bookTitleHero} line-clamp-2 ${theme.text}`}>
              {bookTitleWithoutVolume(hero)}
            </h3>
            {hero.authorsDisplay ? (
              <p className={`mt-1 ${textStyles.caption} ${theme.textMuted} line-clamp-1`}>{hero.authorsDisplay}</p>
            ) : null}
            {heroSeriesName ? (
              <p className={`${textStyles.caption} ${theme.textMuted} line-clamp-1`}>
                {heroSeriesName}{heroVolume ? t('homeTab.vol', { heroVolume }) : ''}
              </p>
            ) : null}
            <div className="mt-auto pt-4 space-y-4">
              {heroAction.kind === 'downloading' ? (
                <div className="flex w-full items-center gap-2">
                  <div
                    className="flex-1 min-w-0 h-1 rounded-full bg-[var(--app-progress-track,var(--app-border))] overflow-hidden"
                    role="progressbar"
                    aria-valuenow={Math.round(heroDownloadProgress)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={t('common.downloadProgress')}
                  >
                    <div
                      className={`h-full ${theme.progress}`}
                      style={{ width: `${Math.max(4, heroDownloadProgress)}%` }}
                    />
                  </div>
                  <span className={`shrink-0 ${textStyles.microBold} tabular-nums ${theme.textMuted}`}>
                    {Math.round(heroDownloadProgress)}%
                  </span>
                </div>
              ) : (
                <ReadProgressBar value={heroProgress} showLabel className="w-full" />
              )}
              <button
                type="button"
                disabled={heroAction.disabled}
                onClick={handleHeroTap}
                className={`w-full min-h-12 px-2 ${radii.button} text-sm font-semibold justify-center inline-flex items-center gap-2 ${theme.accentBg} disabled:opacity-60 ${motion.press} ${theme.focusRing}`}
              >
                <HeroActionIcon kind={heroAction.kind} />
                {heroAction.kind === 'reread' ? t('homeTab.readAgain') : heroAction.label}
              </button>
            </div>
          </div>
        </section>
      ) : offlineStart ? null : (
        <EmptyState
          icon={BookOpen}
          title={t('homeTab.startReading')}
          description={
            isOnline
              ? t('homeTab.openTheCatalogAndPick')
              : t('homeTab.connectAServerToSearch')
          }
          actionLabel={
            isOnline
              ? onGoCatalog
                ? t('homeTab.openTheCatalog')
                : undefined
              : onGoProfile
                ? t('homeTab.connectAServer')
                : undefined
          }
          onAction={isOnline ? onGoCatalog : onGoProfile}
          actionVariant="primary"
        />
      )}
      {sideRecent.length > 0 ? (
        <section className="pt-3" aria-label={t('homeTab.alsoReading')}>
          <p className={`${textStyles.microBold} ${theme.textMuted} mb-1`}>{t('homeTab.alsoReading')}</p>
          {sideRecent.map((book) => (
            <SideRecentBook
              key={book.id}
              book={book}
              progress={readingProgressByBookId[book.id] ?? book.readProgress ?? 0}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              onOpen={() => onOpenBook(book)}
              onLongPress={onBookLongPress ? () => onBookLongPress(book, { fromReading: true }) : undefined}
            />
          ))}
        </section>
      ) : null}
      </div>
    </>
    ),
    recent: (
    <>
      {moreRecent.length > 0 ? (
        <section className="space-y-4">
          <HomeSectionHeader title={t('common.recentlyRead')} />
          <HomeBookPreview
            books={moreRecent}
            maxRows={2}
            viewMode={viewMode}
            serverConfig={serverConfig}
            storageDirectory={storageDirectory}
            readingProgressByBookId={readingProgressByBookId}
            downloadedBookIds={downloadedBookIds}
            readIds={readIds}
            onBookClick={onOpenBook}
            onBookLongPress={onBookLongPress ? (book) => onBookLongPress(book, { fromReading: true }) : undefined}
          />
        </section>
      ) : null}
    </>
    ),
    novinki: (
    <>
      {isOnline && showNovinki && (recentLoading || recentError || recentServer.length > 0) && (
        <section className="space-y-4">
          <HomeSectionHeader
            title={recentMode === 'fav' ? t('homeTab.newFromYourAuthors') : t('common.newBooks')}
            actionLabel={recentMode === 'fav' ? t('homeTab.allNewBooks') : t('common.all')}
            onAction={() => setSectionView('recent')}
          />
          {recentError && !recentLoading ? (
            <EmptyState
              compact
              tone="error"
              icon={AlertCircle}
              title={t('homeTab.couldNotLoadNewBooks')}
              description={t('common.checkTheConnectionToThe')}
              actionLabel={t('common.retry')}
              actionVariant="secondary"
              onAction={() => setSectionKey((k) => k + 1)}
            />
          ) : (
            <HomeBookPreview
              books={visibleRecent}
              viewMode={viewMode}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              readingProgressByBookId={readingProgressByBookId}
              downloadedBookIds={downloadedBookIds}
              readIds={readIds}
              loading={recentLoading}
              onBookClick={handleCatalogBookTap}
              onBookLongPress={onBookLongPress}
              emptyLabel={
                recentMode === 'fav' && recentServer.length > 0
                  ? t('homeTab.noNewBooksFromAuthors')
                  : t('homeTab.noNewBooksYet')
              }
            />
          )}
        </section>
      )}
    </>
    ),
    recommended: (
    <>
      {isOnline && (recLoading || recError || recPending || recommended.length > 0) && (
        <section className="space-y-4">
          <HomeSectionHeader title={t('common.recommendations')} actionLabel={t('common.all')} onAction={() => setSectionView('recommended')} />
          {recError && !recLoading ? (
            <EmptyState
              compact
              tone="error"
              icon={AlertCircle}
              title={t('homeTab.couldNotLoadRecommendations')}
              description={t('common.checkTheConnectionToThe')}
              actionLabel={t('common.retry')}
              actionVariant="secondary"
              onAction={() => setSectionKey((k) => k + 1)}
            />
          ) : (
            <HomeBookPreview
              books={recommended}
              viewMode={viewMode}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              readingProgressByBookId={readingProgressByBookId}
              downloadedBookIds={downloadedBookIds}
              readIds={readIds}
              loading={recLoading}
              onBookClick={handleCatalogBookTap}
              onBookLongPress={onBookLongPress}
              emptyLabel={recPending ? t('homeTab.recommendationsAreBeingPrepared') : t('homeTab.nothingToSuggestYetRead')}
            />
          )}
        </section>
      )}
    </>
    ),
    following: (
    <>
      {isOnline && following.length > 0 && (
        <section className="space-y-4">
          <HomeSectionHeader title={t('common.newFromFavorites')} actionLabel={t('common.all')} onAction={() => setSectionView('following')} />
          <HomeBookPreview
            books={following}
            viewMode={viewMode}
            serverConfig={serverConfig}
            storageDirectory={storageDirectory}
            readingProgressByBookId={readingProgressByBookId}
            downloadedBookIds={downloadedBookIds}
            readIds={readIds}
            onBookClick={handleCatalogBookTap}
            onBookLongPress={onBookLongPress}
          />
        </section>
      )}
    </>
    ),
    shelves: (
    <>
      {isOnline && showShelves && renderPinnedShelves(orderShelves(homeShelves.filter((shelf) => shelf.ref.kind !== 'collection'), homeLayout.shelfOrder))}
    </>
    ),
    collections: (
    <>
      {isOnline && showCollections && renderPinnedShelves(homeShelves.filter((shelf) => shelf.ref.kind === 'collection'))}
    </>
    ),
  };

  function renderPinnedShelves(list: typeof homeShelves) {
    return list.map((shelf) => (
        <section key={shelf.key} className="space-y-4">
          <HomeSectionHeader
            title={shelf.ref.title}
            actionLabel={t('common.all')}
            onAction={() => setOpenShelf(shelf.ref)}
            onUnpin={onUnpinShelf ? () => onUnpinShelf(shelf.ref) : undefined}
          />
          <HomeBookPreview
            books={shelf.books}
            viewMode={viewMode}
            serverConfig={serverConfig}
            storageDirectory={storageDirectory}
            readingProgressByBookId={readingProgressByBookId}
            downloadedBookIds={downloadedBookIds}
            readIds={readIds}
            onBookClick={handleCatalogBookTap}
            onBookLongPress={onBookLongPress}
          />
        </section>
    ));
  }

  const scrollInner = (
    <>
      {/* Launcher mode: the same blocks and order as the app home. */}
      {/* Device blocks («Скачанные», «Папки») come right after «Продолжить чтение» (or first when it is hidden). */}
      {homeLayout.order
        .filter((id) => isHomeSectionVisible(homeLayout, id))
        .flatMap((id, index, visible): HomeBlockId[] => {
          const device: HomeBlockId[] = ['downloaded', 'folders'];
          if (id === 'continue') return ['continue', ...device];
          if (index === 0 && !visible.includes('continue')) return [...device, id];
          return [id];
        })
        .concat(homeLayout.order.some((id) => isHomeSectionVisible(homeLayout, id)) ? [] : ['downloaded', 'folders'])
        .map((id) => <React.Fragment key={id}>{homeBlocks[id]}</React.Fragment>)}
      {isOnline && hero && onGoCatalog && showNovinki && !recentLoading && !recentError && !recentServer.length && (
        <button type="button" onClick={onGoCatalog}
          className={`flex min-h-12 w-full items-center justify-between border-y ${theme.divider} ${textStyles.bodyBold} ${theme.focusRing}`}>
          {t('common.allBooks')}
          <ChevronRight className="w-5 h-5" aria-hidden />
        </button>
      )}
    </>
  );

  return (
    <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
      {pullRefresh.indicator}
      <div ref={scrollRef} {...pullRefresh.bind} className="flex-1 min-h-0 overflow-y-auto inpx-page-scroll px-5 py-5 min-[600px]:px-8">
        <div className={`mx-auto w-full max-w-[60rem] ${spacing.shelfY}`}>{scrollInner}</div>
      </div>
    </div>
  );
}
