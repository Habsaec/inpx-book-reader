import React from 'react';
import { Play, Star } from 'lucide-react';
import { theme } from '../lib/appTheme';
import { textStyles, elevation } from '../ui/tokens';
import Button from '../ui/Button';
import { SheetDragHandle, sheetPanelClass } from '../ui/SheetChrome';
import DragSheet from '../ui/DragSheet';
import BookCover from './BookCover';
import { fetchBookRating, setBookRatingApi } from '../lib/inpxClient';
import type { NextInSeriesResult } from '../lib/seriesNavigation';
import type { Book, ServerConfig } from '../types';
import type { StorageDirectory } from '../lib/storageDirectory';
import { t } from '../i18n';

interface NextInSeriesSheetProps {
  open: boolean;
  result: NextInSeriesResult | null;
  serverConfig: ServerConfig;
  storageDirectory?: StorageDirectory | null;
  onClose: () => void;
  onContinue: (book: Book) => void;
  onOpenSeries: (seriesName: string) => void;
}

export default function NextInSeriesSheet({
  open,
  result,
  serverConfig,
  storageDirectory,
  onClose,
  onContinue,
}: NextInSeriesSheetProps) {
  const resultRef = React.useRef(result);
  if (result) resultRef.current = result;
  const shown = result ?? resultRef.current;

  const currentId = shown?.current?.id ?? '';
  const [rating, setRating] = React.useState<number | null>(null);
  const [ratingStatus, setRatingStatus] = React.useState('');
  /** A rating tap invalidates an in-flight GET so a slow answer cannot roll the stars back. */
  const ratingSeqRef = React.useRef(0);
  const offline = (typeof navigator !== 'undefined' && navigator.onLine === false)
    || serverConfig.connectionStatus !== 'connected';

  React.useEffect(() => {
    if (!open || !result || !currentId || !serverConfig?.url || offline) {
      setRating(null);
      setRatingStatus('');
      return;
    }
    let cancelled = false;
    const seq = ++ratingSeqRef.current;
    setRatingStatus('');
    void fetchBookRating(serverConfig, currentId)
      .then((val) => {
        if (!cancelled && seq === ratingSeqRef.current) setRating(val);
      })
      .catch(() => {
        if (!cancelled && seq === ratingSeqRef.current) setRating(null);
      });
    return () => { cancelled = true; };
  }, [open, result, currentId, serverConfig, offline]);

  const handleRate = React.useCallback(async (star: number) => {
    if (!currentId || !serverConfig?.url || offline) return;
    const prev = rating ?? 0;
    const target = star === prev ? 0 : star;
    const seq = ++ratingSeqRef.current;
    setRating(target);
    try {
      const saved = await setBookRatingApi(serverConfig, currentId, target);
      if (seq !== ratingSeqRef.current) return;
      setRating(saved);
      setRatingStatus(saved > 0 ? t('nextInSeriesSheet.ratingSaved') : t('nextInSeriesSheet.ratingCleared'));
    } catch {
      if (seq === ratingSeqRef.current) setRating(prev);
    }
  }, [currentId, rating, serverConfig, offline]);

  if (!shown) return null;

  const { next, seriesDisplayName, current } = shown;
  const nextNo = next.seriesNo;

  return (
    <DragSheet
      open={open && Boolean(result)}
      onClose={onClose}
      labelledBy="next-series-title"
      className={`${sheetPanelClass} px-5 pt-4 ${elevation.sheet}`}
    >
        <SheetDragHandle />
        <div className="flex items-center justify-between mb-3">
          <h2 id="next-series-title" className={textStyles.title}>
            {t('nextInSeriesSheet.readOn')}
          </h2>
        </div>

        <p className={`${textStyles.caption} ${theme.textMuted} mb-4`}>
          {t('nextInSeriesSheet.message', { current: current.title, series: seriesDisplayName, next: next.title })}
          {nextNo != null ? t('nextInSeriesSheet.vol', { nextNo }) : ''}
        </p>

        {rating !== null && (
          <div className={`mb-4 rounded-xl ${theme.cardSecondary} px-3.5 py-2.5`}>
            <div className="flex items-center justify-between mb-1.5">
              <span className={`${textStyles.caption} ${theme.textMuted}`}>
                {t('nextInSeriesSheet.rateFinished')}
              </span>
              {ratingStatus && (
                <span className={`${textStyles.caption} ${theme.accentText}`}>{ratingStatus}</span>
              )}
            </div>
            <div className="flex items-center justify-center gap-1" role="group" aria-label={t('nextInSeriesSheet.rateFinished')}>
              {[1, 2, 3, 4, 5].map((star) => {
                const active = star <= rating;
                return (
                  <button
                    key={star}
                    type="button"
                    onClick={() => void handleRate(star)}
                    aria-label={`${star} / 5`}
                    aria-pressed={star === rating}
                    className="p-2 rounded-lg active:scale-95 transition-transform"
                  >
                    <Star
                      className={`w-6 h-6 ${active ? 'fill-amber-400 text-amber-400' : theme.textMuted}`}
                      aria-hidden
                    />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex gap-3 mb-5">
          <div className="book-cover w-20 shrink-0 aspect-[2/3]">
            <span className="book-cover-inner">
              <BookCover
                bookId={next.id}
                title={next.title}
                author={next.author}
                serverConfig={serverConfig}
                storageDirectory={storageDirectory}
                className="absolute inset-0 w-full h-full !rounded-none !border-0"
              />
            </span>
          </div>
          <div className="min-w-0 flex-1">
            {nextNo != null && (
              <p className={`${textStyles.caption} ${theme.accentText} mb-1`}>{t('common.volume')} {nextNo}</p>
            )}
            <p className={`${textStyles.bookTitle} line-clamp-3`}>{next.title}</p>
            <p className={`${textStyles.caption} ${theme.textMuted} mt-1 truncate`}>{next.author}</p>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Button
            variant="primary"
            fullWidth
            onClick={() => {
              onContinue(next);
              onClose();
            }}
          >
            <Play className="w-4 h-4 mr-1.5" aria-hidden />
            {t('common.readAction')}
          </Button>
          <Button variant="ghost" fullWidth onClick={onClose}>
            {t('nextInSeriesSheet.later')}
          </Button>
        </div>
    </DragSheet>
  );
}
