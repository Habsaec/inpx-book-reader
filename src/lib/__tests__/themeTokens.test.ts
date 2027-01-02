import { readFileSync } from 'node:fs';
import { contrastRatio } from '../serverTheme';
import { describe, it, expect } from 'vitest';
import { textStyles } from '../../ui/tokens';

/** Snapshot-style guard: typography tokens stay on the «Книжная бумага» scale. */
describe('theme typography tokens', () => {
  it('defines the UI type levels', () => {
    expect(textStyles.title).toContain('text-[1.75rem]');
    expect(textStyles.sectionLabel).toContain('text-[1.3125rem]');
    expect(textStyles.body).toContain('text-base');
    expect(textStyles.caption).toContain('text-[0.8125rem]');
    expect(textStyles.micro).toContain('text-[0.8125rem]');
    expect(textStyles.label).toContain('text-[0.8125rem]');
  });

  it('keeps tab labels and grid titles in the UI sans and titles in the serif', () => {
    expect(textStyles.tabLabel).toContain('text-xs');
    expect(textStyles.tabLabel).not.toContain('font-serif');
    expect(textStyles.title).toContain('font-serif');
    expect(textStyles.sectionLabel).toContain('font-serif');
    expect(textStyles.bookTitle).not.toContain('font-serif');
    expect(textStyles.bookTitle).toContain('text-sm');
    expect(textStyles.bookTitleHero).toContain('font-serif');
  });
});

describe('built-in paper palettes', () => {
  const css = readFileSync('src/index.css', 'utf8');
  it.each(['light', 'dark'])('keeps foregrounds readable in %s mode', mode => {
    const block = css.split(`html[data-theme="${mode}"] {`)[1].split('}')[0];
    const color = (key: string) => block.split(`--app-${key}:`)[1].split(';')[0].trim();
    for (const surface of ['bg', 'field-bg', 'card-bg', 'panel-soft']) {
      for (const ink of ['text', 'muted', 'accent']) {
        expect(contrastRatio(color(ink), color(surface)), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrastRatio(color('button-fg'), color('accent'))).toBeGreaterThanOrEqual(4.5);
  });
});
