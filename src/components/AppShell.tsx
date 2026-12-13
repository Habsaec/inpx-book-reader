import React from 'react';
import { ChevronLeft, Home, Library, BookOpen, User, Search, X, Grid3x3 } from 'lucide-react';
import { motion, useMotionValue, useTransform } from 'motion/react';
import { theme } from '../lib/appTheme';
import { motion as motionTokens, textStyles, radii } from '../ui/tokens';
import { useCalmMotion } from '../hooks/useCalmMotion';
import { useFollowSpring } from '../ui/useFollowSpring';
import { useBackHandler } from '../hooks/useBackHandler';
import { impactLight } from '../lib/haptics';
import DownloadQueueWidget from './DownloadQueueWidget';
import HomeSearchBar from './HomeSearchBar';
import { PageTitleProvider, usePageTitleTop, useShellSearchOpener } from '../ui/pageTitle';
import type { ServerConfig } from '../types';
import { t } from '../i18n';

/** Internal ids kept for wiring; labels are storefront-style. */
export type AppTab = 'home' | 'catalog' | 'library' | 'profile';

const TABS = [
  { id: 'home' as const, label: t('common.home'), icon: Home },
  { id: 'catalog' as const, label: t('common.catalog'), icon: Library },
  { id: 'library' as const, label: t('appShell.myBooks'), icon: BookOpen },
  { id: 'profile' as const, label: t('appShell.profile'), icon: User },
] as const;

interface AppShellProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  siteName: string;
  logoSrc: string | null;
  isOnline: boolean;
  /** No longer drawn (the offline banner is gone); kept so callers need no change. */
  isVerifyingConnection: boolean;
  onOpenConnectionSettings?: () => void;
  onOpenQueue?: () => void;
  serverConfig: ServerConfig;
  onSearchDownloads?: () => void;
  onSearchSubmit: (query: string) => void;
  onSearchAuthor: (name: string) => void;
  onSearchSeries: (name: string) => void;
  onSearchBook: (book: { id: string; title: string; authors?: string; authorsDisplay?: string }) => void;
  /**
   * «Домашний экран»: the Profile tab becomes «Приложения» (Profile is opened from the apps list).
   * `appsOpen` highlights that tab while the list — or Profile reached from it — is shown.
   */
  launcherTabs?: { appsOpen: boolean; onOpenApps: () => void } | null;
  children: React.ReactNode;
}

const LAUNCHER_APPS_TAB = { id: 'apps' as const, label: t('launcherHome.apps'), icon: Grid3x3 };

export default function AppShell(props: AppShellProps) {
  return (
    <PageTitleProvider>
      <ShellFrame {...props} />
    </PageTitleProvider>
  );
}

