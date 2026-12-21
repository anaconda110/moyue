import type { BookDigest } from '../digest/types';
import type { Book } from '@/types/book';
import { getSeriesIndex } from '@/utils/book';

/**
 * A series bible: the books of one series in reading order, each with the
 * digest of the whole book when it has one.
 *
 * The digests are stored per book, so this only assembles what the reader
 * already generated; nothing here calls a model.
 */

export interface SeriesBookEntry {
  hash: string;
  title: string;
  index: number | undefined;
  digest: BookDigest | null;
}

export function seriesNameOf(book?: Book | null): string {
  const series = book?.metadata?.series;
  return typeof series === 'string' ? series.trim() : '';
}

/** The books of `series`, numbered ones first in order, the rest by title. */
export function groupSeriesBooks(
  books: Book[],
  series: string,
  digests: Record<string, BookDigest | null> = {},
): SeriesBookEntry[] {
  const name = series.trim();
  if (!name) return [];

  return books
    .filter((book) => !book.deletedAt && seriesNameOf(book) === name)
    .map((book) => ({
      hash: book.hash,
      title: book.title,
      index: getSeriesIndex(book.metadata?.seriesIndex),
      digest: digests[book.hash] ?? null,
    }))
    .sort((a, b) => {
      if (a.index !== undefined && b.index !== undefined) return a.index - b.index;
      if (a.index !== undefined) return -1;
      if (b.index !== undefined) return 1;
      return a.title.localeCompare(b.title);
    });
}

/** The bible as Markdown, for saving or pasting elsewhere. */
export function seriesBibleMarkdown(
  series: string,
  entries: SeriesBookEntry[],
  _: (key: string, options?: Record<string, string | number>) => string,
): string {
  const parts: string[] = [`# ${series}`];

  for (const entry of entries) {
    parts.push(
      entry.index !== undefined ? `## ${entry.index}. ${entry.title}` : `## ${entry.title}`,
    );
    if (!entry.digest) {
      parts.push(_('No digest yet.'));
      continue;
    }

    parts.push(`> ${entry.digest.logline}`);
    if (entry.digest.themes.length > 0) {
      parts.push(`- ${_('Themes')}: ${entry.digest.themes.join('; ')}`);
    }
    for (const part of entry.digest.structure) {
      parts.push(`- **${part.part}**: ${part.summary}`);
    }
    if (entry.digest.threads.length > 0) {
      parts.push(`- ${_('Open threads')}: ${entry.digest.threads.join('; ')}`);
    }
  }

  return parts.join('\n\n');
}
