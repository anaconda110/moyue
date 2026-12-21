// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { SeriesBible } from '@/app/reader/components/notebook/SeriesBible';
import type { BookDigest } from '@/services/ai/digest/types';

const h = vi.hoisted(() => ({
  library: [] as { hash: string; title: string; metadata: Record<string, unknown> }[],
  book: { hash: 'one', title: 'One', metadata: {} as Record<string, unknown> },
  getDigests: vi.fn(async (_hash: string) => [] as unknown[]),
  saveFile: vi.fn(async () => true),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: { getBookData: () => unknown }) => unknown) =>
    selector({ getBookData: () => ({ book: h.book }) }),
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: (selector: (s: { library: typeof h.library }) => unknown) =>
    selector({ library: h.library }),
}));

vi.mock('@/services/ai/storage/aiStore', () => ({
  aiStore: { getDigests: h.getDigests },
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
      : key,
}));

function digest(logline: string): BookDigest {
  return {
    kind: 'book',
    id: 'one:book',
    bookHash: 'one',
    bookTitle: 'One',
    logline,
    themes: ['loyalty'],
    characterArcs: [],
    structure: [],
    threads: [],
    volumeIds: [],
    model: 'digest-model',
    createdAt: 1,
    updatedAt: 2,
  };
}

beforeEach(() => {
  h.book = { hash: 'one', title: 'One', metadata: { series: 'The Tide', seriesIndex: 1 } };
  h.library = [
    { hash: 'one', title: 'One', metadata: { series: 'The Tide', seriesIndex: 1 } },
    { hash: 'two', title: 'Two', metadata: { series: 'The Tide', seriesIndex: 2 } },
  ];
  h.getDigests.mockReset();
  h.getDigests.mockResolvedValue([]);
  h.saveFile.mockClear();
});

afterEach(cleanup);

describe('SeriesBible', () => {
  test('explains a book that is not in a series', () => {
    h.book = { hash: 'one', title: 'One', metadata: {} };

    render(<SeriesBible bookKey='one-0' bookHash='one' />);

    expect(screen.getByText('This book is not part of a series.')).toBeTruthy();
  });

  test('lists every book of the series', async () => {
    render(<SeriesBible bookKey='one-0' bookHash='one' />);

    expect(await screen.findByText('1. One')).toBeTruthy();
    expect(screen.getByText('2. Two')).toBeTruthy();
    expect(screen.getByText('(this book)')).toBeTruthy();
  });

  test('shows the digest of each book that has one', async () => {
    h.getDigests.mockImplementation(async (hash: string) =>
      hash === 'one' ? [digest('A first line.')] : [],
    );

    render(<SeriesBible bookKey='one-0' bookHash='one' />);

    expect(await screen.findByText('A first line.')).toBeTruthy();
    expect(screen.getByText('No digest yet.')).toBeTruthy();
  });

  test('saves the bible as markdown', async () => {
    h.getDigests.mockImplementation(async (hash: string) =>
      hash === 'one' ? [digest('A first line.')] : [],
    );

    render(
      <SeriesBible bookKey='one-0' bookHash='one' appService={{ saveFile: h.saveFile } as never} />,
    );
    await screen.findByText('A first line.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(h.saveFile).toHaveBeenCalledWith(
        'The Tide-bible.md',
        expect.stringContaining('# The Tide'),
        { mimeType: 'text/markdown' },
      ),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();
  });
});
