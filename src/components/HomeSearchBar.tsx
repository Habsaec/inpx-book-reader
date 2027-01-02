import React from 'react';
import { Loader2, Search, X } from 'lucide-react';
import BookCover from './BookCover';
import { formatAuthorsFromItem, fetchSearchSuggestions, type SearchSuggestions } from '../lib/inpxClient';
import { theme } from '../lib/appTheme';
import { textStyles, touchMin, radii, motion } from '../ui/tokens';
import type { ServerConfig } from '../types';
import { useSearchHistory } from '../hooks/useSearchHistory';
import { useBackHandler } from '../hooks/useBackHandler';
import { t } from '../i18n';

interface HomeSearchBarProps {
  serverConfig: ServerConfig;
  isOnline: boolean;
  inputId?: string;
  /** Prefill when the field mounts (e.g. edit the current catalog query). */
  initialQuery?: string;
  autoFocus?: boolean;
  onDismiss?: () => void;
  onSubmitSearch: (query: string) => void;
  onPickAuthor: (name: string) => void;
  onPickSeries: (name: string) => void;
  onPickBook: (book: { id: string; title: string; authors?: string; authorsDisplay?: string }) => void;
}

export default function HomeSearchBar({
  serverConfig,
  isOnline,
  inputId = 'home-search',
  initialQuery,
  autoFocus = false,
  onDismiss,
  onSubmitSearch,
  onPickAuthor,
  onPickSeries,
  onPickBook,
}: HomeSearchBarProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const blurTimerRef = React.useRef<number | null>(null);
  const suggestSeqRef = React.useRef(0);
  const [query, setQuery] = React.useState(initialQuery ?? '');
  const [focused, setFocused] = React.useState(false);
  const [suggestions, setSuggestions] = React.useState<SearchSuggestions>({
    books: [],
    authors: [],
    series: [],
  });
  const [suggestLoading, setSuggestLoading] = React.useState(false);
  const [suggestDoneQuery, setSuggestDoneQuery] = React.useState('');
  const { history, addQuery, removeQuery, clearHistory } = useSearchHistory();

  React.useEffect(() => {
    return () => {
      if (blurTimerRef.current != null) window.clearTimeout(blurTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    if (autoFocus) {
      input.focus();
      const end = input.value.length;
      try {
        input.setSelectionRange(end, end);
      } catch {
        /* type=search may refuse selection */
      }
    } else input.blur();
  }, [autoFocus]);

  React.useEffect(() => {
    if (!isOnline || !focused) {
      setSuggestions({ books: [], authors: [], series: [] });
      setSuggestLoading(false);
      setSuggestDoneQuery('');
      return;
    }
    const q = query.trim();
    if (q.length < 2) {
      setSuggestions({ books: [], authors: [], series: [] });
      setSuggestLoading(false);
      setSuggestDoneQuery('');
      return;
    }
    const seq = ++suggestSeqRef.current;
    setSuggestLoading(true);
    const timer = window.setTimeout(() => {
      void fetchSearchSuggestions(serverConfig, q)
        .then((data) => {
          if (seq !== suggestSeqRef.current) return;
          setSuggestions({
            books: Array.isArray(data.books) ? data.books : [],
            authors: Array.isArray(data.authors) ? data.authors : [],
            series: Array.isArray(data.series) ? data.series : [],
          });
          setSuggestLoading(false);
          setSuggestDoneQuery(q);
        })
        .catch(() => {
          if (seq !== suggestSeqRef.current) return;
          setSuggestions({ books: [], authors: [], series: [] });
          setSuggestLoading(false);
          setSuggestDoneQuery(q);
        });
    }, 280);
    return () => {
      suggestSeqRef.current++;
      window.clearTimeout(timer);
    };
  }, [focused, isOnline, query, serverConfig]);

  const trimmedQuery = query.trim();
  const hasSuggestions =
    suggestions.authors.length > 0 || suggestions.series.length > 0 || suggestions.books.length > 0;
  const showHistory = focused && trimmedQuery.length === 0 && history.length > 0;
  const showEmptySubmit =
    focused && isOnline && trimmedQuery.length >= 2 && !suggestLoading && !hasSuggestions && suggestDoneQuery === trimmedQuery;
  const showSuggest =
    focused && isOnline && trimmedQuery.length >= 2 && suggestDoneQuery === trimmedQuery &&
    (hasSuggestions || showEmptySubmit);

  // Android's keyboard can shrink just the visual viewport, leaving vh unchanged.
  const panelOpen = showHistory || showSuggest;
  React.useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panelOpen || !panel) return;
    const viewport = window.visualViewport;
    const resize = () => {
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      const available = Math.max(0, bottom - panel.getBoundingClientRect().top - 8);
      panel.style.maxHeight = 'min(20rem, ' + available + 'px)';
    };
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('resize', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('resize', resize);
    };
  }, [panelOpen, showHistory]);

  const close = React.useCallback(() => {
    setFocused(false);
    inputRef.current?.blur();
  }, []);

  useBackHandler(() => {
    close();
    return true;
  }, focused);

  const submit = (raw?: string) => {
    const next = (raw ?? query).trim();
    if (!next) return;
    addQuery(next);
    setQuery('');
    close();
    onSubmitSearch(next);
    onDismiss?.();
  };

  return (
    <div className="relative">
      <form
        className="relative min-w-0 overflow-hidden"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor={inputId} className="sr-only">{t('homeSearchBar.searchBooksAuthorsAndSeries')}</label>
        <input
          id={inputId}
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            } else if (e.key === 'Escape') {
              close();
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            if (blurTimerRef.current != null) window.clearTimeout(blurTimerRef.current);
            blurTimerRef.current = window.setTimeout(() => {
              blurTimerRef.current = null;
              const active = document.activeElement;
              if (active && panelRef.current?.contains(active)) return;
              setFocused(false);
            }, 120);
          }}
          placeholder={isOnline ? t('common.bookAuthorOrSeries') : t('homeSearchBar.searchIsUnavailableOffline')}
          disabled={!isOnline}
          autoFocus={autoFocus}
          autoComplete="off"
          className={`w-full min-w-0 min-h-12 inpx-search-field ${radii.button} pl-12 pr-14 py-3 text-sm ${theme.inputFocus} ${theme.input} disabled:opacity-60`}
        />
        {suggestLoading ? (
          <Loader2
            className={`inpx-search-glyph absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 ${theme.textMuted} pointer-events-none animate-spin`}
            aria-hidden
          />
        ) : (
          <Search
            className={`inpx-search-glyph absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 ${theme.textMuted} pointer-events-none`}
            aria-hidden
          />
        )}
        {query.length > 0 && (
          <button
            type="button"
            aria-label={t('homeSearchBar.clearTheSearch')}
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            className={`absolute right-2 inset-y-0 my-auto h-12 w-12 ${touchMin} inline-flex items-center justify-center rounded-full ${theme.textMuted} ${theme.focusRing} ${motion.press}`}
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        )}
      </form>

      {showHistory ? (
        <div
          ref={panelRef}
          className={`absolute left-0 right-0 top-full mt-2 z-30 border max-h-80 overflow-y-auto ${radii.md} ${theme.dropdown}`}
        >
          <div className={`px-4 py-2.5 flex items-center justify-between ${textStyles.caption} ${theme.textMuted}`}>
            <span>{t('homeSearchBar.recentSearches')}</span>
            <button
              type="button"
              onClick={clearHistory}
              className={`${touchMin} inline-flex items-center px-2 ${textStyles.captionBold} ${theme.accentText} ${radii.button} ${theme.focusRing}`}
            >
              {t('common.clear')}
            </button>
          </div>
          {history.map((item) => (
            <div key={item} className={`flex items-center border-t border-[color:var(--app-border)] ${theme.dropdownItem}`}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => submit(item)}
                className={`flex-1 min-w-0 [overflow-wrap:anywhere] text-left px-4 min-h-12 flex items-center text-sm ${theme.focusRing}`}
              >
                {item}
              </button>
              <button
                type="button"
                aria-label={t('homeSearchBar.deleteTheQuery', { item })}
                onClick={() => removeQuery(item)}
                className={`${touchMin} inline-flex items-center justify-center shrink-0 ${theme.chipButton} ${theme.focusRing}`}
              >
                <X className="w-3.5 h-3.5" aria-hidden />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {showSuggest ? (
        <div
          ref={panelRef}
          className={`absolute left-0 right-0 top-full mt-2 z-30 border max-h-80 overflow-y-auto ${radii.md} ${theme.dropdown}`}
        >
          {suggestions.authors.length > 0 ? (
            <>
              <div className={`px-4 py-2 ${textStyles.caption} ${theme.textMuted}`}>{t('common.authors')}</div>
              {suggestions.authors.slice(0, 4).map((row) => (
                <button
                  key={`a-${row.name}`}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    addQuery(row.displayName || row.name);
                    setQuery('');
                    close();
                    onPickAuthor(row.name);
                    onDismiss?.();
                  }}
                  className={`flex w-full items-baseline justify-between gap-2 text-left px-4 min-h-12 ${theme.dropdownItem} ${theme.focusRing}`}
                >
                  <span className="truncate text-sm">{row.displayName || row.name}</span>
                  {row.bookCount != null ? (
                    <span className={`shrink-0 ${textStyles.caption} ${theme.textMuted} tabular-nums`}>{row.bookCount}</span>
                  ) : null}
                </button>
              ))}
            </>
          ) : null}
          {suggestions.series.length > 0 ? (
            <>
              <div className={`px-4 py-2 ${textStyles.caption} ${theme.textMuted}`}>{t('common.seriesPlural')}</div>
              {suggestions.series.slice(0, 4).map((row) => (
                <button
                  key={`s-${row.name}`}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    addQuery(row.displayName || row.name);
                    setQuery('');
                    close();
                    onPickSeries(row.name);
                    onDismiss?.();
                  }}
                  className={`flex w-full items-baseline justify-between gap-2 text-left px-4 min-h-12 ${theme.dropdownItem} ${theme.focusRing}`}
                >
                  <span className="truncate text-sm">{row.displayName || row.name}</span>
                  {row.bookCount != null ? (
                    <span className={`shrink-0 ${textStyles.caption} ${theme.textMuted} tabular-nums`}>{row.bookCount}</span>
                  ) : null}
                </button>
              ))}
            </>
          ) : null}
          {suggestions.books.length > 0 ? (
            <>
              <div className={`px-4 py-2 ${textStyles.caption} ${theme.textMuted}`}>{t('common.books')}</div>
              {suggestions.books.slice(0, 5).map((book) => (
                <button
                  key={`b-${book.id}`}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setQuery('');
                    close();
                    onPickBook(book);
                    onDismiss?.();
                  }}
                  className={`flex w-full items-center gap-3 text-left px-4 py-2 ${theme.dropdownItem} ${theme.focusRing}`}
                >
                  <span className="relative w-8 h-12 shrink-0 overflow-hidden rounded">
                    <BookCover bookId={book.id} serverConfig={serverConfig} title={book.title} className="absolute inset-0 w-full h-full" />
                  </span>
                  <span className="flex flex-col min-w-0 flex-1">
                    <span className="truncate text-sm">{book.title}</span>
                    <span className={`truncate ${textStyles.caption} ${theme.textMuted}`}>{formatAuthorsFromItem(book)}</span>
                  </span>
                  {(book.editionCount ?? 0) > 1 && (
                    <span className={`shrink-0 ${textStyles.caption} ${theme.accentText}`}>{t('book.editions')} · {book.editionCount}</span>
                  )}
                </button>
              ))}
            </>
          ) : null}
          {showEmptySubmit ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => submit(trimmedQuery)}
              className={`flex w-full items-center gap-2.5 text-left px-4 min-h-12 ${theme.dropdownItem} ${theme.focusRing}`}
            >
              <Search className={`w-4 h-4 shrink-0 ${theme.textMuted}`} aria-hidden />
              <span className="truncate text-sm">{t('common.search')}: «{trimmedQuery}»</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
