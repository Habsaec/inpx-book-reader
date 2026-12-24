import React from 'react';
import { Check, Smartphone, Star } from 'lucide-react';
import { Book, ServerConfig } from '../types';
import type { StorageDirectory } from '../lib/storageDirectory';
import { theme } from '../lib/appTheme';
import { textStyles, motion } from '../ui/tokens';
import { bookTitleWithoutVolume, displayBookTitle, seriesLabel, volumeCaption } from '../lib/seriesLabel';
import { bookAuthorLabel } from '../lib/importExternalBook';
import { isBookFinished } from '../lib/bookOpenPolicy';
import BookCover from './BookCover';
import CoverRatingBadge from './CoverRatingBadge';
import ReadMark from './ReadMark';
import ReadProgressBar from './ReadProgressBar';
import { getUiFontScale } from '../lib/uiFontScale';
import { useBookDownloadProgress } from '../hooks/useDownloadQueue';
import { impactLight } from '../lib/haptics';
import { t } from '../i18n';

/** Fallback tile width before first measure (CSS px). */
export const BOOK_COVER_TILE_WIDTH_PX = 110;
/** @deprecated kept for imports; grid sizing is column-based now. */
export const BOOK_COVER_GRID_MIN_PX = 96;
/** @deprecated kept for imports; grid sizing is column-based now. */
export const BOOK_COVER_GRID_MAX_PX = 140;
const COVER_GAP_PX = 12;

/**
 * Column count from container width (content area after page padding).
 *
 * | Width        | Columns | Typical device      |
 * |--------------|---------|---------------------|
 * | < 480px      | 3       | phones              |
 * | 480–639px    | 4       | large phone/tablet  |
 * | 640–899px    | 5       | e-readers (BOOX)    |
 * | 900–1099px   | 6       | large e-ink / tab   |
 * | 1100–1299px  | 7       | wide                |
 * | ≥ 1300px     | 8       | very wide           |
 *
 * The width is divided by the system font scale first, so a larger «Font size»
 * gives fewer, wider tiles instead of titles running into the next column.
 */
export function coverGridColumnsForWidth(containerWidth: number): number {
  const w = Math.max(0, Number(containerWidth) || 0) / getUiFontScale();
  if (w <= 0) return 3;
  if (w < 480) return 3;
  if (w < 640) return 4;
  if (w < 900) return 5;
  if (w < 1100) return 6;
  if (w < 1300) return 7;
  return 8;
}

/** Equal tile width so `cols` fill 100% of the row (minus gaps). */
export function coverTileLayoutForContainer(containerWidth: number): {
  cols: number;
  tileWidth: number;
} {
  const w = Math.max(0, Number(containerWidth) || 0);
  const cols = coverGridColumnsForWidth(w);
  if (w <= 0) {
    return { cols, tileWidth: BOOK_COVER_TILE_WIDTH_PX };
  }
  const tileWidth = Math.max(1, Math.floor((w - COVER_GAP_PX * (cols - 1)) / cols));
  return { cols, tileWidth };
}

export interface BookCoverTileProps {
  book: Book;
  serverConfig?: ServerConfig | null;
  storageDirectory?: StorageDirectory | null;
  readProgress?: number;
  isRead?: boolean;
  isDownloaded?: boolean;
  showMeta?: boolean;
  showAuthor?: boolean;
  showFileExt?: boolean;
  /**
   * `shelf` — fixed px width from layout helper (Home / grid).
   * `grid` — fill parent track (legacy; prefer shelf + tileWidthPx).
   */
  size?: 'shelf' | 'grid';
  /** Override shelf tile width (from ResizeObserver). */
  tileWidthPx?: number;
  selected?: boolean;
  isDownloading?: boolean;
  /** @deprecated the tile reads the live percent itself while `isDownloading`. */
  downloadProgress?: number;
  onClick?: () => void;
  onLongPress?: () => void;
  /**
   * Same as `onClick` / `onLongPress` but called with the book: lists pass one stable function
   * for every tile, so an unchanged tile is not rendered again (the component is memoized).
   */
  onBookClick?: (book: Book) => void;
  onBookLongPress?: (book: Book) => void;
  className?: string;
}

const LONG_PRESS_MS = 420;

