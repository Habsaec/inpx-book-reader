import React from 'react';
import { ExternalLink, RefreshCw, Star, ArrowLeftRight } from 'lucide-react';
import { theme } from '../../lib/appTheme';
import { textStyles, semantic, radii, motion as motionTokens } from '../../ui/tokens';
import Button from '../../ui/Button';
import { TextBlockSkeleton } from '../../ui/Skeleton';
import { ServerConfig } from '../../types';
import {
  fetchBookExternalReviews,
  isAuthError,
  linkBookExternalReviews,
  unlinkBookExternalReviews,
  type ExternalReviewSource,
  type FantlabCandidate,
  type FantlabResponse,
  type FantlabReviewItem,
  type FantlabWorkInfo,
} from '../../lib/inpxClient';
import { reviewAvatarHue, reviewInitials, type BookReviewItem } from '../../lib/bookReviews';
import { sanitizeHtml } from '../../lib/sanitizeHtml';
import { t } from '../../i18n';

interface FantlabReviewsSectionProps {
  bookId: string;
  serverConfig: ServerConfig;
  isAppDark: boolean;
  fantlabEnabled: boolean;
  litresEnabled: boolean;
  localReviewHtml?: string;
  localReviews?: BookReviewItem[];
  onAuthExpired?: () => void;
}

type TabKey = 'local' | ExternalReviewSource;

type Phase = 'idle' | 'loading' | 'linked' | 'candidates' | 'not_found' | 'error';

interface SourceState {
  phase: Phase;
  work: FantlabWorkInfo | null;
  reviews: FantlabReviewItem[];
  page: number;
  totalCount: number | null;
  hasMore: boolean;
  sort: 'rating' | 'date';
  candidates: FantlabCandidate[];
  loadingMore: boolean;
  busyAction: boolean;
  errorMsg: string;
  /** Next GET must return candidates without auto-saving a link (after «Change work»). */
  skipAutoLink: boolean;
}

function emptySourceState(): SourceState {
  return {
    phase: 'idle',
    work: null,
    reviews: [],
    page: 1,
    totalCount: null,
    hasMore: false,
    sort: 'rating',
    candidates: [],
    loadingMore: false,
    busyAction: false,
    errorMsg: '',
    skipAutoLink: false,
  };
}

function sourceLabel(source: ExternalReviewSource): string {
  return source === 'litres'
    ? t('bookDetailsSheet.fantlab.tabLitres')
    : t('bookDetailsSheet.fantlab.tabFantlab');
}

function formatRating(rating: number, scale?: number): string {
  const s = scale ?? 10;
  return `${s <= 5 ? rating.toFixed(1) : rating.toFixed(2)}/${s}`;
}

