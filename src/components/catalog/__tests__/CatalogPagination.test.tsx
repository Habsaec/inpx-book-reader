// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import CatalogPagination from '../CatalogPagination';

afterEach(cleanup);

it('opens the page count, bounds jumps and keeps adjacent and end links', () => {
  const onPageChange = vi.fn();
  const props = { pageSize: 24, total: 21791 * 24, isAppDark: true, onPageChange };
  const view = render(<CatalogPagination {...props} page={2} />);
  expect(screen.queryByRole('textbox')).toBeNull();
  const trigger = screen.getByRole('button', { name: /^21\s?791 страница/ });
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(trigger);
  const input = screen.getByRole('textbox', { name: /номер страницы/ }) as HTMLInputElement;
  expect(input.value).toBe('2');
  fireEvent.change(input, { target: { value: '179' } });
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  expect(onPageChange).toHaveBeenLastCalledWith(179);
  view.rerender(<CatalogPagination {...props} page={179} />);
  fireEvent.click(trigger);
  const current = screen.getByRole('textbox') as HTMLInputElement;
  expect(current.value).toBe('179');
  current.value = '';
  fireEvent.submit(current.form!);
  expect(document.activeElement).toBe(current);
  expect(onPageChange).toHaveBeenCalledTimes(1);
  current.value = '99999';
  fireEvent.submit(current.form!);
  expect(onPageChange).toHaveBeenLastCalledWith(21791);
  fireEvent.click(screen.getByRole('button', { name: '180' }));
  expect(onPageChange).toHaveBeenLastCalledWith(180);
  fireEvent.click(screen.getByRole('button', { name: 'Первая страница' }));
  expect(onPageChange).toHaveBeenLastCalledWith(1);
});
