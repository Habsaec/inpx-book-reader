import React from 'react';
import { ArrowLeft } from 'lucide-react';
import type { Book } from '../../types';
import { theme } from '../../lib/appTheme';
import type { CatalogViewMode } from '../../lib/catalogViewMode';
import { textStyles, touchMin } from '../../ui/tokens';
import { t, tn } from '../../i18n';
import { downloadedFolderView, existingDownloadedPath, type FolderSource } from '../../lib/downloadedFolders';
import { FolderCells } from './LocalFolderBrowser';

export function useBookFolders(books: Book[], source: FolderSource) {
  const [path, setPath] = React.useState<string[]>([]);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const scrollByDepth = React.useRef<number[]>([]);
  const view = React.useMemo(() => downloadedFolderView(books, path, source), [books, path, source]);

  React.useEffect(() => {
    if (path.length && !view.folders.length && !view.books.length) {
      setPath(existingDownloadedPath(books, path.slice(0, -1), source));
    }
  }, [books, source, path, view]);

  const openFolder = (name: string) => {
    scrollByDepth.current[path.length] = scrollRef.current?.scrollTop ?? 0;
    scrollByDepth.current.length = path.length + 1;
    setPath((p) => [...p, name]);
  };
  const goUp = React.useCallback(() => setPath((p) => p.slice(0, -1)), []);
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = scrollByDepth.current[path.length] ?? 0;
  }, [path]);
  return { path, setPath, view, scrollRef, goUp, openFolder };
}

export function BookFolderNavigation({ path, view, goUp, openFolder, viewMode }:
  ReturnType<typeof useBookFolders> & { viewMode: CatalogViewMode }) {
  return <>
    {path.length > 0 ? (
      <div className="mb-3">
        <button
          type="button"
          onClick={goUp}
          className={`${touchMin} -ml-1 px-1 inline-flex items-center gap-2 ${textStyles.captionBold} ${theme.accentText} ${theme.focusRing}`}
        >
          <ArrowLeft className="w-5 h-5" aria-hidden /> {t('common.back')}
        </button>
        <h2 className={`${textStyles.bookTitle} ${theme.text} break-words`}>{path[path.length - 1]}</h2>
        {path.length > 1 ? (
          <p className={`${textStyles.caption} ${theme.textMuted} truncate`}>{path.slice(0, -1).join(' › ')}</p>
        ) : null}
      </div>
    ) : null}
    {view.folders.length > 0 ? (
      <div className={view.books.length ? 'mb-4' : ''}>
        <FolderCells
          viewMode={viewMode}
          items={view.folders.map((folder) => ({
            key: folder.name,
            label: folder.name,
            hint: tn('common.booksCount', folder.count),
            onClick: () => openFolder(folder.name),
          }))}
        />
      </div>
    ) : null}
  </>;
}
