import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { theme } from '../../lib/appTheme';
import { radii, motion } from '../../ui/tokens';
import { t, tn, formatNumber } from '../../i18n';

interface CatalogPaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  isAppDark: boolean;
}

export default function CatalogPagination({
  page,
  pageSize,
  total,
  onPageChange,
}: CatalogPaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => setOpen(false), [page, totalPages]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  if (totalPages <= 1) return null;

  const start = Math.max(1, Math.min(page - 2, totalPages - 5));
  const pages = Array.from({ length: Math.min(totalPages, 6) }, (_, index) => start + index);
  const btn = `min-w-10 min-h-11 px-2 ${radii.button} text-sm font-semibold ${theme.chip} ${theme.chipHover} ${theme.focusRing} ${motion.press} disabled:opacity-40`;
  const arrow = (target: number, label: string, symbol: string, edge = false) => (
    <button type="button" className={`${btn} ${edge ? 'hidden @[365px]:block' : ''}`}
      disabled={target < 1 || target > totalPages || target === page}
      onClick={() => onPageChange(target)} aria-label={label}>
      <span className="text-xl" aria-hidden>{symbol}</span>
    </button>
  );

  return (
    <div className="@container flex flex-wrap gap-1 mt-4 mb-2 justify-center items-center">
      <div className="relative" ref={picker} onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}>
        <button ref={trigger} type="button" className={`${btn} inline-flex items-center gap-1 whitespace-nowrap`}
          aria-expanded={open} onClick={() => setOpen(!open)}>
          {tn('catalogPagination.count', totalPages, { n: formatNumber(totalPages) })}
          <ChevronDown size={14} aria-hidden className={open ? 'rotate-180' : ''} />
        </button>
        {open && (
          <form className={`absolute bottom-full left-0 z-20 mb-2 w-56 p-3 rounded-xl shadow-lg ${theme.sheet} ${theme.text}`}
            onSubmit={(event) => {
              event.preventDefault();
              const input = event.currentTarget.elements.namedItem('page') as HTMLInputElement;
              const raw = input.value.trim();
              if (!/^\d+$/.test(raw)) {
                input.focus();
                input.select();
                return;
              }
              const parsed = Number.parseInt(raw, 10);
              const target = Math.max(1, Math.min(totalPages, parsed));
              setOpen(false);
              if (target !== page) onPageChange(target);
            }}>
            <label className="block text-sm font-semibold">
              {t('catalogPagination.jump')}
              <input autoFocus type="text" name="page" inputMode="numeric" pattern="[0-9]*" enterKeyHint="go"
                autoComplete="off" defaultValue={page} onFocus={(event) => event.currentTarget.select()}
                aria-label={t('catalogPagination.page', { total: totalPages })}
                className={`block mt-2 w-[calc(100%-56px)] min-h-11 rounded-md px-2 text-base ${theme.input} ${theme.inputFocus}`} />
            </label>
            <button type="submit" className={`absolute right-3 bottom-3 min-h-11 min-w-12 ${radii.button} ${theme.accentBg}`}>OK</button>
          </form>
        )}
      </div>
      {arrow(1, t('catalogPagination.first'), '«', true)}
      {arrow(page - 1, t('catalogPagination.previousPage'), '‹')}
      {pages.map(item => item === page ? (
        <span key={item} aria-current="page" className={`inline-flex items-center justify-center min-w-10 min-h-11 px-2 ${radii.button} text-sm font-semibold ${theme.accentActive}`}>
          {item}
        </span>
      ) : (
        <button key={item} type="button" className={`${btn} hidden ${Math.abs(item - page) > 1 ? '@[720px]:block' : '@[535px]:block'}`}
          onClick={() => onPageChange(item)}>{item}</button>
      ))}
      {arrow(page + 1, t('catalogPagination.nextPage'), '›')}
      {arrow(totalPages, t('catalogPagination.last'), '»', true)}
    </div>
  );
}
