import { describe, expect, it } from 'vitest';
import { formatServerDate, parseServerDate } from '../serverDate';

describe('serverDate', () => {
  it('parses SQLite UTC timestamps as UTC rather than local time', () => {
    expect(parseServerDate('2026-12-13 23:30:00')?.toISOString()).toBe('2026-12-13T23:30:00.000Z');
    expect(parseServerDate('2026-12-13T23:30:00')?.toISOString()).toBe('2026-12-13T23:30:00.000Z');
  });

  it('keeps explicit time zones as provided', () => {
    expect(parseServerDate('2026-12-14T02:30:00+03:00')?.toISOString()).toBe('2026-12-13T23:30:00.000Z');
    expect(parseServerDate('2026-12-13T23:30:00Z')?.toISOString()).toBe('2026-12-13T23:30:00.000Z');
  });

  it('formats the local calendar day of the UTC instant', () => {
    expect(formatServerDate('2026-12-13 23:30:00', 'ru-RU'))
      .toBe(new Date('2026-12-13T23:30:00Z').toLocaleDateString('ru-RU'));
  });

  it('returns empty text for missing or invalid timestamps', () => {
    expect(parseServerDate('')).toBeNull();
    expect(parseServerDate(null)).toBeNull();
    expect(parseServerDate('not a date')).toBeNull();
    expect(formatServerDate('not a date', 'ru-RU')).toBe('');
  });
});
