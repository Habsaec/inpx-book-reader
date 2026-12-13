import React from 'react';
import { theme } from '../lib/appTheme';
import { textStyles, semantic, motion, radii, elevation } from '../ui/tokens';
import { ChevronRight, Check, Download, Trash2, CloudUpload } from 'lucide-react';
import { Book, ServerConfig } from '../types';
import type { StorageDirectory } from '../lib/storageDirectory';
import BookCover from './BookCover';
import CoverRatingBadge from './CoverRatingBadge';
import ReadProgressBar from './ReadProgressBar';
import DownloadStatusLabel from './DownloadStatusLabel';
import BookMetaSummary from './BookMetaSummary';
import { cleanFileLikeTitle } from '../lib/seriesLabel';
import { t } from '../i18n';

interface LiteBookRowProps {
  book: Book;
  serverConfig?: ServerConfig | null;
  storageDirectory?: StorageDirectory | null;
  isRead?: boolean;
  readProgress?: number;
  isDownloaded?: boolean;
  showDownloadStatus?: boolean;
  showDownloadButton?: boolean;
  isDownloading?: boolean;
  hasPendingSync?: boolean;
  onDownload?: () => void;
  isAppDark?: boolean;
  onClick?: () => void;
  subtitle?: string;
  onRemove?: () => void;
  removeLabel?: string;
  compact?: boolean;
  onLongPress?: () => void;
}

const LONG_PRESS_MS = 420;

export default function LiteBookRow({
  book,
  serverConfig,
  storageDirectory,
  isRead = false,
  readProgress = 0,
  isDownloaded = false,
  showDownloadStatus = false,
  showDownloadButton = false,
  isDownloading = false,
  hasPendingSync = false,
  onDownload,
  onClick,
  onLongPress,
  subtitle,
  onRemove,
  removeLabel = t('common.delete'),
  compact = false,
}: LiteBookRowProps) {
  const progress = isRead ? 100 : Math.max(readProgress, 0);
  const isFullyRead = isRead || progress >= 100;
  const longPressTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = React.useRef(false);

  const clearLongPress = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handlePointerDown = () => {
    if (!onLongPress) return;
    longPressFired.current = false;
    clearLongPress();
    longPressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      onLongPress();
    }, LONG_PRESS_MS);
  };

  const handleClick = () => {
    if (longPressFired.current) {
      longPressFired.current = false;
      return;
    }
    onClick?.();
  };

  React.useEffect(() => () => clearLongPress(), []);

  const metaColor = theme.textMuted;
  const titleColor = theme.text;
  const coverW = compact ? 64 : 72;
  const coverH = compact ? 96 : 108;

  return (
    <div className={`flex items-center gap-3 mb-3 p-3 ${radii.lg} ${theme.card} ${elevation.card}`}>
      <button
        type="button"
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        onPointerUp={clearLongPress}
        onPointerLeave={clearLongPress}
        onPointerCancel={clearLongPress}
        aria-label={onClick ? t('liteBookRow.open', { title: book.title }) : undefined}
        className={`flex flex-1 min-w-0 items-center gap-3.5 text-left select-none touch-manipulation ${radii.md} ${theme.rowPress} ${motion.bookPress} ${theme.focusRing}`}
      >
        <div
          className={`book-cover shrink-0 pointer-events-none ${compact ? 'w-16 h-24' : 'w-[72px] h-[108px]'}`}
        >
          <span className="book-cover-inner">
            <BookCover
              bookId={book.id}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              variant="thumb"
              placeholder={book.coverLqip}
              title={book.title}
              author={book.author}
              width={coverW}
              height={coverH}
              className="absolute inset-0 w-full h-full !rounded-none !border-0"
            />
            {isFullyRead && (
              <span
                className="absolute bottom-1 right-1 z-[6] w-5 h-5 rounded-full bg-[var(--app-success)] text-white flex items-center justify-center shadow-sm border border-white/30"
                title={t('common.read')}
                aria-label={t('common.read')}
              >
                <Check className="w-3 h-3" strokeWidth={3} />
              </span>
            )}
          </span>
          {Number(book.rating) > 0 ? <CoverRatingBadge rating={Number(book.rating)} coverWidthPx={coverW} /> : null}
        </div>

        <span className="flex-1 min-w-0 block pointer-events-none text-left">
          <span className={`block line-clamp-2 ${textStyles.bookTitle} ${compact ? 'text-sm' : ''} ${titleColor}`}>
            {cleanFileLikeTitle(book.title)}
          </span>

          <span className={`block text-xs leading-snug mt-1 truncate ${metaColor}`}>
            {book.author}
          </span>

          {subtitle ? (
            <span className={`block ${textStyles.label} mt-0.5 truncate ${metaColor}`}>{subtitle}</span>
          ) : null}

          <span className="block mt-1">
            <BookMetaSummary book={book} compact={compact} />
          </span>

          {hasPendingSync && (
            <span className={`inline-flex items-center gap-0.5 mt-0.5 ${textStyles.microBold} ${semantic.warning}`} title={t('liteBookRow.waitingForSync')}>
              <CloudUpload className="w-3 h-3" aria-hidden />
              {t('liteBookRow.sync')}
            </span>
          )}

          {showDownloadStatus ? (
            <span className="block mt-1">
              <DownloadStatusLabel
                isDownloaded={isDownloaded}
                isDownloading={isDownloading}
                showNotDownloaded
              />
            </span>
          ) : null}

          {progress > 0 ? (
            <span className="block mt-1.5">
              <ReadProgressBar value={progress} showLabel={!isFullyRead && progress > 0} />
              {isFullyRead && (
                <span className={`block ${textStyles.labelBold} mt-0.5 ${titleColor}`}>{t('common.read')}</span>
              )}
            </span>
          ) : isRead ? (
            <span className={`block ${textStyles.labelBold} mt-1 ${titleColor}`}>{t('common.read')}</span>
          ) : null}
        </span>
      </button>

      {showDownloadButton && onDownload ? (
        <button
          type="button"
          disabled={isDownloading}
          onClick={(e) => {
            e.stopPropagation();
            onDownload();
          }}
          className={`shrink-0 ${theme.touchTarget} ${radii.button} flex items-center justify-center ${theme.accentBg} disabled:opacity-50 disabled:cursor-not-allowed ${motion.press} ${theme.focusRing}`}
          title={t('common.download')}
          aria-label={t('common.download')}
        >
          <Download className="w-4 h-4" aria-hidden />
        </button>
      ) : onRemove ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className={`shrink-0 ${theme.touchTarget} ${radii.button} flex items-center justify-center text-[var(--app-danger)] hover:bg-[color-mix(in_srgb,var(--app-danger)_10%,transparent)] active:bg-[color-mix(in_srgb,var(--app-danger)_15%,transparent)] ${motion.press} ${theme.focusRing}`}
          title={removeLabel}
          aria-label={removeLabel}
        >
          <Trash2 className="w-4 h-4" aria-hidden />
        </button>
      ) : (
        <ChevronRight className={`w-5 h-5 shrink-0 ${metaColor} pointer-events-none`} aria-hidden />
      )}
    </div>
  );
}