function ShellFrame({
  activeTab,
  onTabChange,
  siteName,
  logoSrc,
  isOnline,
  onOpenQueue,
  serverConfig,
  onSearchDownloads,
  onSearchSubmit,
  onSearchAuthor,
  onSearchSeries,
  onSearchBook,
  launcherTabs = null,
  children,
}: AppShellProps) {
  const calm = useCalmMotion();
  const follow = useFollowSpring(calm);
  const headerRef = React.useRef<HTMLDivElement>(null);
  const tabRef = React.useRef<HTMLDivElement>(null);
  const [chrome, setChrome] = React.useState({ header: 64, tab: 72 });
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchField, setSearchField] = React.useState(false);
  const reveal = useMotionValue(0);
  const titleGrow = useTransform(reveal, (value) => 1 - value);
  const fieldGrow = useTransform(reveal, (value) => value);
  const searchOpenRef = React.useRef(false);
  const searchZoneRef = React.useRef<HTMLDivElement>(null);
  const searchToggleRef = React.useRef<HTMLButtonElement>(null);
  const pageTitle = usePageTitleTop();
  // No «Нет связи» banner: it hid during every reconnect attempt and slid back in, over and over;
  // offline, network blocks simply stay hidden and the catalog shows its own «Нет подключения».
  // Shell search looks up the server catalog — not offered where it would read as «search my books».
  // «Приложения» (launcher) has its own field that filters the apps: a catalog search there would mislead.
  const showSearch = (activeTab === 'home' || activeTab === 'catalog') && !launcherTabs?.appsOpen;
  const title = pageTitle?.title || (
    activeTab === 'home' ? siteName
      : activeTab === 'catalog' ? t('common.catalog')
        : activeTab === 'library' ? t('appShell.myBooks')
          : t('appShell.profile')
  );
  const onBack = pageTitle?.onBack ?? null;
  const inlineSearch = showSearch && !onBack;
  const toggleSearch = showSearch && !inlineSearch;

  React.useLayoutEffect(() => {
    const measure = () => {
      setChrome({
        header: headerRef.current?.offsetHeight ?? 64,
        tab: tabRef.current?.offsetHeight ?? 72,
      });
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (headerRef.current) ro?.observe(headerRef.current);
    if (tabRef.current) ro?.observe(tabRef.current);
    return () => ro?.disconnect();
  }, [searchOpen]);

  React.useLayoutEffect(() => {
    searchOpenRef.current = searchOpen;
    if (searchOpen) setSearchField(true);
    follow(reveal, searchOpen ? 1 : 0);
  }, [searchOpen, follow, reveal]);

  React.useEffect(() => {
    return reveal.on('change', (value) => {
      if (value < 0.02 && !searchOpenRef.current) setSearchField(false);
    });
  }, [reveal]);

  React.useEffect(() => {
    setSearchOpen(false);
  }, [activeTab]);

  // Scrolling down slides the header (and the bars pinned under it) out of view; scrolling up
  // or reaching the top brings it back. A transform, not a height change: pages keep their
  // top padding, so the content never jumps.
  const shellRef = React.useRef<HTMLDivElement>(null);
  const [chromeHidden, setChromeHidden] = React.useState(false);
  const lastScrollTop = React.useRef(new WeakMap<Element, number>());
  const scrollAccum = React.useRef(new WeakMap<Element, number>());
  React.useEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    const onScroll = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLElement) || !el.classList.contains('inpx-page-scroll')) return;
      const y = el.scrollTop;
      const last = lastScrollTop.current.get(el) ?? y;
      lastScrollTop.current.set(el, y);
      if (y <= chrome.header) {
        scrollAccum.current.set(el, 0);
        setChromeHidden(false);
        return;
      }
      const dy = y - last;
      if (dy === 0) return;
      const prevAcc = scrollAccum.current.get(el) ?? 0;
      const nextAcc = (prevAcc > 0 && dy < 0) || (prevAcc < 0 && dy > 0) ? dy : prevAcc + dy;
      if (nextAcc >= 28) {
        scrollAccum.current.set(el, 0);
        setChromeHidden(true);
      } else if (nextAcc <= -28) {
        scrollAccum.current.set(el, 0);
        setChromeHidden(false);
      } else {
        scrollAccum.current.set(el, nextAcc);
      }
    };
    root.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => root.removeEventListener('scroll', onScroll, { capture: true });
  }, [chrome.header]);
  const headerShift = chromeHidden && !searchOpen ? chrome.header : 0;
  React.useEffect(() => {
    setChromeHidden(false);
  }, [activeTab, pageTitle?.title]);

  React.useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (searchZoneRef.current?.contains(target)) return;
      if (searchToggleRef.current?.contains(target)) return;
      setSearchOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [searchOpen]);

  useShellSearchOpener(() => {
    if (!toggleSearch) return;
    setSearchField(true);
    setSearchOpen(true);
  });

  useBackHandler(() => {
    setSearchOpen(false);
    return true;
  }, searchOpen && showSearch);

  return (
    <div
      ref={shellRef}
      id="main-dashboard-tabs"
      className={`relative flex flex-col h-full min-h-0 flex-1 ${theme.bg} ${theme.text}`}
      style={{
        ['--app-header-offset' as string]: `${chrome.header}px`,
        ['--app-header-shift' as string]: `${-headerShift}px`,
        ['--app-tab-measured' as string]: `${chrome.tab}px`,
      }}
    >
      <div className="inpx-shell-body absolute inset-0 flex flex-col min-h-0">
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{children}</div>
      </div>

      <div
        ref={headerRef}
        id="dashboard-navbar"
        className="inpx-chrome inpx-chrome-top absolute top-0 inset-x-0 z-30 flex flex-col select-none"
      >
      <div className={`${onBack ? 'min-h-16' : 'min-h-[4.5rem]'} landscape:max-[500px]:min-h-12 flex items-center px-1`}>
        {onBack ? (
          <button
            type="button"
            aria-label={t('common.back')}
            onClick={onBack}
            className={`w-12 h-12 shrink-0 inline-flex items-center justify-center ${radii.md} ${theme.focusRing} ${motionTokens.press}`}
          >
            <ChevronLeft className="w-6 h-6" aria-hidden />
          </button>
        ) : (
          <div className="w-3 shrink-0" aria-hidden />
        )}
        <div className="flex flex-1 min-w-0 items-center pl-2 gap-2">
          {logoSrc && !onBack ? (
            <img
              src={logoSrc}
              alt=""
              className="w-8 h-8 shrink-0 rounded-lg object-cover"
            />
          ) : null}
          <motion.h1
            aria-hidden={searchOpen}
            className={`min-w-0 overflow-hidden truncate whitespace-nowrap ${
              onBack
                ? 'font-serif text-[1.1875rem] font-semibold'
                : 'font-serif text-[1.875rem] leading-[2.375rem] font-semibold tracking-[-0.01em]'
            } ${theme.text}`}
            style={{ flexGrow: titleGrow, flexBasis: 0 }}
          >
            {title}
          </motion.h1>
          {toggleSearch ? (
            <motion.div
              ref={searchZoneRef}
              className="inpx-search-clip relative min-w-0"
              style={{ flexGrow: fieldGrow, flexBasis: 0 }}
            >
              {searchField ? (
                <HomeSearchBar
                  serverConfig={serverConfig}
                  isOnline={isOnline}
                  inputId="shell-search"
                  initialQuery={pageTitle?.searchQuery}
                  autoFocus={searchOpen}
                  onDismiss={() => setSearchOpen(false)}
                  onSubmitSearch={onSearchSubmit}
                  onPickAuthor={onSearchAuthor}
                  onPickSeries={onSearchSeries}
                  onPickBook={onSearchBook}
                />
              ) : null}
            </motion.div>
          ) : null}
        </div>
        {toggleSearch ? (
          <button
            ref={searchToggleRef}
            type="button"
            aria-label={searchOpen ? t('appShell.closeSearch') : t('common.search')}
            onClick={() => {
              setSearchOpen((open) => {
                const next = !open;
                if (next) setSearchField(true);
                return next;
              });
            }}
            className={`w-12 h-12 shrink-0 inline-flex items-center justify-center ${radii.md} ${theme.focusRing} ${motionTokens.press}`}
          >
            {searchOpen ? <X className="w-5 h-5" aria-hidden /> : <Search className="w-5 h-5" aria-hidden />}
          </button>
        ) : (
          <div className="w-3 shrink-0" aria-hidden />
        )}
      </div>
      {inlineSearch && !isOnline && onSearchDownloads ? (
        <button type="button" onClick={onSearchDownloads}
          className={`mx-5 mb-3 min-h-12 flex items-center gap-3 px-4 ${theme.chip} ${radii.button} ${theme.focusRing}`}>
          <Search className="w-5 h-5" aria-hidden />
          {t('localBookFilter.findInMyBooks')}
        </button>
      ) : inlineSearch ? (
        <div className="relative px-5 pb-3 min-[600px]:px-8">
          <HomeSearchBar
            serverConfig={serverConfig}
            isOnline={isOnline}
            inputId={`${activeTab}-search`}
            onSubmitSearch={onSearchSubmit}
            onPickAuthor={onSearchAuthor}
            onPickSeries={onSearchSeries}
            onPickBook={onSearchBook}
          />
        </div>
      ) : null}

      <DownloadQueueWidget onOpenQueue={onOpenQueue} />
      </div>

      <div
        ref={tabRef}
        id="mobile-tab-navigation"
        className="inpx-chrome inpx-chrome-bottom absolute inset-x-0 bottom-0 z-30 px-2 pt-1.5 flex justify-around items-stretch select-none min-[600px]:justify-center min-[600px]:gap-4"
        style={{ paddingBottom: 'max(0.5rem, var(--safe-bottom))' }}
      >
        {(launcherTabs ? [...TABS.slice(0, 3), LAUNCHER_APPS_TAB] : TABS).map((tab) => {
          const Icon = tab.icon;
          const isActive = launcherTabs
            ? tab.id === 'apps'
              ? launcherTabs.appsOpen || activeTab === 'profile'
              : activeTab === tab.id && !launcherTabs.appsOpen
            : activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                impactLight();
                if (isActive && tab.id !== 'apps') {
                  setChromeHidden(false);
                  const scrollers = shellRef.current?.querySelectorAll<HTMLElement>('.inpx-page-scroll');
                  if (scrollers) {
                    for (const el of scrollers) {
                      if (el.offsetParent !== null && el.scrollTop > 0) {
                        el.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
                      }
                    }
                  }
                }
                if (tab.id === 'apps') launcherTabs?.onOpenApps();
                else onTabChange(tab.id);
              }}
              aria-label={tab.label}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-w-0 flex-1 min-h-14 py-1 min-[600px]:flex-none min-[600px]:w-32 ${theme.focusRing} ${motionTokens.press} ${
                isActive ? theme.tabActive : theme.tabInactive
              }`}
            >
              <span
                className={`inline-flex items-center justify-center w-14 h-8 ${radii.full} ${motionTokens.colors} ${
                  isActive ? 'bg-[var(--app-accent-soft)] text-[var(--app-accent)]' : ''
                }`}
              >
                <Icon
                  className="w-6 h-6"
                  strokeWidth={isActive ? 2.2 : 1.75}
                  aria-hidden
                />
              </span>
              <span className={`tab-label ${textStyles.tabLabel} truncate max-w-full ${isActive ? '' : 'font-medium'}`}>
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
