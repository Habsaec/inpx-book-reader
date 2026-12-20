import { expect, it } from 'vitest';
import { groupReadBooks } from '../ReadGroups';

it('keeps volumes together in numeric order and supports author and month views', () => {
  const books = [
    { title: 'Ten', series: 'Cycle', author: 'A', seriesNo: 10, readAt: '2026-03-01' },
    { title: 'Single', author: 'B' },
    { title: 'Two', series: 'cycle', author: 'A', seriesNo: 2, readAt: '2025-03-01' },
  ];
  expect(groupReadBooks(books, 'series').map(g => g.books.map(b => b.title))).toEqual([['Two', 'Ten'], ['Single']]);
  expect(groupReadBooks(books, 'date').map(g => g.key)).toEqual(['2026-03', '2025-03', '']);
  expect(groupReadBooks(books, 'author').map(g => g.title)).toEqual(['A', 'B']);
  expect(books[0].title).toBe('Ten');
});
