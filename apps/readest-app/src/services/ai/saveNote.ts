import type { BookNote } from '@/types/book';

/**
 * A chat answer as an annotation on the chapter it was asked in.
 *
 * Annotations are the per-location records the notebook lists, syncs and
 * jumps back from, so the answer lands where the reader will find it again
 * instead of scrolling away in the thread.
 */

export interface AnswerNoteArgs {
  bookHash: string;
  text: string;
  cfi: string;
  /** Fixed clock for tests. */
  now?: number;
}

export function buildAnswerNote(args: AnswerNoteArgs): BookNote | null {
  const note = args.text.trim();
  if (!note) return null;

  const now = args.now ?? Date.now();
  return {
    id: `ai-${crypto.randomUUID()}`,
    bookHash: args.bookHash,
    type: 'annotation',
    cfi: args.cfi,
    text: '',
    note,
    createdAt: now,
    updatedAt: now,
  };
}
