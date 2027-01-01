import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

it('routes short touches on saved highlights to editing and leaves other taps alone', () => {
  const path = fileURLToPath(new URL('../../../public/inpx-reader/reader.js', import.meta.url));
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('function openTappedAnnotation(');
  const end = source.indexOf('function openSelMenuForExisting(', start);
  const doc = {};
  const range = {};
  const hitTest = vi.fn(() => ['saved', range]);
  const edit = vi.fn();
  const annotation = { cfi: 'saved' };
  const contents = [{ doc, overlayer: { hitTest } }];
  const tap = new Function('view', 'annotationsData', 'openSelMenuForExisting', 'ttsChainActive', `
    const panelOverlay = { classList: { contains: () => false } };
    const calibreAnnotationsByValue = new Map();
    ${source.slice(start, end)}
    return openTappedAnnotation;
  `);
  const args = [{ renderer: { getContents: () => contents } }, [annotation], edit];
  const touch = { clientX: 34, clientY: 72 };
  const open = tap(...args, false);
  expect(open({}, touch)).toBe(false);
  expect(tap(...args, true)(doc, touch)).toBe(false);
  expect(open(doc, touch)).toBe(true);
  expect(hitTest).toHaveBeenCalledWith({ x: 34, y: 72 });
  expect(edit).toHaveBeenCalledWith(annotation, range);
  hitTest.mockReturnValue(['search', range]);
  expect(open(doc, touch)).toBe(false);
  expect(edit).toHaveBeenCalledTimes(1);
});

it('commits backward jumps only for explicit reader navigation', async () => {
  const path = fileURLToPath(new URL('../../../public/inpx-reader/reader.js', import.meta.url));
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('function commitUserJump(');
  const end = source.indexOf('function annotationGoTarget(', start);
  const commit = vi.fn();
  const loc = { position: 'previous', paginatorPage: 1, sectionIndex: 1 };
  const jump = new Function('view', 'commitReadingPosition', `
    const readerPositionFromLocation = loc => loc, noteUserLayoutAnchor = () => {};
    const positionSaveSuppression = { isSuppressed: () => false };
    let syncTimer, previewPositionUntilUserTurn = true;
    ${source.slice(start, end)}
    return goToReaderTarget;
  `)({ lastLocation: loc, goTo: async (target: string) => target === 'previous' }, commit);
  await jump('previous');
  await jump('missing', { userJump: true, retries: 1 });
  expect(commit).not.toHaveBeenCalled();
  await jump('previous', { userJump: true });
  expect(commit).toHaveBeenCalledWith(loc, 'navigation');
});

it('routes chapter buttons through explicit navigation and ignores missing chapters', () => {
  const path = fileURLToPath(new URL('../../../public/inpx-reader/reader.js', import.meta.url));
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('function goTocIdx(');
  const end = source.indexOf('function renderTocTab(', start);
  const jump = vi.fn();
  const go = new Function('goToReaderTarget', `
    const view = {}, tocData = [{ href: 'chapter1' }];
    const panelOverlay = { classList: { contains: () => false } };
    ${source.slice(start, end)}
    return goTocIdx;
  `)(jump);
  go(-1);
  go(0);
  expect(jump).toHaveBeenCalledTimes(1);
  expect(jump).toHaveBeenCalledWith('chapter1', expect.objectContaining({ userJump: true }));
});

it('only commits the latest slider jump after layout settles', () => {
  const path = fileURLToPath(new URL('../../../public/inpx-reader/reader.js', import.meta.url));
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf("seekBar?.addEventListener('input'");
  const end = source.indexOf("seekBar?.addEventListener('pointerup'", start);
  expect(source.slice(start, end)).toMatch(/await waitForLayoutSettled\(800\);\s*if \(token === seekNavToken\) commitUserJump\(\);/);
});
