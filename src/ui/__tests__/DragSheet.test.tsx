// @vitest-environment happy-dom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import DragSheet from '../DragSheet';

afterEach(cleanup);

function Harness({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <>
      <button type="button">invoker</button>
      <DragSheet open={open} onClose={onClose} labelledBy="sheet-title">
        <h2 id="sheet-title">Заголовок</h2>
        <button type="button">first</button>
        <button type="button">last</button>
      </DragSheet>
    </>
  );
}

it('moves focus into the sheet, traps Tab, hides the background and restores focus', () => {
  const view = render(<Harness open={false} onClose={vi.fn()} />);
  const invoker = screen.getByRole('button', { name: 'invoker' });
  invoker.focus();

  view.rerender(<Harness open onClose={vi.fn()} />);
  expect(screen.getByRole('dialog', { name: 'Заголовок' })).toBeTruthy();

  const first = screen.getByRole('button', { name: 'first' });
  const last = screen.getByRole('button', { name: 'last' });
  expect(document.activeElement).toBe(first);
  expect(view.container.hasAttribute('inert')).toBe(true);
  expect(view.container.getAttribute('aria-hidden')).toBe('true');

  last.focus();
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(document.activeElement).toBe(first);

  first.focus();
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(last);

  view.rerender(<Harness open={false} onClose={vi.fn()} />);
  expect(document.activeElement).toBe(invoker);
  expect(view.container.hasAttribute('inert')).toBe(false);
  expect(view.container.hasAttribute('aria-hidden')).toBe(false);
});
