import React from 'react';
import { ChevronRight, Layers, ListOrdered, Tags, User, Users } from 'lucide-react';
import { theme } from '../../lib/appTheme';
import { textStyles, motion, radii } from '../../ui/tokens';
import { getRecentBrowse, type RecentBrowseItem } from '../../lib/recentBrowseHistory';
import { displayAuthorName } from '../../lib/inpxClient';
import { type CatalogSubTab } from './catalogTypes';
import { t } from '../../i18n';

interface CatalogBrowseLandingProps {
  onOpenAuthor?: (name: string) => void;
  onOpenSeries?: (name: string) => void;
  onBrowseTab?: (tab: CatalogSubTab) => void;
  /** «Подборки» row; passed only when the server has collections (`/api/collections`). */
  onOpenCollections?: () => void;
}

const BROWSE_SHORTCUTS = [
  { id: 'authors' as const, label: t('common.authors'), icon: Users },
  { id: 'series' as const, label: t('common.seriesPlural'), icon: Layers },
  { id: 'genres' as const, label: t('common.genres'), icon: Tags },
];

export default function CatalogBrowseLanding({
  onOpenAuthor,
  onOpenSeries,
  onBrowseTab,
  onOpenCollections,
}: CatalogBrowseLandingProps) {
  const [recent, setRecent] = React.useState<RecentBrowseItem[]>([]);
  React.useEffect(() => {
    setRecent(getRecentBrowse(8));
  }, []);

  return (
    <div className="py-2 space-y-6 w-full max-w-[45rem] mx-auto">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-3">
        {BROWSE_SHORTCUTS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onBrowseTab?.(id)}
            className={`inpx-surface-card w-full min-h-[4.25rem] flex items-center gap-2 p-3 text-left ${radii.lg} ${theme.focusRing} ${motion.press} ${motion.colors}`}
          >
            <span className={`w-9 h-9 ${radii.md} ${theme.accentMuted} flex items-center justify-center shrink-0`}>
              <Icon className="w-4 h-4" aria-hidden />
            </span>
            <span className={`flex-1 min-w-0 [overflow-wrap:anywhere] ${textStyles.bodyBold} ${theme.text}`}>{label}</span>
            <ChevronRight className={`w-4 h-4 shrink-0 ${theme.textMuted}`} aria-hidden />
          </button>
        ))}
        {onOpenCollections ? (
          <button
            type="button"
            onClick={onOpenCollections}
            className={`inpx-surface-card w-full min-h-[4.25rem] flex items-center gap-2 p-3 text-left ${radii.lg} ${theme.focusRing} ${motion.press} ${motion.colors}`}
          >
            <span className={`w-9 h-9 ${radii.md} ${theme.accentMuted} flex items-center justify-center shrink-0`}>
              <ListOrdered className="w-4 h-4" aria-hidden />
            </span>
            <span className={`flex-1 min-w-0 [overflow-wrap:anywhere] ${textStyles.bodyBold} ${theme.text}`}>{t('common.collections')}</span>
            <ChevronRight className={`w-4 h-4 shrink-0 ${theme.textMuted}`} aria-hidden />
          </button>
        ) : null}
      </div>

      {recent.length > 0 && (onOpenAuthor || onOpenSeries) ? (
        <section className="space-y-3" aria-label={t('catalogBrowseLanding.recent')}>
          <h3 className={`${textStyles.sectionLabel} ${theme.text}`}>
            {t('catalogBrowseLanding.recent')}
          </h3>
          <div className={`inpx-surface-card ${radii.lg} overflow-hidden divide-y ${theme.divider}`}>
            {recent.map((item) => {
              const isAuthor = item.kind === 'author';
              const label = isAuthor
                ? displayAuthorName(item.name, item.displayName)
                : item.displayName || item.name;
              const KindIcon = isAuthor ? User : Layers;
              return (
                <button
                  key={`${item.kind}:${item.name}`}
                  type="button"
                  onClick={() => (isAuthor ? onOpenAuthor?.(item.name) : onOpenSeries?.(item.name))}
                  className={`w-full min-h-14 flex items-center gap-3 px-3.5 py-2.5 text-left ${theme.rowPress} ${theme.focusRing} ${motion.press}`}
                >
                  <span className={`w-8 h-8 ${radii.md} ${theme.panel} flex items-center justify-center shrink-0`}>
                    <KindIcon className={`w-4 h-4 ${theme.textMuted}`} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${textStyles.bodyBold} ${theme.text}`}>{label}</span>
                    <span className={`block ${textStyles.caption} ${theme.textMuted}`}>{isAuthor ? t('common.author') : t('common.series')}</span>
                  </span>
                  <ChevronRight className={`w-4 h-4 shrink-0 ${theme.textMuted}`} aria-hidden />
                </button>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
