import {
  fetchBookMeta,
  mapServerBook,
  type InpxBookItem,
  type YearReviewHistoryBook,
} from './inpxClient';
import type { Book, ServerConfig } from '../types';

/**
 * Open a profile history row with real catalog metadata when the book is still active.
 * History rows are snapshots: sent `series` is a display line («Охотник · 1») and `format`
 * is the delivery format, so the snapshot must not be used as-is on the fallback path.
 */
export async function resolveHistoryBook(
  config: ServerConfig,
  item: YearReviewHistoryBook,
): Promise<Book> {
  let meta: InpxBookItem | null = null;
  try {
    meta = await fetchBookMeta(config, item.id);
  } catch {
    meta = null;
  }
  if (meta) return mapServerBook(meta, config);

  // Keep the snapshot's ext/title/authors, but never pass its series fields as catalog keys.
  const snapshot: InpxBookItem = {
    ...item,
    series: undefined,
    seriesNo: undefined,
    seriesList: undefined,
  };
  return mapServerBook(snapshot, config);
}
