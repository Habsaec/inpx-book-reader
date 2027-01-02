import React from 'react';
import { ServerConfig } from '../types';
import type { StorageDirectory } from '../lib/storageDirectory';
import BookCover from './BookCover';
import {
  peekCoverMemory,
  peekPortraitMemory,
  isPortraitMissCached,
  resolveAuthorPortraitUrl,
  resolveCoverUrl,
} from '../lib/coverCache';
import { useEinkDatasetActive } from '../hooks/useEinkDatasetActive';

/**
 * Placeholder letters in the order the name is written on the card: the author key is the INPX form
 * `Surname,Name,Patronymic` and reads «Головачев Василий» → «ГВ»; a plain label uses its first two words; a single
 * word gives its first two letters (same rule as the web `authorInitials`).
 */
export function authorInitials(name: string): string {
  const raw = (name || '').split(':')[0].trim();
  const letter = (word: string | undefined) => (word ?? '').match(/\p{L}/u)?.[0]?.toLocaleUpperCase() ?? '';
  if (raw.includes(',')) {
    const [surname, given] = raw.split(',').map((part) => part.trim());
    const pair = `${letter(surname)}${letter(given)}`;
    if (pair) return pair;
  }
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${letter(words[0])}${letter(words[1])}`;
  return (words[0] ?? '').replace(/[^\p{L}]/gu, '').slice(0, 2).toLocaleUpperCase() || '?';
}

interface AuthorPortraitProps {
  authorName: string;
  serverConfig: ServerConfig;
  storageDirectory?: StorageDirectory | null;
  className?: string;
  size?: number;
  /** Fallback: cover of most popular book (server favorites parity). */
  coverBookId?: string | null;
  /** Skip network when server says author has no portrait (grouped endpoint). */
  hasPortrait?: boolean;
  /**
   * No portrait: up to three of the author's covers fanned out instead of the initials (author page,
   * like the web hero). Books with a server placeholder (`coverLqip`) should come first.
   */
  fanBooks?: Array<{ id: string; title?: string; coverLqip?: string }>;
}

/** Three small covers tilted around the bottom centre, inside the avatar's square (not clipped round). */
function AuthorCoverFan({
  books,
  size,
  className,
  serverConfig,
  storageDirectory,
}: {
  books: Array<{ id: string; title?: string; coverLqip?: string }>;
  size: number;
  className: string;
  serverConfig: ServerConfig;
  storageDirectory?: StorageDirectory | null;
}) {
  const picked = books.slice(0, 3);
  const n = picked.length;
  const w = Math.round(size * (n === 1 ? 0.62 : 0.5));
  const h = Math.round(w * 1.5);
  return (
    <span
      className={`relative inline-block shrink-0 ${className}`}
      style={{ width: size, height: size, minWidth: size, minHeight: size }}
      aria-hidden
    >
      {picked.map((book, i) => {
        const off = i - (n - 1) / 2;
        return (
          <span
            key={book.id}
            className="absolute overflow-hidden rounded-[3px] shadow-md"
            style={{
              width: w,
              height: h,
              left: '50%',
              bottom: Math.max(0, Math.round((size - h) / 2)),
              transformOrigin: '50% 110%',
              transform: `translateX(calc(-50% + ${off * 22}%)) rotate(${off * 10}deg)`,
              zIndex: 10 - Math.abs(off) * 2,
            }}
          >
            <BookCover
              bookId={book.id}
              serverConfig={serverConfig}
              storageDirectory={storageDirectory}
              variant="thumb"
              title={book.title || ''}
              placeholder={book.coverLqip}
              width={w}
              height={h}
              className="absolute inset-0 w-full h-full !rounded-none !border-0"
            />
          </span>
        );
      })}
    </span>
  );
}

function AvatarFrame({
  size,
  className,
  children,
}: {
  size: number;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={`relative inline-block shrink-0 overflow-hidden rounded-full bg-[var(--app-card-bg)] ${className}`}
      style={{ width: size, height: size, minWidth: size, minHeight: size, maxWidth: size, maxHeight: size }}
      aria-hidden
    >
      {children}
    </span>
  );
}

export default function AuthorPortrait({
  authorName,
  serverConfig,
  storageDirectory,
  className = '',
  size = 48,
  coverBookId,
  hasPortrait,
  fanBooks,
}: AuthorPortraitProps) {
  const coverId = coverBookId != null && String(coverBookId).trim() ? String(coverBookId) : '';
  const skipPortraitFetch = hasPortrait === false || isPortraitMissCached(authorName);
  const einkActive = useEinkDatasetActive();
  const [src, setSrc] = React.useState<string | null>(() =>
    skipPortraitFetch ? null : peekPortraitMemory(authorName),
  );
  const [coverSrc, setCoverSrc] = React.useState<string | null>(() =>
    coverId ? peekCoverMemory(coverId, 'thumb') : null,
  );
  const [portraitFailed, setPortraitFailed] = React.useState(false);
  const [coverFailed, setCoverFailed] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    setPortraitFailed(false);

    if (skipPortraitFetch) {
      setSrc(null);
      setPortraitFailed(true);
      return () => {
        cancelled = true;
      };
    }

    const mem = peekPortraitMemory(authorName);
    if (mem) {
      setSrc(mem);
      return () => {
        cancelled = true;
      };
    }
    setSrc(null);

    void resolveAuthorPortraitUrl({
      authorName,
      directory: storageDirectory,
      config: serverConfig,
      hasPortrait,
    }).then((url) => {
      if (cancelled) return;
      if (url) {
        setSrc(url);
        return;
      }
      setPortraitFailed(true);
    }).catch(() => {
      if (!cancelled) setPortraitFailed(true);
    });

    return () => {
      cancelled = true;
    };
  }, [
    authorName,
    hasPortrait,
    skipPortraitFetch,
    storageDirectory?.uri,
    serverConfig.url,
    serverConfig.username,
    serverConfig.password,
    serverConfig.deviceToken,
    serverConfig.connectionStatus,
  ]);

  React.useEffect(() => {
    if (!portraitFailed || !coverId) {
      setCoverSrc(coverId ? peekCoverMemory(coverId, 'thumb') : null);
      setCoverFailed(false);
      return;
    }

    let cancelled = false;
    setCoverFailed(false);

    const mem = peekCoverMemory(coverId, 'thumb');
    if (mem) {
      setCoverSrc(mem);
      return () => {
        cancelled = true;
      };
    }
    setCoverSrc(null);

    void resolveCoverUrl({
      bookId: coverId,
      variant: 'thumb',
      directory: storageDirectory,
      config: serverConfig,
    }).then((url) => {
      if (cancelled) return;
      if (url) {
        setCoverSrc(url);
        return;
      }
      setCoverFailed(true);
    }).catch(() => {
      if (!cancelled) setCoverFailed(true);
    });

    return () => {
      cancelled = true;
    };
  }, [
    portraitFailed,
    coverId,
    storageDirectory?.uri,
    serverConfig.url,
    serverConfig.username,
    serverConfig.password,
    serverConfig.deviceToken,
    serverConfig.connectionStatus,
    einkActive,
  ]);

  if (src && !portraitFailed) {
    return (
      <AvatarFrame size={size} className={className}>
        <img
          src={src}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          draggable={false}
          onError={() => {
            setPortraitFailed(true);
            setSrc(null);
          }}
        />
      </AvatarFrame>
    );
  }

  if (portraitFailed && fanBooks && fanBooks.length > 0) {
    return (
      <AuthorCoverFan
        books={fanBooks}
        size={size}
        className={className}
        serverConfig={serverConfig}
        storageDirectory={storageDirectory}
      />
    );
  }

  if (portraitFailed && coverSrc && !coverFailed) {
    return (
      <AvatarFrame size={size} className={className}>
        <img
          src={coverSrc}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          draggable={false}
          onError={() => setCoverFailed(true)}
        />
      </AvatarFrame>
    );
  }

  return (
    <AvatarFrame size={size} className={className}>
      <span
        className="absolute inset-0 flex items-center justify-center font-semibold text-[var(--app-muted)]"
        style={{ fontSize: Math.max(10, Math.round(size * 0.28)) }}
      >
        {authorInitials(authorName)}
      </span>
    </AvatarFrame>
  );
}
