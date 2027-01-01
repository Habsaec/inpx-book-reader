import React from 'react';
import {
  Star, BookMarked,
  BookOpen,
  Bookmark,
  CheckCircle2,
  ChevronRight,
  Download,
  FolderOpen,
  HardDrive,
  Heart,
  Highlighter,
  Library,
  Search,
  Plus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { theme } from '../../lib/appTheme';
import { motion, radii, textStyles } from '../../ui/tokens';
import { shelfKey, type UiShelf } from '../../lib/inpxClient';
import { useLongPress } from '../../hooks/useLongPress';
import ShelfHomeToggle from '../shelves/ShelfHomeToggle';
import SortableShelfList from '../shelves/SortableShelfList';
import { t } from '../../i18n';

export type LibrarySeg = 'reading' | 'downloaded' | 'local' | 'favorites' | 'want' | 'shelves' | 'read' | 'rated' | 'bookmarks' | 'notes';

export const LIBRARY_SEG_LABELS: Record<LibrarySeg, string> = {
  reading: t('libraryCollections.reading'),
  downloaded: t('common.onTheDevice'),
  local: t('libraryCollections.folders'),
  favorites: t('libraryCollections.favorites'),
  want: t('common.wantToRead'),
  shelves: t('common.shelves'),
  read: t('common.read'),
  rated: t('common.myRatings'),
  bookmarks: t('common.bookmarks'),
  notes: t('common.notes'),
};

const LIBRARY_GROUP: { seg: LibrarySeg; icon: LucideIcon }[] = [
  { seg: 'reading', icon: BookOpen },
  { seg: 'downloaded', icon: HardDrive },
  { seg: 'local', icon: FolderOpen },
  { seg: 'favorites', icon: Heart },
  { seg: 'want', icon: BookMarked },
  { seg: 'read', icon: CheckCircle2 },
  { seg: 'rated', icon: Star },
];

const NOTES_GROUP: { seg: LibrarySeg; icon: LucideIcon }[] = [
  { seg: 'bookmarks', icon: Bookmark },
  { seg: 'notes', icon: Highlighter },
];

function Row({
  icon: Icon,
  label,
  count,
  current,
  accent,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  count?: number;
  current?: boolean;
  accent?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={current || undefined}
      onClick={onClick}
      className={`w-full min-h-14 flex items-center gap-3.5 px-0.5 text-left border-b ${theme.divider} ${
        current ? 'bg-[var(--app-accent-soft)]' : theme.rowPress
      } ${theme.focusRing} ${motion.press}`}
    >
      <Icon className={`w-5 h-5 shrink-0 ${accent || current ? theme.accentText : theme.textMuted}`} aria-hidden />
      <span className={`flex-1 min-w-0 truncate ${textStyles.bodyBold} ${accent ? theme.accentText : theme.text}`}>{label}</span>
      {typeof count === 'number' ? (
        <span className={`shrink-0 ${textStyles.caption} tabular-nums ${theme.textMuted}`}>{count}</span>
      ) : null}
      <ChevronRight className={`w-5 h-5 shrink-0 ${theme.textMuted}`} aria-hidden />
    </button>
  );
}

function ShelfRow({
  shelf,
  current,
  onOpen,
  onDelete,
  onToggleHome,
  onToggleShared,
  onExportInpx,
}: {
  shelf: UiShelf;
  current: boolean;
  onOpen: () => void;
  onDelete?: () => void;
  onToggleHome?: () => void;
  onToggleShared?: () => void;
  onExportInpx?: () => void;
}) {
  // Delete on long-press, like a shelf card: no red bin on every row.
  const press = useLongPress(onOpen, onDelete);
  return (
    <div className={`flex flex-wrap items-center border-b ${theme.divider}`}>
    <button
      type="button"
      aria-current={current || undefined}
      {...press}
      aria-description={onDelete ? t('common.holdToDeleteTheShelf') : undefined}
      className={`flex-[1_1_13rem] min-w-0 min-h-14 py-2 flex items-center gap-2 px-0.5 text-left select-none ${
        current ? 'bg-[var(--app-accent-soft)]' : theme.rowPress
      } ${theme.focusRing} ${motion.press}`}
    >
      {shelf.kind === 'smart' ? (
        <Search className={`w-5 h-5 shrink-0 ${theme.accentText}`} aria-label={t('common.smartShelf')} />
      ) : (
        <Library className={`w-5 h-5 shrink-0 ${current ? theme.accentText : theme.textMuted}`} aria-hidden />
      )}
      <span className={`flex-1 min-w-0 [overflow-wrap:anywhere] ${textStyles.bodyBold} ${theme.text}`}>{shelf.name}{shelf.owner ? <span className={'block ' + textStyles.caption + ' ' + theme.textMuted}>{shelf.owner}</span> : null}</span>
      <span className={`shrink-0 ${textStyles.caption} tabular-nums ${theme.textMuted}`}>{shelf.bookCount ?? 0}</span>
      <ChevronRight className={`w-5 h-5 shrink-0 ${theme.textMuted}`} aria-hidden />
    </button>
    {(onToggleShared || onExportInpx || onToggleHome) && (
      <div className="ml-auto flex flex-wrap items-center justify-end">
        {onToggleShared ? (
          <button
            type="button"
            onClick={onToggleShared}
            aria-pressed={Boolean(shelf.isShared)}
            aria-label={shelf.isShared ? t('shelfCard.shareOff') : t('shelfCard.shareOn')}
            className={'shrink-0 px-3 flex items-center justify-center ' + theme.touchTarget + ' ' + theme.focusRing + ' ' + (shelf.isShared ? theme.accentText : theme.textMuted)}
          >
            <Users className="w-5 h-5" aria-hidden />
          </button>
        ) : null}
        {onExportInpx ? (
          <button
            type="button"
            onClick={onExportInpx}
            aria-label={t('shelves.exportInpx')}
            title={t('shelves.exportInpx')}
            className={'shrink-0 px-3 flex items-center justify-center ' + theme.touchTarget + ' ' + theme.focusRing + ' ' + theme.textMuted + ' ' + motion.press}
          >
            <Download className="w-5 h-5" aria-hidden />
          </button>
        ) : null}
        {onToggleHome ? <ShelfHomeToggle name={shelf.name} onHome={Boolean(shelf.onHome)} onToggle={onToggleHome} /> : null}
      </div>
    )}
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="mt-7 first:mt-2">
      <div className="mb-1.5">
        <h2 className={`${textStyles.captionBold} ${theme.textMuted}`}>{title}</h2>
        {/* Own line: beside the title it was cut off in the narrow tablet column. */}
        {hint ? <p className={`${textStyles.caption} ${theme.textMuted}`}>{hint}</p> : null}
      </div>
      <div className={`border-t ${theme.divider}`}>{children}</div>
    </section>
  );
}

/** «Мои книги» index: collections grouped like a library card catalogue, not a tab strip. */
export default function LibraryCollections({
  seg,
  activeShelfKey,
  highlightCurrent,
  counts,
  shelves,
  sharedShelves = [],
  onToggleShelfShared,
  queueCount = 0,
  onSelect,
  onSelectShelf,
  onRemoveShelf,
  onToggleShelfHome,
  onExportShelfInpx,
  onReorderShelves,
  onNewShelf,
  onOpenQueue,
}: {
  seg: LibrarySeg;
  activeShelfKey: string | null;
  /** Wide layout keeps the list beside the content, so the open collection is marked. */
  highlightCurrent: boolean;
  counts: Partial<Record<LibrarySeg, number>>;
  shelves: UiShelf[];
  sharedShelves?: UiShelf[];
  onToggleShelfShared?: (shelf: UiShelf) => void | Promise<void>;
  queueCount?: number;
  onSelect: (seg: LibrarySeg) => void;
  onSelectShelf: (shelf: UiShelf) => void;
  onRemoveShelf?: (shelf: UiShelf) => void;
  /** Server shelves only (numeric id): pin / unpin on the home page. */
  onToggleShelfHome?: (shelf: UiShelf) => void;
  /** Export a regular server shelf as INPX+books ZIP (GET /api/shelves/:id/export-inpx). */
  onExportShelfInpx?: (shelf: UiShelf) => void;
  /** Drag: the new order of one kind (`shelf:<id>` / `smart:<id>` keys). */
  onReorderShelves?: (keys: string[]) => void;
  onNewShelf?: () => void;
  onOpenQueue?: () => void;
}) {
  const isCurrent = (s: LibrarySeg) => highlightCurrent && seg === s && !(s === 'shelves' && activeShelfKey != null);
  const removeShelf = onRemoveShelf
    ? (shelf: UiShelf) => () => onRemoveShelf(shelf)
    : undefined;
  const renderShelfRow = (shelf: UiShelf) => (
    <ShelfRow
      key={shelfKey(shelf)}
      shelf={shelf}
      current={highlightCurrent && seg === 'shelves' && activeShelfKey === shelfKey(shelf)}
      onOpen={() => onSelectShelf(shelf)}
      onDelete={shelf.owner ? undefined : removeShelf?.(shelf)}
      onToggleShared={onToggleShelfShared && !shelf.owner && shelf.kind !== 'smart' && typeof shelf.id === 'number'
        ? () => { void onToggleShelfShared(shelf); } : undefined}
      onToggleHome={onToggleShelfHome && !shelf.owner && typeof shelf.id === 'number' ? () => onToggleShelfHome(shelf) : undefined}
      onExportInpx={onExportShelfInpx && shelf.kind !== 'smart' && typeof shelf.id === 'number' ? () => onExportShelfInpx(shelf) : undefined}
    />
  );
  return (
    <nav aria-label={t('libraryCollections.collections')}>
      {queueCount > 0 && onOpenQueue ? (
        <div className={`mt-2 border-y ${theme.divider}`}>
          <Row icon={Download} label={t('libraryCollections.downloadQueue')} count={queueCount} accent onClick={onOpenQueue} />
        </div>
      ) : null}
      <Group title={t('common.library')}>
        {LIBRARY_GROUP.map(({ seg: s, icon }) => (
          <Row
            key={s}
            icon={icon}
            label={LIBRARY_SEG_LABELS[s]}
            count={counts[s]}
            current={isCurrent(s)}
            onClick={() => onSelect(s)}
          />
        ))}
      </Group>
      <Group title={t('libraryCollections.fromBooks')}>
        {NOTES_GROUP.map(({ seg: s, icon }) => (
          <Row
            key={s}
            icon={icon}
            label={LIBRARY_SEG_LABELS[s]}
            count={counts[s]}
            current={isCurrent(s)}
            onClick={() => onSelect(s)}
          />
        ))}
      </Group>
      {shelves.length > 0 || onNewShelf ? <Group
        title={t('common.shelves')}
        hint={shelves.length > 0 && onRemoveShelf
          ? (onReorderShelves && shelves.length > 1 ? t('libraryCollections.dragToReorderHoldA') : t('libraryCollections.holdAShelfToDelete'))
          : undefined}
      >
        <SortableShelfList shelves={shelves} onReorder={onReorderShelves} renderRow={renderShelfRow} label={t('common.shelfOrder')} />
        {onNewShelf ? (
          shelves.length === 0 ? (
            <Row icon={Plus} label={t('common.createAShelf')} accent onClick={onNewShelf} />
          ) : (
            <button
              type="button"
              onClick={onNewShelf}
              title={t('common.createAShelf')}
              aria-label={t('common.createAShelf')}
              className={`inline-flex items-center justify-center w-12 h-12 mt-1 ${radii.md} ${theme.accentText} ${theme.focusRing} ${motion.press}`}
            >
              <Plus className="w-5 h-5" aria-hidden />
            </button>
          )
        ) : null}
      </Group> : null}
      {sharedShelves.length > 0 ? (
        <Group title={t('myBooksTab.sharedShelves')}>
          {sharedShelves.map(renderShelfRow)}
        </Group>
      ) : null}
    </nav>
  );
}
