/**
 * Server/SQLite datetimes (`YYYY-MM-DD HH:MM:SS`) are UTC but carry no zone.
 * `new Date()` reads that form as local time, shifting the calendar day in some
 * time zones — parse zone-less timestamps as UTC before displaying them.
 */
export function parseServerDate(value: string | null | undefined): Date | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const hasTimeZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const isNaiveDateTime = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(raw);
  const date = new Date(isNaiveDateTime && !hasTimeZone ? `${raw.replace(' ', 'T')}Z` : raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatServerDate(value: string | null | undefined, locale?: string): string {
  const date = parseServerDate(value);
  return date ? date.toLocaleDateString(locale) : '';
}
