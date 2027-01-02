import React from 'react';
import ChoicePicker from '../../ui/ChoicePicker';
import { Bookmark, Pencil, Trash2 } from 'lucide-react';
import EmptyState from '../../ui/EmptyState';
import { theme } from '../../lib/appTheme';
import type { LocalReaderBookmarkItem } from '../../lib/offlineReaderStore';
import type { Book, ServerConfig } from '../../types';
import { bookContentUrl, displayCoverUrl } from '../../lib/inpxClient';
import { useBarHeight } from '../../ui/useBarHeight';
import { textStyles, touchMin, semantic, radii, motion, elevation } from '../../ui/tokens';
import { t } from '../../i18n';

/** Untitled bookmark: the reader saves «Закладка» / «Bookmark» depending on the interface language. */
function isDefaultBookmarkLabel(label: string): boolean {
  return label === 'Закладка' || label === 'Bookmark' || label === t('common.bookmarkDefault');
}

function bookmarkToBook(bm: LocalReaderBookmarkItem, config: ServerConfig): Book {
  const ext = (bm.ext || 'fb2').replace(/^\./, '');
  return {
    id: bm.bookId,
    title: bm.bookTitle,
    author: '',
    ext,
    contentUrl: bookContentUrl(config, bm.bookId),
    coverUrl: displayCoverUrl(config, bm.bookId),
  };
}

interface ReaderBookmarksPanelProps {
  bookmarks: LocalReaderBookmarkItem[];
  serverConfig: ServerConfig;
  downloadedBookIds?: string[];
  onOpenBookmark: (bookId: string, position: string, book: Book) => void;
  onRemoveBookmark?: (bookId: string, bmId: number) => void | Promise<void>;
  onRenameBookmark?: (bookId: string, bmId: number, title: string) => void | boolean | Promise<void | boolean>;
  onGoBack?: () => void;
}

export default function ReaderBookmarksPanel({
  bookmarks,
  serverConfig,
  downloadedBookIds,
  onOpenBookmark,
  onRemoveBookmark,
  onRenameBookmark,
}: ReaderBookmarksPanelProps) {
  const [bookFilter, setBookFilter] = React.useState<string | 'all'>('all');
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editTitle, setEditTitle] = React.useState('');
  const [setToolEl, toolH] = useBarHeight();

  const bookOptions = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const bm of bookmarks) map.set(bm.bookId, bm.bookTitle);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ru'));
  }, [bookmarks]);

  const filtered = React.useMemo(() => {
    if (bookFilter === 'all') return bookmarks;
    return bookmarks.filter((b) => b.bookId === bookFilter);
  }, [bookmarks, bookFilter]);

  if (!bookmarks.length) {
    return (
      <div className="flex-1 overflow-y-auto inpx-page-scroll px-5">
        <EmptyState icon={Bookmark} title={t('readerBookmarksPanel.noBookmarksYet')} description={t('readerBookmarksPanel.markPlacesInTheText')} />
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0" style={{ ['--inpx-tool' as string]: `${toolH}px` }}>
      <ul className="absolute inset-0 overflow-y-auto inpx-page-scroll px-[max(1.25rem,calc((100%_-_45rem)/2))] py-3 space-y-3">
        {filtered.map((bm) => {
          const key = `${bm.bookId}-${bm.id}`;
          const editing = editingId === key;
          const defaultLabel = isDefaultBookmarkLabel(bm.label);
          return (
            <li key={key} className={`${radii.lg} ${theme.card} ${elevation.card}`}>
              <div className="px-4 py-4">
                <button
                  type="button"
                  aria-label={t('readerBookmarksPanel.openBookmark', { label: bm.label })}
                  className={`w-full text-left ${theme.focusRing} ${radii.md} ${motion.press}`}
                  onClick={() => onOpenBookmark(bm.bookId, bm.position, bookmarkToBook(bm, serverConfig))}
                >
                  <p className={`m-0 ${textStyles.caption} ${theme.textMuted} truncate`}>{bm.bookTitle}</p>
                  <p className={`m-0 mt-1 ${textStyles.bodyBold} line-clamp-2`}>{bm.label}</p>
                </button>
                {editing ? (
                  <form
                    className="mt-2 space-y-2"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const next = editTitle.trim();
                      if (!next || !onRenameBookmark) return;
                      if (await onRenameBookmark(bm.bookId, bm.id, next) === false) return;
                      setEditingId(null);
                    }}
                  >
                    <input
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      aria-label={t('readerBookmarksPanel.bookmarkName')}
                      placeholder={t('readerBookmarksPanel.bookmarkName')}
                      className={`w-full min-h-11 px-3 ${radii.button} ${textStyles.body} ${theme.input} ${theme.inputFocus}`}
                      autoFocus
                    />
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        className={`min-h-11 px-4 ${radii.button} ${textStyles.captionBold} ${theme.accentBg} ${theme.focusRing} ${motion.press}`}
                      >
                        {t('common.save')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className={`min-h-11 px-4 ${radii.button} ${textStyles.caption} ${theme.chip} ${theme.focusRing} ${motion.press}`}
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </form>
                ) : null}
                {downloadedBookIds && !downloadedBookIds.includes(bm.bookId) ? (
                  <p className={`m-0 mt-1 ${textStyles.caption} ${theme.textMuted}`}>{t('common.notDownloaded')}</p>
                ) : null}
                {!editing && (onRenameBookmark || onRemoveBookmark) ? (
                  <div className="mt-1 flex items-center gap-1">
                    {onRenameBookmark ? (
                      <button
                        type="button"
                        aria-label={t('readerBookmarksPanel.editBookmarkName')}
                        className={`${touchMin} inline-flex items-center justify-center ${radii.button} ${theme.textMuted} ${theme.focusRing} ${motion.press}`}
                        onClick={() => {
                          setEditingId(key);
                          setEditTitle(defaultLabel ? '' : bm.label);
                        }}
                      >
                        <Pencil className="w-4 h-4" aria-hidden />
                      </button>
                    ) : null}
                    {onRemoveBookmark ? (
                      <button
                        type="button"
                        aria-label={t('readerBookmarksPanel.deleteTheBookmark')}
                        className={`${touchMin} inline-flex items-center justify-center ${radii.button} ${semantic.error} ${theme.focusRing} ${motion.press}`}
                        onClick={() => void onRemoveBookmark(bm.bookId, bm.id)}
                      >
                        <Trash2 className="w-4 h-4" aria-hidden />
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {bookOptions.length > 1 && (
        <div
          ref={setToolEl}
          className="inpx-chrome inpx-chrome-top absolute inset-x-0 z-10 px-5 py-1"
          style={{ top: 'calc(var(--app-header-offset, 4rem) + var(--inpx-under, 0px))' }}
        >
          <ChoicePicker
            title={t('common.book')}
            value={bookFilter}
            onChange={setBookFilter}
            options={[{ id: 'all', label: t('common.allBooks') }, ...bookOptions.map(([id, title]) => ({ id, label: title }))]}
            className="max-w-full"
          />
        </div>
      )}
    </div>
  );
}
