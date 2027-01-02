// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import BookDetailsSheet from '../BookDetailsSheet';
import type { Book, ServerConfig } from '../../../types';
import { fetchBookMeta, fetchBookReviewHtml } from '../../../lib/inpxClient';

vi.mock('../../../lib/coverCache', () => ({
  peekCoverMemory: () => null,
  resolveCoverUrl: async () => null,
}));

vi.mock('../../../lib/inpxClient', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/inpxClient')>('../../../lib/inpxClient');
  return {
    ...actual,
    fetchBookDetails: vi.fn(async () => ({ annotation: '', annotationIsHtml: false })),
    fetchBookPublishInfo: vi.fn(async () => ({ publishYear: null, isbn: '' })),
    fetchBookRating: vi.fn(async () => null),
    fetchBookMeta: vi.fn(async () => null),
    fetchBookReviewHtml: vi.fn(async () => ''),
    fetchFacetBooks: vi.fn(async (_config: unknown, facet: string) => {
      if (facet === 'series') {
        return {
          items: [{
            id: 'next',
            title: 'Следующий том',
            authors: 'Стив Кавана',
            series: 'эди кармайкл',
            seriesNo: '3',
            ext: 'fb2',
          }],
          total: 3,
          page: 1,
          pageSize: 24,
        };
      }
      return {
        items: [{ id: 'other', title: 'Другая книга', authors: 'Стив Кавана', ext: 'fb2' }],
        total: 1,
        page: 1,
        pageSize: 24,
      };
    }),
  };
});

const serverConfig: ServerConfig = {
  url: 'http://192.168.1.30:3000',
  connectionStatus: 'connected',
};

const book: Book = {
  id: 'deal',
  title: 'Сделка',
  author: 'Стив Кавана',
  ext: 'fb2',
  series: 'эди кармайкл',
  seriesDisplay: 'Эди Кармайкл',
  seriesNo: 2,
  year: 2019,
  size: 1_400_000,
  rating: 4,
  lang: 'ru',
  genresDisplay: ['Триллер', 'Детектив'],
  genreCodes: ['thriller', 'detective'],
  description: 'Короткое описание.',
};

afterEach(() => {
  cleanup();
});

