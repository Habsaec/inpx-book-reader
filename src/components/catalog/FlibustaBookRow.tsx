import React from 'react';
import { Check, MoreVertical, Star } from 'lucide-react';
import { Book, ServerConfig } from '../../types';
import type { StorageDirectory } from '../../lib/storageDirectory';
import { theme } from '../../lib/appTheme';
import { textStyles, motion } from '../../ui/tokens';
import BookCover from '../BookCover';
import CoverRatingBadge from '../CoverRatingBadge';
import ReadProgressBar from '../ReadProgressBar';
import DownloadStatusLabel from '../DownloadStatusLabel';
import { bookTitleWithoutVolume, seriesLabel, seriesVolumeLabel } from '../../lib/seriesLabel';
import { bookAuthorLabel } from '../../lib/importExternalBook';
import { isBookFinished } from '../../lib/bookOpenPolicy';
import ReadMark from '../ReadMark';
import { useBookDownloadProgress } from '../../hooks/useDownloadQueue';
import { t } from '../../i18n';

const COVER_W = 56;
const COVER_H = 84;

/** Cover list row — 120px: title, author, series, file, progress. */
function FlibustaBookRow({
  book,
  serverConfig,
  storageDirectory,
  isDownloaded,
  isDownloading,
  readProgress = 0,
  isRead = false,
  isSelected = false,
  onClick: onClickProp,
  onLongPress: onLongPressProp,
  onBookClick,
  onBookLongPress,
}: {
  book: Book;
  serverConfig?: ServerConfig | null;
  storageDirectory?: StorageDirectory | null;
  isDownloaded?: boolean;
  isDownloading?: boolean;
  downloadProgress?: number;
  readProgress?: number;
  isRead?: boolean;
  isSelected?: boolean;
  showFileExt?: boolean;
  onClick?: () => void;
  onLongPress?: () => void;
  /** Stable per-list handlers (called with the book) — keep the memoized row from re-rendering. */
  onBookClick?: (book: Book) => void;
  onBookLongPress?: (book: Book) => void;
}) {
  const downloadProgress = useBookDownloadProgress(book.id, Boolean(isDownloading));
  const onClick = onBookClick ? () => onBookClick(book) : onClickProp;
  const onLongPress = onBookLongPress ? () => onBookLongPress(book) : onLongPressProp;
  const longPressTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = React.useRef(false);

  const clearLongPress = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  React.useEffect(() => () => clearLongPress(), []);

  const titleText = bookTitleWithoutVolume(book);
  const authorText = bookAuthorLabel(book);
  const seriesName = seriesLabel(book);
  const volume = seriesVolumeLabel(book);
  const seriesText = seriesName ? `${seriesName}${volume ? t('common.vol', { volume }) : ''}` : volume ? t('common.volN', { volume }) : '';
  const fileLine = [book.ext?.toUpperCase(), book.year ? String(book.year) : ''].filter(Boolean).join(' · ');
  const rating = Math.max(0, Math.min(5, Math.round(Number(book.rating) || 0)));
  const progress = Math.max(0, Math.min(100, Math.round(readProgress || book.readProgress || 0)));
  const finished = isBookFinished(progress, isRead);

  return (
    <div
      className={`w-full flex items-stretch min-h-[7.5rem] border-b last:border-b-0 ${theme.divider} ${
        isSelected ? theme.accentMuted : ''
      }`}
    >
      <button
        type="button"
        onClick={() => {
          if (longPressFired.current) {
            longPressFired.current = false;
            return;
          }
          onClick?.();
        }}
        onPointerDown={() => {
          if (!onLongPress) return;
          longPressFired.current = false;
          clearLongPress();
          longPressTimer.current = setTimeout(() => {
            longPressFired.current = true;
            onLongPress();
          }, 420);
        }}
        onPointerUp={clearLongPress}
        onPointerLeave={clearLongPress}
        onPointerCancel={clearLongPress}
        aria-pressed={isSelected || undefined}
        className={`flex-1 min-w-0 flex items-center gap-3.5 px-1.5 py-1 text-left rounded-[var(--app-radius-md)] ${theme.rowPress} ${motion.press} ${theme.focusRing}`}
      >
        <span className="book-cover w-[60px] h-[90px] shrink-0 relative">
          <span className="book-cover-inner">
            <BookCover
              bookId={book.id}
              title={titleText}
              author={authorText}
              placeholder={book.coverLqip}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              variant="thumb"
              width={COVER_W}
              height={COVER_H}
              className="absolute inset-0 w-full h-full !rounded-none !border-0"
            />
          </span>
          {rating > 0 ? <CoverRatingBadge rating={rating} coverWidthPx={60} /> : null}
          {isSelected ? (
            <span className="absolute top-1 right-1 z-[2] w-5 h-5 rounded-full bg-[var(--app-accent)] text-[var(--app-button-fg,white)] flex items-center justify-center">
              <Check className="w-3 h-3" strokeWidth={3} aria-hidden />
            </span>
          ) : finished ? (
            <ReadMark className="top-1 right-1" />
          ) : null}
        </span>
        <span className="flex-1 min-w-0 flex flex-col justify-center gap-0.5 py-2">
          <span className={`${textStyles.bookTitle} text-[1.0625rem] leading-[1.375rem] line-clamp-2 ${theme.text}`}>{titleText}</span>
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
          {authorText ? (
            <span className={`${textStyles.caption} ${theme.textMuted} truncate`}>{authorText}</span>
          ) : null}
          {seriesText ? (
            <span className={`${textStyles.micro} ${theme.textMuted} truncate`}>{seriesText}</span>
          ) : null}
          {rating > 0 || fileLine ? (
            <span className={`${textStyles.micro} ${theme.textMuted} flex items-center gap-1 min-w-0`}>
              {rating > 0 ? (
                <span className={`inpx-eink-only-rating items-center gap-1 shrink-0 font-semibold ${theme.text}`} aria-label={t('common.ratingOf5', { rating })}>
                  <Star className="w-3.5 h-3.5 fill-current text-[var(--app-star)]" aria-hidden />
                  <span className="tabular-nums">{rating}</span>
                </span>
              ) : null}
              {rating > 0 && fileLine ? <span className="inpx-eink-only-rating" aria-hidden>·</span> : null}
              {fileLine ? <span className="truncate">{fileLine}</span> : null}
            </span>
          ) : null}
          {isDownloading ? (
            <span className="flex items-center gap-2">
              <span
                className="flex-1 min-w-0 h-1 rounded-full bg-[var(--app-progress-track,var(--app-border))] overflow-hidden"
                role="progressbar"
                aria-valuenow={Math.round(downloadProgress)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t('common.downloadProgress')}
              >
                <span className={`block h-full ${theme.progress}`} style={{ width: `${Math.max(4, downloadProgress)}%` }} />
              </span>
              <span className={`shrink-0 ${textStyles.caption} tabular-nums ${theme.textMuted}`}>
                {Math.round(downloadProgress)}%
              </span>
            </span>
          ) : !finished && progress > 0 ? (
            <ReadProgressBar value={progress} />
          ) : (
            <DownloadStatusLabel
              isDownloaded={Boolean(isDownloaded)}
              isDownloading={Boolean(isDownloading)}
              showNotDownloaded={false}
            />
          )}
        </span>
      </button>
      {onLongPress ? (
        <button
          type="button"
          aria-label={t('common.moreActions')}
          className={`shrink-0 min-h-12 min-w-12 self-center inline-flex items-center justify-center ${theme.textMuted} ${theme.rowPress} ${motion.press} ${theme.focusRing}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onLongPress();
          }}
        >
          <MoreVertical className="w-4 h-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

export default React.memo(FlibustaBookRow);
