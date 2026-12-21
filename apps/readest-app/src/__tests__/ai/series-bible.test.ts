import { describe, expect, test } from 'vitest';

import { groupSeriesBooks, seriesBibleMarkdown, seriesNameOf } from '@/services/ai/series/bible';
import type { BookDigest } from '@/services/ai/digest/types';
import type { Book } from '@/types/book';

const _ = (key: string, options?: Record<string, string | number>) =>
  options
    ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
    : key;

function book(title: string, series?: string, seriesIndex?: number): Book {
  return {
    hash: title.toLowerCase().replace(/\s+/g, '-'),
    title,
    metadata: series ? { series, seriesIndex } : {},
  } as Book;
}

function digest(title: string, logline: string): BookDigest {
  return {
    kind: 'book',
    id: `${title}:book`,
    bookHash: title,
    bookTitle: title,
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

describe('seriesNameOf', () => {
  test('reads the series a book belongs to', () => {
    expect(seriesNameOf(book('One', 'The Tide'))).toBe('The Tide');
  });

  test('is empty without a series', () => {
    expect(seriesNameOf(book('One'))).toBe('');
    expect(seriesNameOf(null)).toBe('');
  });

  test('trims the name', () => {
    expect(seriesNameOf(book('One', '  The Tide  '))).toBe('The Tide');
  });
});

describe('groupSeriesBooks', () => {
  test('keeps the books of one series in reading order', () => {
    const books = [book('Three', 'The Tide', 3), book('One', 'The Tide', 1), book('Other')];

    expect(groupSeriesBooks(books, 'The Tide').map((entry) => entry.title)).toEqual([
      'One',
      'Three',
    ]);
  });

  test('puts books without a number last, by title', () => {
    const books = [book('Zed', 'The Tide'), book('One', 'The Tide', 1), book('Abe', 'The Tide')];

    expect(groupSeriesBooks(books, 'The Tide').map((entry) => entry.title)).toEqual([
      'One',
      'Abe',
      'Zed',
    ]);
  });

  test('attaches the digest of each book', () => {
    const books = [book('One', 'The Tide', 1), book('Two', 'The Tide', 2)];
    const entries = groupSeriesBooks(books, 'The Tide', {
      one: digest('One', 'A first line.'),
    });

    expect(entries[0]?.digest?.logline).toBe('A first line.');
    expect(entries[1]?.digest).toBeNull();
  });

  test('returns nothing when no book belongs to the series', () => {
    expect(groupSeriesBooks([book('Other')], 'The Tide')).toEqual([]);
  });
});

describe('seriesBibleMarkdown', () => {
  test('lists each book with its digest', () => {
    const entries = groupSeriesBooks(
      [book('One', 'The Tide', 1), book('Two', 'The Tide', 2)],
      'The Tide',
      { one: digest('One', 'A first line.') },
    );

    const markdown = seriesBibleMarkdown('The Tide', entries, _);

    expect(markdown).toContain('# The Tide');
    expect(markdown).toContain('## 1. One');
    expect(markdown).toContain('> A first line.');
    expect(markdown).toContain('## 2. Two');
  });

  test('says when a book has no digest yet', () => {
    const entries = groupSeriesBooks([book('Two', 'The Tide', 2)], 'The Tide');

    expect(seriesBibleMarkdown('The Tide', entries, _)).toContain('No digest yet.');
  });

  test('leaves out the number when the book has none', () => {
    const entries = groupSeriesBooks([book('Zed', 'The Tide')], 'The Tide');

    expect(seriesBibleMarkdown('The Tide', entries, _)).toContain('## Zed');
  });
});
