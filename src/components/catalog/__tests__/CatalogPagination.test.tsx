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

it('rejects whitespace, non-numeric, and decimal page inputs without navigating', () => {
  const onPageChange = vi.fn();
  render(<CatalogPagination page={3} pageSize={24} total={240} isAppDark={true} onPageChange={onPageChange} />);
  const trigger = screen.getByRole('button', { name: /^10 страниц/ });
  fireEvent.click(trigger);

  const input = screen.getByRole('textbox', { name: /номер страницы/ }) as HTMLInputElement;
  const selectSpy = vi.spyOn(input, 'select');

  for (const invalid of ['   ', 'abc', '1,2', '2.5']) {
    selectSpy.mockClear();
    input.blur();
    fireEvent.change(input, { target: { value: invalid } });
    fireEvent.submit(input.form!);
    expect(document.activeElement).toBe(input);
    expect(selectSpy).toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toBe(input);
    expect(onPageChange).not.toHaveBeenCalled();
  }
});

it('clamps out-of-range integers and accepts valid page jumps', () => {
  const onPageChange = vi.fn();
  render(<CatalogPagination page={3} pageSize={24} total={240} isAppDark={true} onPageChange={onPageChange} />);
  const trigger = screen.getByRole('button', { name: /^10 страниц/ });

  fireEvent.click(trigger);
  let input = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '0' } });
  fireEvent.submit(input.form!);
  expect(onPageChange).toHaveBeenLastCalledWith(1);
  expect(screen.queryByRole('textbox')).toBeNull();

  fireEvent.click(trigger);
  input = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '999' } });
  fireEvent.submit(input.form!);
  expect(onPageChange).toHaveBeenLastCalledWith(10);
  expect(screen.queryByRole('textbox')).toBeNull();

  fireEvent.click(trigger);
  input = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.change(input, { target: { value: ' 7 ' } });
  fireEvent.submit(input.form!);
  expect(onPageChange).toHaveBeenLastCalledWith(7);
  expect(screen.queryByRole('textbox')).toBeNull();

  fireEvent.click(trigger);
  input = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '3' } });
  fireEvent.submit(input.form!);
  expect(onPageChange).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('textbox')).toBeNull();
});
