import type { Book } from '../types';
import { t } from '../i18n';

export type DemoBookSort = 'rating' | 'downloads' | 'title' | 'year' | 'size';
export type AuthorSeriesSort = 'rating' | 'count' | 'name';

export interface LocalAuthorAgg {
  name: string;
  bookCount: number;
  avgRating: number;
  totalDownloads: number;
  books: Book[];
}

export interface LocalSeriesAgg {
  name: string;
  bookCount: number;
  avgRating: number;
  totalDownloads: number;
  books: Book[];
}

export interface LocalSubgenreAgg {
  name: string;
  count: number;
  avgRating: number;
  books: Book[];
}

export interface LocalGenreAgg {
  name: string;
  count: number;
  avgRating: number;
  subgenres: Record<string, LocalSubgenreAgg>;
}

export function buildLocalAggregations(
  booksList: Book[],
  authorSortBy: AuthorSeriesSort,
  seriesSortBy: AuthorSeriesSort,
): { authors: LocalAuthorAgg[]; series: LocalSeriesAgg[]; genres: LocalGenreAgg[] } {
  const authorsMap = new Map<string, { books: Book[]; rated: number; totalRating: number; totalDownloads: number }>();
  const seriesMap = new Map<string, { books: Book[]; rated: number; totalRating: number; totalDownloads: number }>();
  const genreTree: Record<string, LocalGenreAgg> = Object.create(null);

  for (const book of booksList) {
    const authorName = book.author || t('common.unknownAuthor');
    const authorData = authorsMap.get(authorName) || { books: [], rated: 0, totalRating: 0, totalDownloads: 0 };
    authorData.books.push(book);
    if (book.rating) { authorData.totalRating += book.rating; authorData.rated++; }
    authorData.totalDownloads += book.downloadsCount || 0;
    authorsMap.set(authorName, authorData);

    if (book.series) {
      const seriesData = seriesMap.get(book.series) || { books: [], rated: 0, totalRating: 0, totalDownloads: 0 };
      seriesData.books.push(book);
      if (book.rating) { seriesData.totalRating += book.rating; seriesData.rated++; }
      seriesData.totalDownloads += book.downloadsCount || 0;
      seriesMap.set(book.series, seriesData);
    }

    const parentGenre = book.genre || t('common.genreOther');
    const childGenre = book.subgenre || t('common.genreMisc');

    if (!genreTree[parentGenre]) {
      genreTree[parentGenre] = { name: parentGenre, count: 0, avgRating: 0, subgenres: Object.create(null) };
    }
    const pGenre = genreTree[parentGenre];
    pGenre.count += 1;

    if (!pGenre.subgenres[childGenre]) {
      pGenre.subgenres[childGenre] = { name: childGenre, count: 0, avgRating: 0, books: [] };
    }
    const cGenre = pGenre.subgenres[childGenre];
    cGenre.count += 1;
    cGenre.books.push(book);
  }

  for (const parent of Object.values(genreTree)) {
    let totalParentRating = 0;
    let ratedCount = 0;
    for (const sub of Object.values(parent.subgenres)) {
      const rated = sub.books.filter(b => b.rating);
      ratedCount += rated.length;
      const subSum = rated.reduce((sum, b) => sum + (b.rating || 0), 0);
      sub.avgRating = Number((subSum / (rated.length || 1)).toFixed(1));
      totalParentRating += subSum;
    }
    parent.avgRating = Number((totalParentRating / (ratedCount || 1)).toFixed(1));
  }

  const sortAuthors = (a: LocalAuthorAgg, b: LocalAuthorAgg) => {
    if (authorSortBy === 'rating') return b.avgRating - a.avgRating;
    if (authorSortBy === 'count') return b.bookCount - a.bookCount;
    return a.name.localeCompare(b.name);
  };

  const sortSeries = (a: LocalSeriesAgg, b: LocalSeriesAgg) => {
    if (seriesSortBy === 'rating') return b.avgRating - a.avgRating;
    if (seriesSortBy === 'count') return b.bookCount - a.bookCount;
    return a.name.localeCompare(b.name);
  };

  const authors = Array.from(authorsMap.entries())
    .map(([name, data]) => ({
      name,
      bookCount: data.books.length,
      avgRating: Number((data.totalRating / (data.rated || 1)).toFixed(1)),
      totalDownloads: data.totalDownloads,
      books: data.books,
    }))
    .sort(sortAuthors);

  const series = Array.from(seriesMap.entries())
    .map(([name, data]) => ({
      name,
      bookCount: data.books.length,
      avgRating: Number((data.totalRating / (data.rated || 1)).toFixed(1)),
      totalDownloads: data.totalDownloads,
      books: data.books,
    }))
    .sort(sortSeries);

  return { authors, series, genres: Object.values(genreTree) };
}