export default function FantlabReviewsSection({
  bookId,
  serverConfig,
  isAppDark,
  fantlabEnabled,
  litresEnabled,
  localReviewHtml = '',
  localReviews = [],
  onAuthExpired,
}: FantlabReviewsSectionProps) {
  const hasLocalReviews = Boolean(localReviewHtml.trim()) || localReviews.length > 0;
  const enabledTabs: TabKey[] = React.useMemo(() => {
    const list: TabKey[] = [];
    if (hasLocalReviews) list.push('local');
    if (fantlabEnabled) list.push('fantlab');
    if (litresEnabled) list.push('litres');
    return list;
  }, [hasLocalReviews, fantlabEnabled, litresEnabled]);

  const defaultTab: TabKey = hasLocalReviews ? 'local' : fantlabEnabled ? 'fantlab' : 'litres';

  const [isOpen, setIsOpen] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState<TabKey>(defaultTab);
  const [bySource, setBySource] = React.useState<Record<ExternalReviewSource, SourceState>>(() => ({
    fantlab: emptySourceState(),
    litres: emptySourceState(),
  }));

  const reqSeqRef = React.useRef<Record<ExternalReviewSource, number>>({ fantlab: 0, litres: 0 });
  const bySourceRef = React.useRef(bySource);
  bySourceRef.current = bySource;

  React.useEffect(() => {
    reqSeqRef.current.fantlab += 1;
    reqSeqRef.current.litres += 1;
    setIsOpen(false);
    setActiveTab(fantlabEnabled ? 'fantlab' : 'litres');
    setBySource({
      fantlab: emptySourceState(),
      litres: emptySourceState(),
    });
  }, [bookId, fantlabEnabled, litresEnabled]);

  const patchSource = React.useCallback(
    (source: ExternalReviewSource, updater: (prev: SourceState) => SourceState) => {
      setBySource((prev) => ({ ...prev, [source]: updater(prev[source]) }));
    },
    [],
  );

  const applyResponse = React.useCallback(
    (source: ExternalReviewSource, res: FantlabResponse, append: boolean) => {
      patchSource(source, (prev) => {
        if (res.status === 'linked') {
          return {
            ...prev,
            phase: 'linked',
            work: res.work,
            totalCount: res.reviews.totalCount ?? null,
            hasMore: res.reviews.hasMore,
            page: res.reviews.page,
            reviews: append ? [...prev.reviews, ...res.reviews.items] : res.reviews.items,
            candidates: [],
            errorMsg: '',
            sort: res.reviews.sort === 'date' ? 'date' : res.reviews.sort === 'rating' ? 'rating' : prev.sort,
            skipAutoLink: false,
          };
        }
        if (res.status === 'candidates') {
          return {
            ...prev,
            phase: 'candidates',
            work: null,
            reviews: [],
            candidates: res.candidates,
            errorMsg: '',
          };
        }
        return {
          ...prev,
          phase: 'not_found',
          work: null,
          reviews: [],
          candidates: [],
          errorMsg: '',
        };
      });
    },
    [patchSource],
  );

  const loadSource = React.useCallback(
    async (
      source: ExternalReviewSource,
      opts?: { nextPage?: number; nextSort?: 'rating' | 'date'; refresh?: boolean; append?: boolean; auto?: boolean },
    ) => {
      const seq = ++reqSeqRef.current[source];
      const current = bySourceRef.current[source];
      const targetPage = opts?.nextPage ?? 1;
      const targetSort = opts?.nextSort ?? current.sort;
      const append = Boolean(opts?.append);
      const autoLink = opts?.auto ?? !current.skipAutoLink;

      patchSource(source, (prev) => ({
        ...prev,
        errorMsg: '',
        skipAutoLink: !autoLink,
        ...(append
          ? { loadingMore: true }
          : prev.phase === 'idle' || prev.phase === 'error' || prev.phase === 'not_found'
            ? { phase: 'loading' as Phase }
            : { busyAction: true }),
      }));

      try {
        const res = await fetchBookExternalReviews(serverConfig, bookId, source, {
          page: targetPage,
          sort: targetSort,
          refresh: opts?.refresh,
          auto: autoLink,
        });
        if (seq !== reqSeqRef.current[source]) return;
        applyResponse(source, res, append);
      } catch (e: unknown) {
        if (seq !== reqSeqRef.current[source]) return;
        if (isAuthError(e)) {
          onAuthExpired?.();
          return;
        }
        const msg =
          e instanceof Error && e.message
            ? e.message
            : t('bookDetailsSheet.fantlab.errorSource', { source: sourceLabel(source) });
        patchSource(source, (prev) => ({
          ...prev,
          errorMsg: msg,
          phase: !append && (prev.phase !== 'linked' || !autoLink) ? 'error' : prev.phase,
        }));
      } finally {
        if (seq === reqSeqRef.current[source]) {
          patchSource(source, (prev) => ({ ...prev, loadingMore: false, busyAction: false }));
        }
      }
    },
    [applyResponse, bookId, onAuthExpired, patchSource, serverConfig],
  );

  const handlePickCandidate = React.useCallback(
    async (source: ExternalReviewSource, workId: number) => {
      const seq = ++reqSeqRef.current[source];
      const currentSort = bySourceRef.current[source].sort;
      patchSource(source, (prev) => ({ ...prev, busyAction: true, errorMsg: '' }));
      try {
        const res = await linkBookExternalReviews(serverConfig, bookId, source, workId, currentSort);
        if (seq !== reqSeqRef.current[source]) return;
        applyResponse(source, res, false);
      } catch (e: unknown) {
        if (seq !== reqSeqRef.current[source]) return;
        if (isAuthError(e)) {
          onAuthExpired?.();
          return;
        }
        const msg =
          e instanceof Error && e.message
            ? e.message
            : t('bookDetailsSheet.fantlab.errorSource', { source: sourceLabel(source) });
        patchSource(source, (prev) => ({ ...prev, errorMsg: msg }));
      } finally {
        if (seq === reqSeqRef.current[source]) {
          patchSource(source, (prev) => ({ ...prev, busyAction: false }));
        }
      }
    },
    [applyResponse, bookId, onAuthExpired, patchSource, serverConfig],
  );

  const handleChangeWork = React.useCallback(
    async (source: ExternalReviewSource) => {
      const seq = ++reqSeqRef.current[source];
      const currentSort = bySourceRef.current[source].sort;
      patchSource(source, (prev) => ({ ...prev, busyAction: true, errorMsg: '' }));
      try {
        await unlinkBookExternalReviews(serverConfig, bookId, source);
        if (seq !== reqSeqRef.current[source]) return;
        // The server link is gone: drop the old work/reviews before loading candidates so a
        // failed candidate GET shows an error instead of the stale linked state.
        patchSource(source, () => ({
          ...emptySourceState(),
          sort: currentSort,
          skipAutoLink: true,
          busyAction: true,
        }));
        // Let loadSource own busyAction / request sequencing from here. Normal mode would
        // re-run the same deterministic auto-match and bind the old work again.
        await loadSource(source, {
          nextPage: 1,
          nextSort: currentSort,
          auto: false,
          append: false,
        });
      } catch (e: unknown) {
        if (seq !== reqSeqRef.current[source]) return;
        if (isAuthError(e)) {
          onAuthExpired?.();
          return;
        }
        const msg =
          e instanceof Error && e.message
          ? e.message
          : t('bookDetailsSheet.fantlab.errorSource', { source: sourceLabel(source) });
        patchSource(source, (prev) => ({ ...prev, errorMsg: msg, busyAction: false }));
      }
    },
    [bookId, loadSource, onAuthExpired, patchSource, serverConfig],
  );

  const handleSortChange = React.useCallback(
    (source: ExternalReviewSource, nextSort: 'rating' | 'date') => {
      const current = bySourceRef.current[source];
      if (nextSort === current.sort || current.busyAction) return;
      void loadSource(source, { nextPage: 1, nextSort, append: false });
    },
    [loadSource],
  );

  const handleTabClick = React.useCallback(
    (nextTab: TabKey) => {
      if (isOpen && activeTab === nextTab) {
        setIsOpen(false);
        return;
      }
      setActiveTab(nextTab);
      setIsOpen(true);
      if (nextTab !== 'local' && bySourceRef.current[nextTab].phase === 'idle') {
        void loadSource(nextTab, { nextPage: 1 });
      }
    },
    [activeTab, isOpen, loadSource],
  );

  const activeExternalSource: ExternalReviewSource = activeTab === 'local' ? (fantlabEnabled ? 'fantlab' : 'litres') : activeTab;
  const st = bySource[activeExternalSource];
  const srcName = sourceLabel(activeExternalSource);

  return (
    <section
      className={`mt-3 ${radii.md} border border-[color:var(--app-border)] ${theme.cardSecondary} px-3.5 py-2.5`}
      aria-label={t('bookDetailsSheet.fantlab.unifiedTitle')}
    >
      {/* Row 1: Source tabs directly on the left, compact Rating/Voters badge on the right when open & linked */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist">
          {enabledTabs.map((tab) => {
            const selected = isOpen && activeTab === tab;
            const label =
              tab === 'local'
                ? localReviews.length > 0
                  ? `${t('bookDetailsSheet.reviews')} (${localReviews.length})`
                  : t('bookDetailsSheet.reviews')
                : sourceLabel(tab);
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-expanded={selected}
                onClick={() => handleTabClick(tab)}
                className={`inline-flex items-center min-h-8 px-3 ${radii.sm} ${textStyles.captionBold} ${theme.focusRing} ${motionTokens.press} ${
                  selected ? `${theme.accentBg} text-white` : `${theme.chip} ${theme.textMuted}`
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {isOpen && activeTab !== 'local' && st.phase === 'linked' && st.work?.rating != null ? (
          <div className="flex items-center gap-1 shrink-0 tabular-nums">
            <Star className="w-3.5 h-3.5 fill-[var(--app-star)] text-[var(--app-star)]" strokeWidth={0} aria-hidden />
            <span className={`${textStyles.captionBold} ${theme.text}`}>
              {formatRating(st.work.rating, st.work.ratingScale)}
            </span>
            {st.work.voters > 0 ? (
              <span className={`${textStyles.caption} ${theme.textMuted}`}>
                · {st.work.voters.toLocaleString()}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {isOpen ? (
        <div className="mt-2.5 space-y-2.5">
          {activeTab === 'local' ? (
            <div className="max-h-[65vh] overflow-y-auto overscroll-contain border-t border-[color:var(--app-border)] pt-2.5 space-y-3 pr-0.5">
              {localReviews.length > 0 ? (
                localReviews.map((review, index) => {
                  const initials = reviewInitials(review.name);
                  const hue = reviewAvatarHue(review.name || String(index));
                  return (
                    <article
                      key={`${review.name}-${index}`}
                      className={`${radii.sm} ${theme.card} border border-[color:var(--app-border)] px-3.5 py-3 ${theme.text}`}
                    >
                      <div className="flex items-center gap-2.5 pb-2 border-b border-[color:var(--app-border)]/60">
                        <div
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
                          style={{ backgroundColor: `hsl(${hue} 42% 42%)` }}
                          aria-hidden
                        >
                          {initials}
                        </div>
                        <div className="min-w-0">
                          <div className={`${textStyles.captionBold} truncate`}>{review.name}</div>
                          {review.timeLabel ? (
                            <div className={`text-[11px] ${theme.textMuted}`}>{review.timeLabel}</div>
                          ) : null}
                        </div>
                      </div>
                      {review.html ? (
                        <div
                          className={`mt-2.5 ${textStyles.body} leading-relaxed select-text prose prose-sm max-w-none [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 ${isAppDark ? 'prose-invert' : ''}`}
                          dangerouslySetInnerHTML={{ __html: sanitizeHtml(review.html) }}
                        />
                      ) : null}
                    </article>
                  );
                })
              ) : (
                <div
                  className={`${textStyles.body} leading-relaxed select-text prose prose-sm max-w-none ${isAppDark ? 'prose-invert' : ''}`}
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(localReviewHtml) }}
                />
              )}
            </div>
          ) : null}

          {activeTab !== 'local' && st.phase === 'loading' ? (
            <div className="space-y-2 pt-1 border-t border-[color:var(--app-border)]">
              <p className={`${textStyles.caption} ${theme.textMuted}`}>
                {t('bookDetailsSheet.fantlab.loadingSource', { source: srcName })}
              </p>
              <TextBlockSkeleton lines={4} />
            </div>
          ) : null}

          {activeTab !== 'local' && st.phase === 'error' ? (
            <div className="space-y-2.5 pt-2 border-t border-[color:var(--app-border)]">
              <p className={`${textStyles.body} ${semantic.error}`} role="alert">
                {st.errorMsg || t('bookDetailsSheet.fantlab.errorSource', { source: srcName })}
              </p>
              <Button variant="secondary" onClick={() => void loadSource(activeExternalSource, { nextPage: 1 })}>
                {t('bookDetailsSheet.fantlab.retry')}
              </Button>
            </div>
          ) : null}

          {activeTab !== 'local' && st.phase === 'not_found' ? (
            <div className="space-y-2.5 pt-2 border-t border-[color:var(--app-border)]">
              <p className={`${textStyles.body} ${theme.textMuted}`}>
                {t('bookDetailsSheet.fantlab.notFoundSource', { source: srcName })}
              </p>
              <Button variant="secondary" onClick={() => void loadSource(activeExternalSource, { nextPage: 1, refresh: true })}>
                {t('bookDetailsSheet.fantlab.retry')}
              </Button>
            </div>
          ) : null}

          {activeTab !== 'local' && st.phase === 'candidates' ? (
            <div className="space-y-2.5 pt-2 border-t border-[color:var(--app-border)]">
              <p className={`${textStyles.caption} ${theme.textMuted}`}>
                {t('bookDetailsSheet.fantlab.pickCandidateSource', { source: srcName })}
              </p>
              {st.errorMsg ? (
                <p className={`${textStyles.caption} ${semantic.error}`} role="alert">{st.errorMsg}</p>
              ) : null}
              <div className="flex flex-col gap-2 max-h-80 overflow-y-auto overscroll-contain">
                {st.candidates.map((cand) => {
                  const metaParts = [cand.author, cand.type, cand.year ? String(cand.year) : ''].filter(Boolean);
                  return (
                    <button
                      key={cand.workId}
                      type="button"
                      disabled={st.busyAction}
                      onClick={() => void handlePickCandidate(activeExternalSource, cand.workId)}
                      className={`w-full text-left px-3 py-2.5 ${radii.sm} border border-[color:var(--app-border)] ${theme.card} ${theme.rowPress} ${theme.focusRing} ${motionTokens.press} disabled:opacity-50`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className={`${textStyles.bodyBold} ${theme.text} min-w-0`}>{cand.name}</span>
                        {cand.rating != null ? (
                          <span className={`inline-flex items-center gap-1 shrink-0 ${textStyles.captionBold} tabular-nums ${theme.text}`}>
                            <Star className="w-3.5 h-3.5 fill-[var(--app-star)] text-[var(--app-star)]" strokeWidth={0} aria-hidden />
                            {formatRating(cand.rating, cand.ratingScale)}
                          </span>
                        ) : null}
                      </div>
                      {cand.nameOrig && cand.nameOrig !== cand.name ? (
                        <div className={`${textStyles.caption} ${theme.textMuted} truncate`}>{cand.nameOrig}</div>
                      ) : null}
                      {metaParts.length ? (
                        <div className={`mt-0.5 ${textStyles.caption} ${theme.textMuted}`}>
                          {metaParts.join(' · ')}
                          {cand.voters > 0 ? ` · ${t('bookDetailsSheet.fantlab.voters', { n: cand.voters })}` : ''}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {activeTab !== 'local' && st.phase === 'linked' && st.work ? (
            <div className="space-y-2.5">
              {/* Row 2: Compact work link on the left, compact sort + refresh + change-work on the right */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[color:var(--app-border)]">
                <div className="min-w-0 flex-1">
                  {st.work.url ? (
                    <a
                      href={st.work.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`inline-flex items-center gap-1 max-w-full ${textStyles.captionBold} ${theme.accentText} ${theme.focusRing}`}
                    >
                      <span className="truncate">
                        {st.work.name}
                        {st.work.year ? ` (${st.work.year})` : ''}
                      </span>
                      <ExternalLink className="w-3 h-3 shrink-0" aria-hidden />
                    </a>
                  ) : (
                    <span className={`block truncate ${textStyles.captionBold} ${theme.text}`}>
                      {st.work.name}
                      {st.work.year ? ` (${st.work.year})` : ''}
                    </span>
                  )}
                  {st.totalCount != null ? (
                    <div className={`mt-0.5 ${textStyles.caption} ${theme.textMuted}`}>
                      {t('bookDetailsSheet.fantlab.reviewsCount', { n: st.totalCount.toLocaleString() })}
                    </div>
                  ) : null}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={st.busyAction}
                    onClick={() => handleSortChange(activeExternalSource, 'rating')}
                    className={`min-h-7 px-2 ${radii.sm} ${textStyles.caption} ${theme.focusRing} ${
                      st.sort === 'rating' ? `${theme.accentBg} text-white font-medium` : `${theme.chip} ${theme.textMuted}`
                    }`}
                  >
                    {t('bookDetailsSheet.fantlab.sortRating')}
                  </button>
                  <button
                    type="button"
                    disabled={st.busyAction}
                    onClick={() => handleSortChange(activeExternalSource, 'date')}
                    className={`min-h-7 px-2 ${radii.sm} ${textStyles.caption} ${theme.focusRing} ${
                      st.sort === 'date' ? `${theme.accentBg} text-white font-medium` : `${theme.chip} ${theme.textMuted}`
                    }`}
                  >
                    {t('bookDetailsSheet.fantlab.sortDate')}
                  </button>
                  <button
                    type="button"
                    disabled={st.busyAction}
                    onClick={() => void loadSource(activeExternalSource, { nextPage: 1, refresh: true })}
                    title={t('bookDetailsSheet.fantlab.refresh')}
                    aria-label={t('bookDetailsSheet.fantlab.refresh')}
                    className={`inline-flex items-center justify-center w-7 h-7 ${radii.sm} ${theme.textMuted} ${theme.rowPress} ${theme.focusRing} disabled:opacity-50`}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${st.busyAction ? 'animate-spin' : ''}`} aria-hidden />
                  </button>
                  <button
                    type="button"
                    disabled={st.busyAction}
                    onClick={() => void handleChangeWork(activeExternalSource)}
                    title={t('bookDetailsSheet.fantlab.changeWork')}
                    aria-label={t('bookDetailsSheet.fantlab.changeWork')}
                    className={`inline-flex items-center justify-center w-7 h-7 ${radii.sm} ${theme.textMuted} ${theme.rowPress} ${theme.focusRing} disabled:opacity-50`}
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden />
                  </button>
                </div>
              </div>

              {st.errorMsg ? (
                <p className={`${textStyles.caption} ${semantic.error}`} role="alert">{st.errorMsg}</p>
              ) : null}

              {st.reviews.length === 0 ? (
                <p className={`${textStyles.body} ${theme.textMuted} pt-1`}>{t('bookDetailsSheet.fantlab.noReviews')}</p>
              ) : (
                <div className="max-h-[65vh] overflow-y-auto overscroll-contain border-t border-[color:var(--app-border)] pt-2.5 space-y-3 pr-0.5">
                  {st.reviews.map((review) => {
                    const initials = reviewInitials(review.userName);
                    const hue = reviewAvatarHue(review.userName || String(review.id));
                    const scale = review.markScale ?? 10;
                    return (
                      <article
                        key={review.id}
                        className={`${radii.sm} ${theme.card} border border-[color:var(--app-border)] px-3.5 py-3 ${theme.text}`}
                      >
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[color:var(--app-border)]/60">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
                              style={{ backgroundColor: `hsl(${hue} 42% 42%)` }}
                              aria-hidden
                            >
                              {initials}
                            </div>
                            <div className="min-w-0">
                              <div className={`${textStyles.captionBold} truncate`}>{review.userName}</div>
                              {review.date ? (
                                <div className={`text-[11px] ${theme.textMuted}`}>{review.date}</div>
                              ) : null}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {review.mark != null && Number(review.mark) > 0 ? (
                              <span
                                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 ${radii.sm} ${theme.chip} ${textStyles.captionBold} tabular-nums`}
                                aria-label={t('bookDetailsSheet.fantlab.markOfScale', { n: review.mark, scale })}
                              >
                                <Star className="w-3 h-3 fill-[var(--app-star)] text-[var(--app-star)]" strokeWidth={0} aria-hidden />
                                {review.mark}/{scale}
                              </span>
                            ) : null}
                            {review.votes > 0 ? (
                              <span className={`${textStyles.caption} tabular-nums ${theme.textMuted}`}>+{review.votes}</span>
                            ) : null}
                          </div>
                        </div>
                        {review.textHtml ? (
                          <div
                            className={`mt-2.5 ${textStyles.body} leading-relaxed select-text prose prose-sm max-w-none [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_details]:my-2 [&_details]:rounded-lg [&_details]:border [&_details]:border-[color:var(--app-border)] [&_details]:px-3 [&_details]:py-2 [&_summary]:cursor-pointer [&_summary]:font-medium ${isAppDark ? 'prose-invert' : ''}`}
                            dangerouslySetInnerHTML={{ __html: sanitizeHtml(review.textHtml) }}
                          />
                        ) : null}
                      </article>
                    );
                  })}

                  {st.hasMore ? (
                    <Button
                      variant="secondary"
                      fullWidth
                      loading={st.loadingMore}
                      disabled={st.loadingMore || st.busyAction}
                      onClick={() => void loadSource(activeExternalSource, { nextPage: st.page + 1, append: true })}
                    >
                      {t('bookDetailsSheet.fantlab.loadMore')}
                    </Button>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