function BookCoverTile({
  book,
  serverConfig,
  storageDirectory,
  readProgress = 0,
  isRead = false,
  isDownloaded = false,
  showMeta = true,
  showAuthor = true,
  showFileExt = false,
  size = 'grid',
  tileWidthPx,
  selected = false,
  isDownloading = false,
  onClick: onClickProp,
  onLongPress: onLongPressProp,
  onBookClick,
  onBookLongPress,
  className = '',
}: BookCoverTileProps) {
  const downloadProgress = useBookDownloadProgress(book.id, isDownloading);
  const onClick = onBookClick ? () => onBookClick(book) : onClickProp;
  const onLongPress = onBookLongPress ? () => onBookLongPress(book) : onLongPressProp;
  const progress = Math.max(0, Math.min(100, Math.round(readProgress || book.readProgress || 0)));
  const finished = isBookFinished(progress, isRead);
  const rating = Math.max(0, Math.min(5, Math.round(Number(book.rating) || 0)));
  const titleText = bookTitleWithoutVolume(book);
  const volumeText = volumeCaption(book);
  const authorText = bookAuthorLabel(book);
  const extLabel = showFileExt && book.ext ? book.ext.toUpperCase() : '';
  const seriesText = showFileExt ? seriesLabel(book) : '';
  const fileLine = [extLabel, seriesText].filter(Boolean).join(' · ');
  const longPressTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = React.useRef(false);
  const pointerStart = React.useRef<{ x: number; y: number } | null>(null);
  const isShelf = size === 'shelf';
  const shelfW = Math.max(1, Math.round(tileWidthPx ?? BOOK_COVER_TILE_WIDTH_PX));
  const shelfH = Math.round(shelfW * 1.5);

  const clearLongPress = () => {
    pointerStart.current = null;
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!onLongPress) return;
    longPressFired.current = false;
    clearLongPress();
    pointerStart.current = { x: e.clientX, y: e.clientY };
    longPressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      pointerStart.current = null;
      impactLight();
      onLongPress();
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const start = pointerStart.current;
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) {
      clearLongPress();
    }
  };

  const handleClick = () => {
    if (longPressFired.current) {
      longPressFired.current = false;
      return;
    }
    onClick?.();
  };

  React.useEffect(() => () => clearLongPress(), []);

  return (
    <button
      type="button"
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearLongPress}
      onPointerLeave={clearLongPress}
      onPointerCancel={clearLongPress}
      aria-label={`${selected ? t('bookCoverTile.selected') : t('bookCoverTile.open')}${displayBookTitle(book)}`}
      aria-pressed={selected || undefined}
      className={`text-left flex flex-col min-w-0 ${isShelf ? 'shrink-0' : 'w-full'} ${theme.focusRing} ${motion.bookPress} ${motion.colors} ${className}`}
      style={isShelf ? { width: shelfW } : undefined}
    >
      <span
        className={`book-cover shrink-0 ${isShelf ? '' : 'w-full'} ${
          selected ? 'ring-2 ring-[var(--app-accent)] ring-offset-2 ring-offset-[var(--app-bg)]' : ''
        }`}
        style={isShelf ? { width: shelfW, height: shelfH } : undefined}
      >
        <span className="book-cover-inner">
          <BookCover
            bookId={book.id}
            title={titleText}
            author={authorText}
            placeholder={book.coverLqip}
            serverConfig={serverConfig}
            storageDirectory={storageDirectory}
            width={isShelf ? shelfW : undefined}
            height={isShelf ? shelfH : undefined}
            className="absolute inset-0 w-full h-full max-w-full max-h-full !rounded-none !border-0"
          />
          {isDownloading ? (
            <span
              className="absolute bottom-1.5 right-1.5 z-[6] rounded bg-black/70 px-1 py-px text-white tabular-nums leading-none"
              aria-label={t('bookCoverTile.downloading', { n: Math.round(downloadProgress) })}
            >
              <span className={`${textStyles.microBold} text-[10px]`}>{Math.round(downloadProgress)}%</span>
            </span>
          ) : null}
          {finished && !selected && !isDownloading ? <ReadMark /> : null}
          {isDownloaded && !isDownloading ? (
            <span
              className="absolute z-[6] bottom-1.5 left-1.5 w-5 h-5 rounded-full bg-black/65 text-white inline-flex items-center justify-center"
              title={t('common.bookDownloaded')}
              aria-label={t('common.bookDownloaded')}
            >
              <Smartphone className="w-3 h-3" strokeWidth={2.5} aria-hidden />
            </span>
          ) : null}
          {selected && (
            <span
              className="absolute top-1.5 right-1.5 z-[7] w-6 h-6 rounded-full bg-[var(--app-accent)] text-[var(--app-button-fg,white)] flex items-center justify-center"
              aria-hidden
            >
              <Check className="w-3.5 h-3.5" strokeWidth={3} />
            </span>
          )}
        </span>
        {rating > 0 ? <CoverRatingBadge rating={rating} coverWidthPx={isShelf ? shelfW : undefined} /> : null}
      </span>
      {showMeta && (
        <span className="flex flex-col min-w-0 gap-0.5 mt-2.5">
          <p className={`${textStyles.bookTitle} ${theme.text} line-clamp-2`}>{titleText}</p>
          {(book.editionCount && book.editionCount > 1) || book.sentToEreader ? (
            <span className="flex flex-wrap items-center gap-1 mt-0.5">
              {book.editionCount && book.editionCount > 1 ? (
                <span className="inpx-meta-pill truncate">{t('book.editions')} · {book.editionCount}</span>
              ) : null}
              {book.sentToEreader ? (
                <span className="inpx-meta-pill truncate">✓ {t('yearReview.sent')}</span>
              ) : null}
            </span>
          ) : null}
          {showAuthor ? (
            <p className={`${textStyles.caption} ${theme.textMuted} line-clamp-1`}>
              {authorText || '\u00a0'}
            </p>
          ) : null}
          {rating > 0 || volumeText ? (
            <p className={`${textStyles.micro} ${theme.textMuted} inline-flex items-center gap-1.5 min-w-0`}>
              {rating > 0 ? (
                <span className={`inpx-eink-only-rating items-center gap-1 font-semibold ${theme.text}`} aria-label={t('common.ratingOf5', { rating })}>
                  <Star className="w-3.5 h-3.5 fill-current text-[var(--app-star)]" aria-hidden />
                  <span className="tabular-nums">{rating}</span>
                </span>
              ) : null}
              {rating > 0 && volumeText ? <span className="inpx-eink-only-rating" aria-hidden>·</span> : null}
              {volumeText ? <span className="truncate">{volumeText}</span> : null}
            </p>
          ) : null}
          {fileLine ? (
            <p className={`${textStyles.micro} ${theme.textMuted} line-clamp-2`}>{fileLine}</p>
          ) : null}
          {!finished && progress > 0 && !isDownloading ? (
            <ReadProgressBar value={progress} />
          ) : null}
        </span>
      )}
    </button>
  );
}

export default React.memo(BookCoverTile);
