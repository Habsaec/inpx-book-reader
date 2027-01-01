import React from 'react';
import { ChevronRight, Users } from 'lucide-react';
import { theme } from '../lib/appTheme';
import type { InpxProfile, YearReviewHistoryBook } from '../lib/inpxClient';
import { ServerConfig } from '../types';
import SyncSettingsTab from './SyncSettingsTab';
import type { AppAppearance, AppColorSource } from '../lib/serverTheme';
import type { EinkModePref } from '../lib/einkMode';
import type { StorageDirectory } from '../lib/storageDirectory';
import { textStyles, semantic, radii, motion } from '../ui/tokens';
import type { LibrarySeg } from './mybooks/LibraryCollections';
import ProfileYearReview from './ProfileYearReview';
import AccountSwitcherSheet from './AccountSwitcherSheet';
import { listSavedAccounts, rememberAccount } from '../lib/accounts';
import { clearServerCredentials } from '../lib/secureServerConfig';
import { getLocale, t } from '../i18n';
import { formatServerDate, parseServerDate } from '../lib/serverDate';
import { displayAuthorName, fetchDownloadedBooks, fetchSentBooks, type YearReview } from '../lib/inpxClient';
import Button from '../ui/Button';

function SentBooks({ config, count, onOpenBook }: {
  config: ServerConfig; count: number; onOpenBook: (book: YearReviewHistoryBook) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const [sentPage, setSentPage] = React.useState(1);
  const [sent, setSent] = React.useState<YearReview['sent']>();
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    // Collapsed by default: the count comes from the year review, so the history page is
    // requested only when the user opens it.
    if (!expanded) return;
    let active = true;
    setError('');
    setSent(undefined);
    fetchSentBooks(config, sentPage).then(result => {
      if (!active) return;
      if (result) setSent(result);
      else setError(t('inpxClient.theServerReturnedAnInvalid'));
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [config, sentPage, count, expanded]);

  return <li>
    <button type="button" disabled={!expanded && !error && !count} aria-expanded={expanded}
      className={`w-full min-h-12 px-4 py-3 flex items-center justify-between gap-3 text-left border-t ${theme.divider} ${theme.rowPress} ${theme.focusRing}`}
      onClick={() => setExpanded(!expanded)}>
      <span className={`${textStyles.body} ${theme.textMuted}`}>{t('yearReview.sent')}</span>
      <span className="inline-flex items-center gap-1.5 font-semibold">{sent?.count ?? count}<ChevronRight className={expanded ? 'size-4 rotate-90' : 'size-4'} aria-hidden /></span>
    </button>
    {expanded && <div className="px-4 pb-2">
      {error || (!sent ? t('common.loading') : <>
            {sent.items.map(book => (
              <button type="button" key={book.id} onClick={() => onOpenBook(book)}
                className="block w-full text-left py-3 border-t border-[var(--app-border)] break-words">
                <strong>{book.title}</strong>
                <span className={`block text-sm ${theme.textMuted}`}>
                  {[book.authors.split(':').filter(Boolean).map(a => displayAuthorName(a)).join(', '), book.series, book.format.toUpperCase(), formatServerDate(book.sentAt, getLocale())].filter(Boolean).join(' · ')}
                </span>
              </button>
            ))}
            {sent.pages > 1 && <div className="flex items-center justify-between">
              <Button variant="ghost" disabled={sent.page <= 1} onClick={() => setSentPage(sent.page - 1)}>{t('readerMail.prev')}</Button>
              {sent.page} / {sent.pages}
              <Button variant="ghost" disabled={sent.page >= sent.pages} onClick={() => setSentPage(sent.page + 1)}>{t('readerMail.next')}</Button>
            </div>}
      </>)}
    </div>}
  </li>;
}

/** Same expandable history as «Отправлено на ридер», but for the server download log. */
function DownloadedBooks({ config, count, onOpenBook }: {
  config: ServerConfig; count: number; onOpenBook: (book: YearReviewHistoryBook) => void;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const [downloadedPage, setDownloadedPage] = React.useState(1);
  const [downloaded, setDownloaded] = React.useState<YearReview['downloaded']>();
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    if (!expanded) return;
    let active = true;
    setError('');
    setDownloaded(undefined);
    fetchDownloadedBooks(config, downloadedPage).then(result => {
      if (!active) return;
      if (result) setDownloaded(result);
      else setError(t('inpxClient.theServerReturnedAnInvalid'));
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [config, downloadedPage, count, expanded]);

  return <li>
    <button type="button" disabled={!expanded && !error && !count} aria-expanded={expanded}
      className={`w-full min-h-12 px-4 py-3 flex items-center justify-between gap-3 text-left border-t ${theme.divider} ${theme.rowPress} ${theme.focusRing}`}
      onClick={() => setExpanded(!expanded)}>
      <span className={`${textStyles.body} ${theme.textMuted}`}>{t('yearReview.downloaded')}</span>
      <span className="inline-flex items-center gap-1.5 font-semibold">{downloaded?.count ?? count}<ChevronRight className={expanded ? 'size-4 rotate-90' : 'size-4'} aria-hidden /></span>
    </button>
    {expanded && <div className="px-4 pb-2">
      {error || (!downloaded ? t('common.loading') : <>
        {downloaded.items.map(book => (
          <button type="button" key={book.id} onClick={() => onOpenBook(book)}
            className="block w-full text-left py-3 border-t border-[var(--app-border)] break-words">
            <strong>{book.title}</strong>
            <span className={`block text-sm ${theme.textMuted}`}>
              {[book.authors.split(':').filter(Boolean).map(a => displayAuthorName(a)).join(', '), book.series, book.format.toUpperCase(), formatServerDate(book.downloadedAt, getLocale())].filter(Boolean).join(' · ')}
            </span>
          </button>
        ))}
        {downloaded.pages > 1 && <div className="flex items-center justify-between">
          <Button variant="ghost" disabled={downloaded.page <= 1} onClick={() => setDownloadedPage(downloaded.page - 1)}>{t('readerMail.prev')}</Button>
          {downloaded.page} / {downloaded.pages}
          <Button variant="ghost" disabled={downloaded.page >= downloaded.pages} onClick={() => setDownloadedPage(downloaded.page + 1)}>{t('readerMail.next')}</Button>
        </div>}
      </>)}
    </div>}
  </li>;
}

interface ProfileScreenProps {
  profile: InpxProfile | null;
  loading: boolean;
  error: string;
  isOnline: boolean;
  serverConfig: ServerConfig;
  onChangeServerConfig: (config: Partial<ServerConfig>) => void;
  onTestConnection: (draft?: Pick<ServerConfig, 'url' | 'username' | 'password'>) => void;
  onPairingLogin: (result: {
    url: string;
    username: string;
    deviceToken: string;
    deviceTokenId: string;
  }) => void;
  onForgetServer?: () => void;
  connectionError?: string | null;
  storageDirectory: StorageDirectory | null;
  onChangeStorageDirectory: (dir: StorageDirectory | null) => void;
  appearance: AppAppearance;
  onChangeAppearance: (mode: AppAppearance) => void;
  colorSource: AppColorSource;
  onChangeColorSource: (source: AppColorSource) => void;
  isAppDark: boolean;
  einkMode: EinkModePref;
  onChangeEinkMode: (mode: EinkModePref) => void;
  einkDetected: boolean;
  localBookCount?: number;
  localInProgressCount?: number;
  connectionFocusEpoch?: number;
  updateFocusEpoch?: number;
  isTabActive?: boolean;
  rootEpoch?: number;
  /** Stat tiles open the matching «Мои книги» collection. */
  onOpenLibrary?: (seg: LibrarySeg) => void;
  onOpenBook: (book: YearReviewHistoryBook) => void;
  onOpenAuthor: (name: string) => void;
  onOpenGenre: (code: string) => void;
  onOpenSeries: (name: string) => void;
  onAuthExpired?: () => void;
}

const MEMBER_MONTHS = [
  t('profileScreen.january'), t('profileScreen.february'), t('profileScreen.march'), t('profileScreen.april'), t('profileScreen.may'), t('profileScreen.june'),
  t('profileScreen.july'), t('profileScreen.august'), t('profileScreen.september'), t('profileScreen.october'), t('profileScreen.november'), t('profileScreen.december'),
];

/** Service logins read as a role, not as a name. */
const SERVICE_LOGINS = new Set(['admin', 'administrator', 'root', 'user', 'guest']);

function displayName(username: string, role?: string): string {
  if (!username) return '';
  if (SERVICE_LOGINS.has(username.toLowerCase())) return role === 'admin' ? t('profileScreen.administrator') : t('profileScreen.reader');
  return username;
}

/** One or two letters for the avatar: «Иван Петров» → «ИП», «habsaec» → «H». */
function initialsOf(name: string): string {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : name.charAt(0);
  return letters.toUpperCase();
}

function memberSince(createdAt: string | null | undefined): string {
  const parsed = parseServerDate(createdAt);
  if (!parsed) return '';
  const month = MEMBER_MONTHS[parsed.getMonth()];
  return month ? t('profileScreen.inTheLibrarySince', { month, parsed: parsed.getFullYear() }) : '';
}

export default function ProfileScreen({
  profile,
  loading,
  error,
  isOnline,
  serverConfig,
  onChangeServerConfig,
  onTestConnection,
  onPairingLogin,
  onForgetServer,
  connectionError,
  storageDirectory,
  onChangeStorageDirectory,
  appearance,
  onChangeAppearance,
  colorSource,
  onChangeColorSource,
  isAppDark,
  einkMode,
  onChangeEinkMode,
  einkDetected,
  localBookCount = 0,
  localInProgressCount = 0,
  connectionFocusEpoch = 0,
  updateFocusEpoch = 0,
  isTabActive = true,
  rootEpoch = 0,
  onOpenLibrary,
  onOpenBook,
  onOpenAuthor,
  onOpenGenre,
  onOpenSeries,
  onAuthExpired,
}: ProfileScreenProps) {
  const username = profile?.user?.username?.trim() || serverConfig.username?.trim() || '';
  const name = displayName(username, profile?.user?.role);
  const initial = name ? initialsOf(name) : '';
  const nameIsRole = Boolean(name && name !== username);
  const stats = profile?.userStats;
  const since = memberSince(stats?.createdAt);
  const readingCount = stats ? stats.readingCount : localInProgressCount;
  const statusNote = serverConfig.connectionStatus === 'testing'
    ? t('profileScreen.connectingToTheServer')
    : !isOnline
      ? t('profileScreen.offlineLocalSettingsAreAvailable')
      : '';
  const [statsOpen, setStatsOpen] = React.useState(false);
  const [accountsOpen, setAccountsOpen] = React.useState(false);
  /** Scrolls to the login form after «Добавить пользователя». */
  const [loginFocusEpoch, setLoginFocusEpoch] = React.useState(0);
  const handleAddAccount = async () => {
    setAccountsOpen(false);
    const snapshot = serverConfig;
    await rememberAccount(snapshot).catch(() => undefined);
    onChangeServerConfig({ username: '', password: '', deviceToken: '', deviceTokenId: '', connectionStatus: 'disconnected' });
    // No revoke: the saved account keeps its device token for switching back.
    await clearServerCredentials({ ...snapshot, deviceTokenId: '' }).catch(() => undefined);
    setLoginFocusEpoch((n) => n + 1);
  };
  const statTiles: Array<{ label: string; value: number; seg: LibrarySeg }> = [
    { label: t('common.onTheDevice'), value: localBookCount, seg: 'downloaded' },
    // The server count is the «Читаю» list; offline only the device list (sorted by last read) is there.
    { label: t('profileScreen.reading'), value: readingCount, seg: stats ? 'reading' : 'downloaded' },
    ...(stats ? [{ label: t('common.read'), value: stats.readBooksCount, seg: 'read' as const }] : []),
  ];
  const statRows: Array<{ label: string; value: number; seg: LibrarySeg }> = stats
    ? [
        { label: t('common.bookmarks'), value: stats.readerBookmarksCount, seg: 'bookmarks' },
        { label: t('common.notes'), value: stats.readerAnnotationsCount, seg: 'notes' },
        { label: t('common.shelves'), value: stats.shelvesCount + (stats.smartShelvesCount ?? 0), seg: 'shelves' },
        { label: t('common.authors'), value: stats.favoriteAuthorsCount, seg: 'favorites' },
        { label: t('common.seriesPlural'), value: stats.favoriteSeriesCount, seg: 'favorites' },
        ...(stats.ratedCount != null ? [{ label: t('common.myRatings'), value: stats.ratedCount, seg: 'rated' as const }] : []),
      ]
    : [];

  const profileHeader = (
    <div>
      <div className="flex items-center gap-3">
        {initial ? (
          <span
            className="size-14 shrink-0 rounded-full inline-flex items-center justify-center font-serif text-[1.625rem] font-semibold bg-[var(--app-accent-soft)] text-[var(--app-accent)]"
            aria-hidden
          >
            {initial}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          {name ? (
            <p className={`font-serif text-xl leading-6 font-semibold ${theme.text} [overflow-wrap:anywhere]`}>{name}</p>
          ) : null}
          {nameIsRole ? (
            <p className={`${textStyles.caption} ${theme.textMuted} [overflow-wrap:anywhere]`}>{t('common.login')} {username}</p>
          ) : profile?.user?.role === 'admin' ? (
            <p className={`${textStyles.caption} ${theme.textMuted}`}>{t('profileScreen.administrator')}</p>
          ) : null}
          {since ? (
            <p className={`${textStyles.caption} ${theme.textMuted}`}>{since}</p>
          ) : null}
          {statusNote ? (
            <p className={`${textStyles.caption} ${theme.textMuted}`}>{statusNote}</p>
          ) : null}
        </div>
        {username || listSavedAccounts().length > 0 ? (
          <button
            type="button"
            onClick={() => setAccountsOpen(true)}
            aria-haspopup="dialog"
            className={`shrink-0 min-h-12 px-3 inline-flex items-center gap-1.5 ${radii.button} ${textStyles.captionBold} ${theme.chip} ${theme.chipHover} ${theme.focusRing} ${motion.press}`}
          >
            <Users className="w-4 h-4" aria-hidden />
            {t('profileScreen.change')}
          </button>
        ) : null}
      </div>
      <ul
        className="mt-5 grid gap-3"
        // As many columns as tiles: two tiles (no server stats yet) must not leave a hole.
        style={{ gridTemplateColumns: `repeat(${statTiles.length}, minmax(0, 1fr))` }}
      >
        {statTiles.map((tile) => (
          <li key={tile.label}>
            <button
              type="button"
              disabled={!onOpenLibrary}
              onClick={() => onOpenLibrary?.(tile.seg)}
              className={`w-full h-full p-3 text-left ${radii.lg} ${theme.card} ${theme.rowPress} ${theme.focusRing} ${motion.press}`}
            >
              <span className={`block ${textStyles.statNumber} ${theme.text}`}>{tile.value}</span>
              <span className={`block ${textStyles.caption} ${theme.textMuted} leading-tight`}>{tile.label}</span>
            </button>
          </li>
        ))}
      </ul>
      {statRows.length ? (
        <div className={`mt-3 overflow-hidden ${radii.lg} ${theme.card}`}>
          <button
            type="button"
            className={`w-full min-h-12 px-4 py-3 flex items-center justify-between text-left ${theme.rowPress} ${theme.focusRing} ${motion.press}`}
            aria-expanded={statsOpen}
            onClick={() => setStatsOpen((open) => !open)}
          >
            <span className={`${textStyles.bodyBold} ${theme.text}`}>{t('profileScreen.statistics')}</span>
            <ChevronRight
              className={`w-4 h-4 shrink-0 transition-transform duration-300 ease-out ${statsOpen ? 'rotate-90' : ''} ${theme.textMuted}`}
              aria-hidden
            />
          </button>
          <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${statsOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
            <div className="min-h-0 overflow-hidden">
              <ul key={JSON.stringify([serverConfig.url, username])} aria-label={t('profileScreen.statistics')}
                inert={!statsOpen} aria-hidden={!statsOpen}>
                {statRows.map((row) => (
                  <li key={row.label}>
                    <button
                      type="button"
                      disabled={!onOpenLibrary}
                      onClick={() => onOpenLibrary?.(row.seg)}
                      className={`w-full min-h-12 px-4 py-3 flex items-center justify-between gap-3 text-left border-t ${theme.divider} ${theme.rowPress} ${theme.focusRing}`}
                    >
                      <span className={`${textStyles.body} ${theme.textMuted}`}>{row.label}</span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`tabular-nums ${textStyles.bodyBold} ${theme.text}`}>{row.value}</span>
                        <ChevronRight className={`w-4 h-4 ${theme.textMuted}`} aria-hidden />
                      </span>
                    </button>
                  </li>
                ))}
                {statsOpen && isOnline && stats?.sentCount != null && (
                  <SentBooks config={serverConfig} count={stats.sentCount} onOpenBook={onOpenBook} />
                )}
                {statsOpen && isOnline && stats?.downloadedCount != null && (
                  <DownloadedBooks config={serverConfig} count={stats.downloadedCount} onOpenBook={onOpenBook} />
                )}
              </ul>
            </div>
          </div>
        </div>
      ) : null}
      {stats?.readingTime && stats.readingTime.totalSeconds >= 60 ? (() => {
        const fmtDur = (sec: number) => {
          const mins = Math.max(1, Math.round(sec / 60));
          const h = Math.floor(mins / 60);
          const m = mins % 60;
          if (h > 0 && m > 0) return t('profileScreen.readingTime.hm', { h, m });
          if (h > 0) return t('profileScreen.readingTime.h', { h });
          return t('profileScreen.readingTime.m', { m });
        };
        const rt = stats.readingTime;
        return (
          <div className={`mt-4 rounded-2xl ${theme.cardSecondary} px-4 py-3`}>
            <p className={`${textStyles.caption} ${theme.textMuted} mb-2`}>{t('profileScreen.readingTime.title')}</p>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div>
                <p className={`${textStyles.sectionLabel} ${theme.text}`}>{fmtDur(rt.totalSeconds)}</p>
                <p className={`${textStyles.caption} ${theme.textMuted}`}>{t('profileScreen.readingTime.total')}</p>
              </div>
              <div>
                <p className={`${textStyles.sectionLabel} ${theme.text}`}>{rt.weekSeconds >= 60 ? fmtDur(rt.weekSeconds) : '—'}</p>
                <p className={`${textStyles.caption} ${theme.textMuted}`}>{t('profileScreen.readingTime.week')}</p>
              </div>
              <div>
                <p className={`${textStyles.sectionLabel} ${theme.text}`}>{rt.currentStreakDays}</p>
                <p className={`${textStyles.caption} ${theme.textMuted}`}>{t('profileScreen.readingTime.streak')}</p>
              </div>
            </div>
          </div>
        );
      })() : null}
      {stats && isOnline ? (
        <ProfileYearReview
          serverConfig={serverConfig}
          storageDirectory={storageDirectory}
          refreshKey={(isTabActive ? 1 : 0) + rootEpoch * 2 + (stats.readBooksCount || 0) * 1000}
          onAuthExpired={onAuthExpired}
          onOpenBook={onOpenBook}
          onOpenAuthor={onOpenAuthor}
          onOpenGenre={onOpenGenre}
          onOpenSeries={onOpenSeries}
          onOpenRead={onOpenLibrary && (() => onOpenLibrary('read'))}
          onOpenReading={onOpenLibrary && (() => onOpenLibrary('reading'))}
        />
      ) : null}
      {error && isOnline && !loading ? (
        <p className={`mt-4 ${textStyles.caption} ${semantic.error}`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <SyncSettingsTab
        embedded
        scrollHeader={profileHeader}
        storageDirectory={storageDirectory}
        onChangeStorageDirectory={onChangeStorageDirectory}
        appearance={appearance}
        onChangeAppearance={onChangeAppearance}
        colorSource={colorSource}
        onChangeColorSource={onChangeColorSource}
        isAppDark={isAppDark}
        einkMode={einkMode}
        onChangeEinkMode={onChangeEinkMode}
        einkDetected={einkDetected}
        serverConfig={serverConfig}
        onChangeServerConfig={onChangeServerConfig}
        onTestConnection={onTestConnection}
        onPairingLogin={onPairingLogin}
        onForgetServer={onForgetServer}
        connectionError={connectionError}
        connectionFocusEpoch={connectionFocusEpoch + loginFocusEpoch}
        updateFocusEpoch={updateFocusEpoch}
        active={isTabActive}
        rootEpoch={rootEpoch}
      />
      <AccountSwitcherSheet
        open={accountsOpen}
        onClose={() => setAccountsOpen(false)}
        serverConfig={serverConfig}
        onAddAccount={() => void handleAddAccount()}
      />
    </div>
  );
}
