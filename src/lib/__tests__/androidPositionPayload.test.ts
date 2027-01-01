import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { enrichAndroidPositionPayload } from '../../../public/inpx-reader/reader-shared/android-position.js';
import { isStaleExplodedFb2Anchor, isTextAnchorLandingVerified } from '../../../public/inpx-reader/reader-shared/text-anchor.js';

describe('Android reader position payload', () => {
  it('adds section, paginator, page fraction, and layout anchors', () => {
    const payload = enrichAndroidPositionPayload(
      { position: 'epubcfi(/6/8)', fraction: 0.4 },
      {
        section: { current: 3 },
        textOffset: 1234,
        textQuote: 'Exact words after the anchor',
        textSectionLength: 9000,
      },
      { page: 5, pages: 12 },
      'paginated',
    );

    expect(payload).toMatchObject({
      sectionIndex: 3,
      textOffset: 1234,
      textQuote: 'Exact words after the anchor',
      textSectionLength: 9000,
      sectionPageFraction: 0.4,
      paginatorPage: 5,
      paginatorPages: 12,
      layoutMode: 'paginated',
    });
  });

  it('verifies exact anchors by section plus quote or offset tolerance', () => {
    const saved = { sectionIndex: 3, textOffset: 1234, textQuote: 'Exact words after the anchor' };

    expect(isTextAnchorLandingVerified(saved, {
      section: { current: 3 },
      textOffset: 1240,
      textQuote: 'Exact words after the anchor and more',
    })).toBe(true);
    expect(isTextAnchorLandingVerified(saved, {
      section: { current: 3 },
      textOffset: 1300,
      textQuote: 'Exact words after the anchor and more',
    })).toBe(true);
    expect(isTextAnchorLandingVerified(saved, {
      section: { current: 4 },
      textOffset: 1234,
      textQuote: 'Exact words after the anchor',
    })).toBe(false);
  });

  it('treats exploded FB2 chapter anchors as stale after paper-flow stitch', () => {
    expect(isStaleExplodedFb2Anchor(
      { sectionIndex: 4, textOffset: 1200, textSectionLength: 8000 },
      { linearCount: 1, currentTextLength: 240_000 },
    )).toBe(true);
    expect(isStaleExplodedFb2Anchor(
      { sectionIndex: 0, textOffset: 1200, textSectionLength: 8000 },
      { linearCount: 1, currentTextLength: 240_000 },
    )).toBe(true);
    expect(isStaleExplodedFb2Anchor(
      { sectionIndex: 0, textOffset: 1200, textSectionLength: 8000 },
      { linearCount: 1, currentTextLength: 8100 },
    )).toBe(false);
    expect(isStaleExplodedFb2Anchor(
      { sectionIndex: 0, textOffset: 1200, textSectionLength: 8000 },
      { linearCount: 6, currentTextLength: 240_000 },
    )).toBe(false);
  });

  it('waits for parent prompt response without a short auto-decline timeout', () => {
    const bootstrapPath = fileURLToPath(
      new URL('../../../public/inpx-reader/bootstrap.js', import.meta.url),
    );
    const source = readFileSync(bootstrapPath, 'utf8');
    const start = source.indexOf('function requestParentCrossDevicePrompt');
    const end = source.indexOf('function serverSnapshotRestorePayload', start);
    const promptSource = source.slice(start, end);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    // Safety unload timeout is OK; do not auto-decline after a few seconds.
    expect(promptSource).not.toContain('8000');
    expect(promptSource).toContain('120_000');
    expect(promptSource).toContain('pagehide');
  });


  it('forwards the declined live-holder sessionId to the host so the same holder does not re-prompt', () => {
    const bootstrapPath = fileURLToPath(
      new URL('../../../public/inpx-reader/bootstrap.js', import.meta.url),
    );
    const source = readFileSync(bootstrapPath, 'utf8');
    const start = source.indexOf('function notifyParentReaderSync');
    const end = source.indexOf('let openSyncDone', start);
    const payloadSource = source.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(payloadSource).toContain('dismissedServerSessionId');
    expect(payloadSource).toMatch(/\.\.\.\(store\.dismissedServerRevision != null/);
    expect(payloadSource).not.toMatch(/dismissedServerSessionId:\s*store\.dismissedServerRevision != null[\s\S]*\?[\s\S]*: undefined/);
  });

  it('forces every iframe store write to positionVersion 4', () => {
    const bootstrapPath = fileURLToPath(
      new URL('../../../public/inpx-reader/bootstrap.js', import.meta.url),
    );
    const source = readFileSync(bootstrapPath, 'utf8');
    const start = source.indexOf('function writeReaderData');
    const end = source.indexOf('function notifyParentReaderSync', start);
    const writeSource = source.slice(start, end);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(writeSource).toContain('positionVersion: 4');
  });
});

it('keeps an EPUB CFI beyond one percent while preferring FB2 chapter links', () => {
  const source = readFileSync(fileURLToPath(new URL('../../../public/inpx-reader/bootstrap.js', import.meta.url)), 'utf8');
  const start = source.indexOf('function buildPositionGetPayload');
  const end = source.indexOf('function base64ToBytes', start);
  const payload = new Function('normalizeStoredFraction', 'fractionToStoredProgress', 'return ' + source.slice(start, end))(
    (fraction: number) => fraction, (fraction: number) => fraction * 100,
  );
  const saved = { position: 'epubcfi(/6/4!/4,/34/1:0,/68/1:96)', fraction: 0.413348 };
  expect(payload(saved).position).toBe(saved.position);
  expect(payload({ ...saved, fb2Href: 'fb2:1' }).position).toBe('');
  expect(payload({ ...saved, position: 'obsolete' }).position).toBe('');
});
