import React from 'react';
import { ChevronDown } from 'lucide-react';
import { getLocale, t, tn } from '../i18n';
import { theme } from '../lib/appTheme';
import type { ServerConfig } from '../types';
import type { StorageDirectory } from '../lib/storageDirectory';
import BookCover from './BookCover';

export type ReadMode = 'series' | 'author' | 'date' | 'all';
type Entry = { title: string; author?: string; series?: string; seriesDisplay?: string; seriesNo?: number | string; readAt?: string };

export function groupReadBooks<T extends Entry>(books: T[], mode: Exclude<ReadMode, 'all'>) {
  const groups = new Map<string, { key: string; title: string; author: string; books: T[] }>();
  const locale = getLocale();
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const calendar = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  for (const book of books) {
    const series = book.series?.trim() || '';
    const author = book.author || t('readGroup.unknown');
    const month = /^\d{4}-(0[1-9]|1[0-2])/.exec(book.readAt || '')?.[0] || '';
    const key = (mode === 'date' ? month : mode === 'author' ? author : series).toLowerCase();
    if (!groups.has(key)) {
      const title = mode === 'date' ? (month ? calendar.format(new Date(month + '-01')) : t('readGroup.undated'))
        : mode === 'author' ? author : book.seriesDisplay || series || t('readGroup.single');
      groups.set(key, { key, title, author: mode === 'series' && series ? author : '', books: [] });
    }
    const group = groups.get(key)!;
    if (group.author !== author) group.author = '';
    group.books.push(book);
  }
  const result = [...groups.values()];
  result.sort((a, b) => Number(!a.key) - Number(!b.key) ||
    (mode === 'date' ? b.key.localeCompare(a.key) : collator.compare(a.title, b.title)));
  for (const group of result) {
    group.books.sort((a, b) => mode === 'date' ? String(b.readAt || '').localeCompare(a.readAt || '') :
      collator.compare(a.series || '', b.series || '') ||
      collator.compare(String(a.seriesNo || ''), String(b.seriesNo || '')) ||
      collator.compare(a.title, b.title));
  }
  return result;
}

export default function ReadGroups<T extends Entry & { id: string }>({ books, mode, serverConfig, storageDirectory, children }: {
  books: T[];
  mode: Exclude<ReadMode, 'all'>;
  serverConfig: ServerConfig;
  storageDirectory?: StorageDirectory | null;
  children: (books: T[]) => React.ReactNode;
}) {
  const groups = React.useMemo(() => groupReadBooks(books, mode), [books, mode]);
  const [expanded, setExpanded] = React.useState(new Set<string>());
  return <>{groups.map(({ key, title, author, books: part }) => {
    const open = expanded.has(key);
    return <section key={key} className="border-b border-[color:var(--app-border)]">
      <button type="button" aria-expanded={open} className={`w-full flex items-center gap-3 text-left py-3 ${theme.focusRing}`}
        onClick={() => setExpanded(prev => {
          const next = new Set(prev);
          if (next.has(key)) next.delete(key); else next.add(key);
          return next;
        })}>
        <span aria-hidden className="relative w-14 h-12 shrink-0">
          {part.slice(0, 3).map((book, i) => <span key={book.id} style={{ left: i * 11, zIndex: 3 - i }}
            className="absolute top-0 w-8 h-12 overflow-hidden rounded-sm shadow">
            <BookCover bookId={book.id} serverConfig={serverConfig} storageDirectory={storageDirectory}
              variant="thumb" title={book.title} className="absolute inset-0 w-full h-full !rounded-none" />
          </span>)}
        </span>
        <span className={`min-w-0 flex-1 font-semibold break-words first-letter:uppercase ${theme.text}`}>{title}
          {author && <span className={`block text-xs font-normal mt-1 ${theme.textMuted}`}>{author}</span>}
        </span>
        <span className={`text-xs ${theme.textMuted}`}>{tn('common.booksShort', part.length)}</span>
        <ChevronDown aria-hidden className={`size-4 shrink-0 ${theme.textMuted} ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="pb-4">{mode === 'author' ? groupReadBooks(part, 'series').map(section =>
        <div key={section.key}><h4 className={`py-2 text-sm font-semibold ${theme.textMuted}`}>{section.title}</h4>
          {children(section.books)}</div>) : children(part)}</div>}
    </section>;
  })}</>;
}
