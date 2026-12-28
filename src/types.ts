export interface Book {
  readAt?: string;
  editionCount?: number;
  sentToEreader?: boolean;
  id: string;
  title: string;
  /** Joined display line, e.g. "Винокуров Юрий, Сапфир Олег". */
  author: string;
  /** One name per person. Facet lookup uses these, not the joined line. */
  authors?: string[];
  workTitles?: string[];
  genre?: string;
  subgenre?: string;
  series?: string;
  /** Human-cased series name from the INPX index (`seriesList[].displayName`); `series` stays the lookup key */
  seriesDisplay?: string;
  seriesNo?: number;
  /** Raw volume label for UI (may be non-numeric, e.g. "1-2") */
  seriesNoLabel?: string;
  ext: string;
  size?: number;
  /** Server download formats for this book (`epub2`, `fb2zip`, …); absent for local files. */
  downloadFormats?: string[];
  description?: string;
  date?: string;
  genresDisplay?: string[];
  /** INPX genre codes (`genres` field), used to filter «Вне серий» locally. */
  genreCodes?: string[];
  coverUrl?: string;
  content?: string; // Parsed chapters JSON (in-app storage only)
  localFileName?: string; // Relative path in picked folder, e.g. "Author/Series/1-Title.fb2"
  storageUri?: string;
  chaptersPath?: string; // Parsed chapters in .inpx-reader/{safeBookIdFileKey}.json
  rating?: number; // Public rating
  userRating?: number; // User personal rating (1-5)
  downloadsCount?: number;
  year?: number;
  /** INPX language code, e.g. `ru`. */
  lang?: string;
  isFavorite?: boolean;
  shelves?: string[]; // IDs of shelves this book belongs to
  contentUrl?: string; // Real OPDS download URL
  readProgress?: number; // 0–100, from server or local sync
  /** Server cover tones (additive, once the server has seen the cover): dominant `#rrggbb`. */
  coverColor?: string;
  /** 8×12 WebP data URI shown while the real cover loads. */
  coverLqip?: string;
}

export interface Author {
  id: string;
  name: string;
  bookCount?: number;
}

export interface Genre {
  code: string;
  name: string;
  count?: number;
}

export interface Series {
  name: string;
  bookCount?: number;
}

export interface ReadingProgress {
  bookId: string;
  bookTitle: string;
  authorName: string;
  currentChapter: number;
  percentage: number; // 0 to 100
  scrollPosition: number;
  charPosition: number; // For precise word alignment
  lastRead: number; // Timestamp
  finished: boolean;
}

export interface Bookmark {
  id: string;
  bookId: string;
  title: string;
  text: string;
  charPosition: number;
  chapter?: number;
  percentage: number;
  createdAt: number;
  note?: string; // Custom user note attached to bookmark
}

export interface Highlight {
  id: string;
  bookId: string;
  text: string;
  color: 'yellow' | 'green' | 'blue' | 'pink' | 'purple';
  charPosition: number;
  chapter?: number;
  createdAt: number;
}

export interface ServerConfig {
  url: string;
  username?: string;
  password?: string;
  /** Bearer token from POST /api/auth/device (Android keystore) */
  deviceToken?: string;
  deviceTokenId?: string;
  connectionStatus: 'connected' | 'disconnected' | 'testing';
  /** Prefer LAN URL on home Wi-Fi, then Tailscale/other URLs. */
  autoSwitch?: boolean;
  localSsid?: string;
  localUrl?: string;
  alternateUrls?: string[];
}

export interface SyncData {
  progressList: ReadingProgress[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  updatedAt: number;
}

export interface SyncState {
  syncKey: string;
  lastSynced: number;
  status: 'idle' | 'syncing' | 'error' | 'success';
}

export interface Shelf {
  id: string;
  name: string;
  bookIds: string[];
}

export interface Review {
  id: string;
  bookId: string;
  username: string;
  text: string;
  rating: number;
  date: string;
}