describe('BookDetailsSheet', () => {
  it('shows included works separately from the collection title', async () => {
    vi.mocked(fetchBookMeta).mockResolvedValueOnce({
      id: book.id, title: book.title, workTitles: ['Один', 'Два', 'Три', 'Четыре'],
    });
    render(<BookDetailsSheet book={book} onClose={vi.fn()} serverConfig={serverConfig} isServerConnected
      downloadedBookIds={[]} downloadingId={null} downloadError={null} onDownload={vi.fn()}
      onOpenBook={vi.fn()} onOpenAuthor={vi.fn()} onOpenSeries={vi.fn()} isAppDark={false} />);
    const extra = await screen.findByText('Четыре');
    expect(extra.closest('details')?.open).toBeFalsy();
    expect(screen.getByText(/Один · Два · Три/)).toBeTruthy();
    fireEvent.click(extra.closest('details')!.querySelector('summary')!);
    expect(extra.closest('details')?.open).toBe(true);
  });

  it('switches to the selected edition with its own book ID and formats', async () => {
    const first = { id: book.id, title: book.title, ext: 'fb2' };
    const second = { ...first, id: 'translated', ext: 'epub', lang: 'en', downloadFormats: [{ format: 'epub' }] };
    vi.mocked(fetchBookMeta).mockResolvedValueOnce({ ...first, editions: [first, second] });
    const onSelectBook = vi.fn();
    render(<BookDetailsSheet book={book} onClose={vi.fn()} serverConfig={serverConfig} isServerConnected
      downloadedBookIds={[]} downloadingId={null} downloadError={null} onDownload={vi.fn()}
      onOpenBook={vi.fn()} onOpenAuthor={vi.fn()} onOpenSeries={vi.fn()} isAppDark={false}
      onSelectBook={onSelectBook} />);
    const picker = await screen.findByRole('combobox');
    const download = screen.getByRole('button', { name: /Скачать/ });
    expect(download.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(picker, { target: { value: 'translated' } });
    expect(onSelectBook).toHaveBeenCalledWith(expect.objectContaining({
      id: 'translated', lang: 'en', ext: 'epub', downloadFormats: ['epub'],
    }));
  });
  it('keeps coauthors separately clickable without a floating comma', () => {
    const onOpenAuthor = vi.fn();
    render(<BookDetailsSheet book={{ ...book, authors: ['Ivan Ivanov', 'Petr Petrov'] }}
      onClose={vi.fn()} serverConfig={serverConfig} isServerConnected={false}
      downloadedBookIds={[]} downloadingId={null} downloadError={null} onDownload={vi.fn()}
      onOpenBook={vi.fn()} onOpenAuthor={onOpenAuthor} onOpenSeries={vi.fn()} isAppDark={false} />);
    expect(screen.queryByText(',')).toBeNull();
    fireEvent.click(screen.getByText('Petr Petrov'));
    expect(onOpenAuthor).toHaveBeenCalledWith('Petr Petrov');
  });

  it('shows the book page with facts, annotation, and two actions', async () => {
    render(
      <BookDetailsSheet
        book={book}
        onClose={vi.fn()}
        serverConfig={serverConfig}
        isServerConnected
        downloadedBookIds={[]}
        downloadingId={null}
        downloadError={null}
        onDownload={vi.fn()}
        onOpenBook={vi.fn()}
        isAppDark={false}
        onOpenAuthor={vi.fn()}
        onOpenSeries={vi.fn()}
        onAddToShelf={vi.fn()}
        onToggleBookmark={vi.fn()}
      />,
    );

    expect(await screen.findByRole('heading', { name: 'Сделка' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Автор: Стив Кавана' })).toBeTruthy();
    expect(screen.getByText('О книге')).toBeTruthy();
    expect(screen.getByText('Короткое описание.')).toBeTruthy();
    expect(screen.getByText('2019')).toBeTruthy();
    expect(screen.getByText(/^Файл: FB2 · .+$/)).toBeTruthy();
    expect(screen.getByText('Русский')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Рейтинг 4 из 5' })).toBeTruthy();
    expect(screen.getByText('Триллер')).toBeTruthy();
    expect(screen.getByText('Детектив')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Скачать' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'На полку' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'В избранное' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Другие книги автора' })).toBeTruthy();
    expect(screen.getAllByText('Другая книга').length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByRole('tab', { name: 'Серия' }));
    expect(await screen.findByText('Далее в серии')).toBeTruthy();
    expect(screen.getAllByText('Следующий том').length).toBeGreaterThan(0);
    expect(screen.queryByText(/4 из 5/)).toBeNull();
  });

  it('toggles «Хочу прочитать» and hides it for a read book', () => {
    const onToggleWant = vi.fn();
    const props = {
      book,
      onClose: vi.fn(),
      serverConfig,
      isServerConnected: true,
      downloadedBookIds: [],
      downloadingId: null,
      downloadError: null,
      onDownload: vi.fn(),
      onOpenBook: vi.fn(),
      isAppDark: false,
      onOpenAuthor: vi.fn(),
      onOpenSeries: vi.fn(),
      onToggleWant,
    };
    const { rerender } = render(<BookDetailsSheet {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Хочу прочитать' }));
    expect(onToggleWant).toHaveBeenCalledWith('deal');

    rerender(<BookDetailsSheet {...props} isWant />);
    expect(screen.getByRole('button', { name: 'Отложено' })).toBeTruthy();

    rerender(<BookDetailsSheet {...props} isWant readIds={new Set(['deal'])} />);
    expect(screen.queryByRole('button', { name: 'Отложено' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Хочу прочитать' })).toBeNull();
  });

  it('opens the catalog genre from a genre chip', () => {
    const onOpenGenre = vi.fn();
    render(
      <BookDetailsSheet
        book={book}
        onClose={vi.fn()}
        serverConfig={serverConfig}
        isServerConnected={false}
        downloadedBookIds={[]}
        downloadingId={null}
        downloadError={null}
        onDownload={vi.fn()}
        onOpenBook={vi.fn()}
        isAppDark={false}
        onOpenAuthor={vi.fn()}
        onOpenSeries={vi.fn()}
        onOpenGenre={onOpenGenre}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Триллер' }));
    expect(onOpenGenre).toHaveBeenCalledWith('thriller');
  });

  it('shows each review as a card with name and date', async () => {
    vi.mocked(fetchBookReviewHtml).mockResolvedValueOnce(
      '<div class="flib-reviews"><div class="flib-review-item"><p class="flib-review-meta"><strong>Анна</strong> <span class="muted">1609459200</span></p><div class="flib-review-text"><p>Сильно.</p></div></div></div>',
    );
    render(
      <BookDetailsSheet
        book={book}
        onClose={vi.fn()}
        serverConfig={serverConfig}
        isServerConnected
        downloadedBookIds={[]}
        downloadingId={null}
        downloadError={null}
        onDownload={vi.fn()}
        onOpenBook={vi.fn()}
        isAppDark={false}
        onOpenAuthor={vi.fn()}
        onOpenSeries={vi.fn()}
      />,
    );

    expect(await screen.findByRole('heading', { name: /Отзывы/ })).toBeTruthy();
    expect(screen.getByText('Анна')).toBeTruthy();
    expect(screen.getByText('1 января 2021')).toBeTruthy();
    expect(screen.getByText('Сильно.')).toBeTruthy();
  });

  it('exposes the sheet as a modal dialog and traps focus', () => {
    const { container } = render(
      <BookDetailsSheet
        book={book}
        onClose={vi.fn()}
        serverConfig={serverConfig}
        isServerConnected={false}
        downloadedBookIds={[]}
        downloadingId={null}
        downloadError={null}
        onDownload={vi.fn()}
        onOpenBook={vi.fn()}
        isAppDark={false}
        onOpenAuthor={vi.fn()}
        onOpenSeries={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Сделка' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(dialog);
    expect(container.hasAttribute('inert')).toBe(true);

    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });
});
