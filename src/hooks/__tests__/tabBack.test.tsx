// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TabScreenPanel from '../../ui/TabScreenPanel';
import { consumeAppBack, useOverlayBackHandler } from '../useBackHandler';

afterEach(cleanup);

it('skips hidden tabs and preserves nested Back priority after returning', () => {
  const close = vi.fn();
  const exit = vi.fn();
  function Folder() {
    useOverlayBackHandler(true, close);
    return null;
  }
  function Library({ nested }: { nested: boolean }) {
    useOverlayBackHandler(true, exit);
    return nested ? <Folder /> : null;
  }
  const view = (active: boolean, nested = true) => (
    <TabScreenPanel active={active}><Library nested={nested} /></TabScreenPanel>
  );
  const { rerender } = render(view(true, false));
  rerender(view(true));
  rerender(view(false));
  expect(consumeAppBack()).toBe(false);
  rerender(view(true));
  expect(consumeAppBack()).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  expect(exit).not.toHaveBeenCalled();
});
